import { Hono } from 'hono';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { verifyAdminBearerToken } from '../security/adminAuth.js';
import type { ProjectRecord, ProjectRepository } from '../config/postgresStore.js';
import type { GitHubTokenProvider } from '../github/auth.js';
import type { GitHubClient } from '../github/client.js';
import {
  GITHUB_USERNAME_REGEX,
  MAX_GITHUB_NOTIFY_RECIPIENTS,
  sanitizeGitHubUsernames,
} from '../services/notifications.js';

const PROJECT_KEY_REGEX = /^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$/;

const githubUsernameSchema = z
  .string()
  .trim()
  .transform((val) => val.replace(/^@+/, ''))
  .refine(
    (val) => GITHUB_USERNAME_REGEX.test(val),
    'GitHub username must be 1-39 chars: letters, numbers, or single hyphens',
  );

const originSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (val) => val === '*' || /^https?:\/\/[^/\s]+$/.test(val.replace(/\/+$/, '')),
    'Origin must be "*" or an http(s) origin like https://app.example.com',
  );

const createProjectSchema = z.object({
  projectKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(PROJECT_KEY_REGEX, 'projectKey must be 3-64 chars: lowercase letters, numbers, - or _')
    .optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  displayName: z.string().trim().max(120).nullable().optional(),
  owner: z.string().trim().min(1).max(100),
  repo: z.string().trim().min(1).max(120),
  installationId: z.number().int().positive().nullable().optional(),
  allowedOrigins: z.array(originSchema).min(1).max(25),
  requireOrigin: z.boolean().optional(),
  assetsBranch: z.string().trim().min(1).max(100).optional(),
  storage: z.enum(['github-branch', 's3']).optional(),
  exposeIssueUrl: z.boolean().optional(),
  exposeIssueNumber: z.boolean().optional(),
  titlePrefix: z.string().trim().max(40).nullable().optional(),
  labels: z
    .object({
      base: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
      autoCreate: z.boolean().optional(),
    })
    .optional(),
  rateLimit: z
    .object({
      windowMs: z.number().int().positive().optional(),
      perIp: z.number().int().positive().optional(),
      perProject: z.number().int().positive().optional(),
    })
    .optional(),
  turnstile: z
    .object({
      enabled: z.boolean().optional(),
      secretEnv: z.string().trim().min(1).max(80).optional(),
    })
    .optional(),
  notifications: z
    .object({
      enabled: z.boolean().optional(),
      githubUsers: z
        .array(githubUsernameSchema)
        .max(MAX_GITHUB_NOTIFY_RECIPIENTS)
        .transform((users) => sanitizeGitHubUsernames(users))
        .optional(),
      minSeverity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    })
    .optional(),
  isActive: z.boolean().optional(),
});

const updateProjectSchema = createProjectSchema.omit({ projectKey: true, ownerUserId: true }).partial();

const syncUserSchema = z.object({
  githubUserId: z.number().int().positive(),
  githubLogin: z.string().trim().min(1).max(100),
  avatarUrl: z.string().url().max(500).nullable().optional(),
  email: z.string().trim().email().max(254).nullable().optional(),
});

function generateProjectKey(repo: string): string {
  const slug = repo
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = randomBytes(3).toString('hex');
  return `${slug || 'proj'}-${suffix}`;
}

export function createAdminRoutes(options: {
  repository: ProjectRepository | null;
  adminApiKey: string | null;
  github?: GitHubClient;
  tokenProvider?: GitHubTokenProvider;
}): Hono {
  const router = new Hono();

  async function checkNotificationAssignees(
    project: ProjectRecord,
  ): Promise<{ warnings: string[]; invalidNotifyUsers: string[] }> {
    if (!options.github || !options.tokenProvider) {
      return { warnings: [], invalidNotifyUsers: [] };
    }
    const notify = project.notifications;
    if (notify && !notify.enabled) {
      return { warnings: [], invalidNotifyUsers: [] };
    }
    const explicit = sanitizeGitHubUsernames(notify?.githubUsers);
    const candidates =
      explicit.length > 0
        ? explicit
        : project.ownerGithubLogin
          ? sanitizeGitHubUsernames([project.ownerGithubLogin])
          : [];
    if (candidates.length === 0) {
      return { warnings: [], invalidNotifyUsers: [] };
    }

    try {
      const token = await options.tokenProvider.getInstallationToken({
        owner: project.owner,
        repo: project.repo,
        installationId: project.installationId ?? undefined,
      });
      const result = await options.github.filterValidAssignees({
        owner: project.owner,
        repo: project.repo,
        candidates,
        token,
        bypassCache: true,
      });
      if (!result.checked || result.invalid.length === 0) {
        return { warnings: [], invalidNotifyUsers: [] };
      }
      const handles = result.invalid.map((u) => `@${u}`).join(', ');
      const verb = result.invalid.length === 1 ? 'is not a collaborator' : 'are not collaborators';
      return {
        invalidNotifyUsers: result.invalid,
        warnings: [
          `Saved, but ${handles} can't be auto-assigned on ${project.owner}/${project.repo} (${verb} or typo). They'll still be @mentioned in the issue body.`,
        ],
      };
    } catch {
      return { warnings: [], invalidNotifyUsers: [] };
    }
  }

  router.use('*', async (c, next) => {
    if (!options.adminApiKey) {
      return c.json({ error: 'Admin API is disabled (ADMIN_API_KEY is not configured)' }, 503);
    }
    if (!verifyAdminBearerToken(c.req.header('authorization'), options.adminApiKey)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    if (!options.repository) {
      return c.json({ error: 'Database is not configured (DATABASE_URL is missing)' }, 503);
    }
    await next();
  });

  router.post('/users/sync', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = syncUserSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const user = await options.repository!.upsertUser(parsed.data);
    return c.json({ user });
  });

  router.get('/projects', async (c) => {
    const ownerUserId = c.req.query('ownerUserId')?.trim() || undefined;
    const projects = await options.repository!.listProjects({ ownerUserId });
    return c.json({ projects });
  });

  router.get('/projects/:projectKey', async (c) => {
    const projectKey = c.req.param('projectKey');
    const project = await options.repository!.getProjectRecord(projectKey);
    if (!project) return c.json({ error: 'Project not found' }, 404);
    return c.json({ project });
  });

  router.post('/projects', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = createProjectSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }

    const projectKey = parsed.data.projectKey ?? generateProjectKey(parsed.data.repo);
    try {
      const project = await options.repository!.createProject({
        ...parsed.data,
        projectKey,
        allowedOrigins: parsed.data.allowedOrigins.map((o) => o.replace(/\/+$/, '')),
      });
      return c.json({ project }, 201);
    } catch (err) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === '23505') {
        return c.json({ error: `projectKey "${projectKey}" already exists` }, 409);
      }
      throw err;
    }
  });

  router.patch('/projects/:projectKey', async (c) => {
    const projectKey = c.req.param('projectKey');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    const parsed = updateProjectSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const updated = await options.repository!.updateProject(projectKey, {
      ...parsed.data,
      allowedOrigins: parsed.data.allowedOrigins?.map((o) => o.replace(/\/+$/, '')),
    });
    if (!updated) return c.json({ error: 'Project not found' }, 404);
    if (parsed.data.notifications !== undefined) {
      const { warnings, invalidNotifyUsers } = await checkNotificationAssignees(updated);
      if (warnings.length > 0) {
        return c.json({ project: updated, warnings, invalidNotifyUsers });
      }
    }
    return c.json({ project: updated });
  });

  router.delete('/projects/:projectKey', async (c) => {
    const projectKey = c.req.param('projectKey');
    const deleted = await options.repository!.deleteProject(projectKey);
    if (!deleted) return c.json({ error: 'Project not found' }, 404);
    return c.json({ deleted: true, projectKey });
  });

  router.get('/projects/:projectKey/reports', async (c) => {
    const projectKey = c.req.param('projectKey');
    const limitParam = Number.parseInt(c.req.query('limit') ?? '50', 10);
    const limit = Number.isFinite(limitParam) ? limitParam : 50;
    const project = await options.repository!.getProjectRecord(projectKey);
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const reports = await options.repository!.listReports(projectKey, limit);
    return c.json({ reports });
  });

  return router;
}
