import { describe, expect, it } from 'vitest';
import { CompositeConfigStore } from '../src/config/compositeStore.js';
import { InMemoryConfigStore } from '../src/config/store.js';
import { verifyAdminBearerToken } from '../src/security/adminAuth.js';
import { createAdminRoutes } from '../src/api/adminRoutes.js';
import type {
  BugDropUserRecord,
  ProjectRecord,
  ProjectRepository,
  ReportLogEntry,
  UpdateProjectInput,
  UpsertProjectInput,
} from '../src/config/postgresStore.js';
import { recordToProjectConfig } from '../src/config/postgresStore.js';

function makeFakeRepository(): ProjectRepository {
  const projects = new Map<string, ProjectRecord>();
  const reports: ReportLogEntry[] = [];

  return {
    async getProject(key) {
      const rec = projects.get(key);
      return rec && rec.isActive ? recordToProjectConfig(rec) : null;
    },
    async listProjectKeys() {
      return Array.from(projects.values())
        .filter((p) => p.isActive)
        .map((p) => p.projectKey);
    },
    async listProjects(options) {
      const all = Array.from(projects.values());
      return options?.ownerUserId
        ? all.filter((p) => p.ownerUserId === options.ownerUserId)
        : all;
    },
    async getProjectRecord(key) {
      return projects.get(key) ?? null;
    },
    async createProject(input: UpsertProjectInput) {
      if (projects.has(input.projectKey)) {
        const err = new Error('duplicate key') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      const now = new Date().toISOString();
      const rec: ProjectRecord = {
        id: `proj-${projects.size + 1}`,
        projectKey: input.projectKey,
        ownerUserId: input.ownerUserId ?? null,
        displayName: input.displayName ?? null,
        owner: input.owner,
        repo: input.repo,
        installationId: input.installationId ?? null,
        allowedOrigins: input.allowedOrigins,
        requireOrigin: input.requireOrigin ?? true,
        assetsBranch: input.assetsBranch ?? 'bugdrop-assets',
        storage: input.storage ?? 'github-branch',
        exposeIssueUrl: input.exposeIssueUrl ?? false,
        exposeIssueNumber: input.exposeIssueNumber ?? false,
        titlePrefix: input.titlePrefix ?? '[BugDrop]',
        labels: { base: input.labels?.base ?? ['bugdrop'], autoCreate: input.labels?.autoCreate ?? true },
        rateLimit: input.rateLimit ?? {},
        turnstile: { enabled: input.turnstile?.enabled ?? false, secretEnv: input.turnstile?.secretEnv },
        isActive: input.isActive ?? true,
        createdAt: now,
        updatedAt: now,
      };
      projects.set(rec.projectKey, rec);
      return rec;
    },
    async updateProject(key, input: UpdateProjectInput) {
      const existing = projects.get(key);
      if (!existing) return null;
      const updated: ProjectRecord = {
        ...existing,
        ...input,
        labels: {
          base: input.labels?.base ?? existing.labels.base,
          autoCreate: input.labels?.autoCreate ?? existing.labels.autoCreate,
        },
        turnstile: {
          enabled: input.turnstile?.enabled ?? existing.turnstile.enabled,
          secretEnv: input.turnstile?.secretEnv ?? existing.turnstile.secretEnv,
        },
        notifications: input.notifications
          ? {
              enabled: input.notifications.enabled ?? existing.notifications?.enabled ?? true,
              githubUsers: input.notifications.githubUsers ?? existing.notifications?.githubUsers ?? [],
              minSeverity: input.notifications.minSeverity ?? existing.notifications?.minSeverity ?? 'low',
            }
          : existing.notifications,
        updatedAt: new Date().toISOString(),
      };
      projects.set(key, updated);
      return updated;
    },
    async deleteProject(key) {
      return projects.delete(key);
    },
    async upsertUser(input): Promise<BugDropUserRecord> {
      const now = new Date().toISOString();
      return {
        id: '11111111-1111-4111-8111-111111111111',
        githubUserId: input.githubUserId,
        githubLogin: input.githubLogin,
        avatarUrl: input.avatarUrl ?? null,
        email: input.email ?? null,
        createdAt: now,
        updatedAt: now,
      };
    },
    async recordReport(entry) {
      reports.push({ ...entry, createdAt: new Date().toISOString() });
    },
    async listReports(projectKey) {
      return reports.filter((r) => r.projectKey === projectKey);
    },
  };
}

describe('verifyAdminBearerToken', () => {
  it('accepts only exact Bearer token matches', () => {
    expect(verifyAdminBearerToken('Bearer super-secret', 'super-secret')).toBe(true);
    expect(verifyAdminBearerToken('Bearer wrong-secret', 'super-secret')).toBe(false);
    expect(verifyAdminBearerToken('Basic super-secret', 'super-secret')).toBe(false);
    expect(verifyAdminBearerToken(undefined, 'super-secret')).toBe(false);
    expect(verifyAdminBearerToken('Bearer super-secret', null)).toBe(false);
  });
});

describe('CompositeConfigStore', () => {
  it('checks primary store first and falls back to JSON config store', async () => {
    const primary = new InMemoryConfigStore({
      projects: {
        shared: {
          owner: 'db-org',
          repo: 'db-repo',
          allowedOrigins: ['https://db.example.com'],
          requireOrigin: true,
          assetsBranch: 'bugdrop-assets',
          storage: 'github-branch',
          exposeIssueUrl: false,
          exposeIssueNumber: false,
          labels: { base: ['bugdrop'], autoCreate: true },
        },
      },
    });
    const fallback = new InMemoryConfigStore({
      projects: {
        shared: {
          owner: 'env-org',
          repo: 'env-repo',
          allowedOrigins: ['https://env.example.com'],
          requireOrigin: true,
          assetsBranch: 'bugdrop-assets',
          storage: 'github-branch',
          exposeIssueUrl: false,
          exposeIssueNumber: false,
          labels: { base: ['bugdrop'], autoCreate: true },
        },
        legacy: {
          owner: 'env-org',
          repo: 'legacy-repo',
          allowedOrigins: ['https://legacy.example.com'],
          requireOrigin: false,
          assetsBranch: 'bugdrop-assets',
          storage: 'github-branch',
          exposeIssueUrl: false,
          exposeIssueNumber: false,
          labels: { base: ['bugdrop'], autoCreate: true },
        },
      },
    });

    const composite = new CompositeConfigStore(primary, fallback);
    expect((await composite.getProject('shared'))?.owner).toBe('db-org');
    expect((await composite.getProject('legacy'))?.owner).toBe('env-org');
    expect(await composite.listProjectKeys()).toEqual(['legacy', 'shared']);
  });

  it('falls back to JSON store when primary throws an error', async () => {
    const failingPrimary = {
      async getProject() {
        throw new Error('SSL connection failed');
      },
      async listProjectKeys() {
        throw new Error('SSL connection failed');
      },
    };
    const fallback = new InMemoryConfigStore({
      projects: {
        demo: {
          owner: 'env-org',
          repo: 'demo-repo',
          allowedOrigins: ['https://demo.example.com'],
          requireOrigin: false,
          assetsBranch: 'bugdrop-assets',
          storage: 'github-branch',
          exposeIssueUrl: false,
          exposeIssueNumber: false,
          labels: { base: ['bugdrop'], autoCreate: true },
        },
      },
    });
    const composite = new CompositeConfigStore(failingPrimary, fallback);
    expect((await composite.getProject('demo'))?.repo).toBe('demo-repo');
  });
});

describe('/v1/admin routes', () => {
  const auth = { Authorization: 'Bearer test-admin-key', 'Content-Type': 'application/json' };

  it('blocks unauthorized and disabled requests', async () => {
    const repo = makeFakeRepository();
    const disabled = createAdminRoutes({ repository: repo, adminApiKey: null });
    expect((await disabled.request('/projects')).status).toBe(503);

    const enabled = createAdminRoutes({ repository: repo, adminApiKey: 'test-admin-key' });
    expect((await enabled.request('/projects')).status).toBe(401);
    expect(
      (await enabled.request('/projects', { headers: { Authorization: 'Bearer wrong' } })).status,
    ).toBe(401);
  });

  it('supports full project CRUD, duplicate detection, owner filtering, and report listing', async () => {
    const repo = makeFakeRepository();
    const router = createAdminRoutes({ repository: repo, adminApiKey: 'test-admin-key' });

    // Create project owned by user A
    const createRes = await router.request('/projects', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        projectKey: 'eng-app',
        ownerUserId: '11111111-1111-4111-8111-111111111111',
        displayName: '12th English App',
        owner: 'hariprasath-7',
        repo: '12-english-webapp',
        allowedOrigins: ['https://12-english-webapp-endv.vercel.app/'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { project: ProjectRecord };
    expect(created.project.allowedOrigins).toEqual(['https://12-english-webapp-endv.vercel.app']);
    expect(created.project.requireOrigin).toBe(true);

    // Duplicate returns 409
    const dupRes = await router.request('/projects', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        projectKey: 'eng-app',
        owner: 'hariprasath-7',
        repo: '12-english-webapp',
        allowedOrigins: ['https://example.com'],
      }),
    });
    expect(dupRes.status).toBe(409);

    // Filter by owner
    const listMine = (await (
      await router.request('/projects?ownerUserId=11111111-1111-4111-8111-111111111111', {
        headers: auth,
      })
    ).json()) as { projects: ProjectRecord[] };
    expect(listMine.projects).toHaveLength(1);

    const listOther = (await (
      await router.request('/projects?ownerUserId=22222222-2222-4222-8222-222222222222', {
        headers: auth,
      })
    ).json()) as { projects: ProjectRecord[] };
    expect(listOther.projects).toHaveLength(0);

    // Update
    const patchRes = await router.request('/projects/eng-app', {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ displayName: 'TN 12 English' }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { project: ProjectRecord }).project.displayName).toBe(
      'TN 12 English',
    );

    // Report log
    await repo.recordReport({
      id: 'bd-12345678',
      projectKey: 'eng-app',
      title: 'Button overlap',
      category: 'ui',
      severity: 'medium',
      issueNumber: 5,
      screenshotCount: 1,
      pageUrl: 'https://12-english-webapp-endv.vercel.app/synonyms',
      reporterName: 'Ada',
      reporterEmail: null,
    });
    const reportsRes = await router.request('/projects/eng-app/reports', { headers: auth });
    expect(reportsRes.status).toBe(200);
    const reportsBody = (await reportsRes.json()) as { reports: ReportLogEntry[] };
    expect(reportsBody.reports).toHaveLength(1);
    expect(reportsBody.reports[0]?.id).toBe('bd-12345678');

    // Delete
    const delRes = await router.request('/projects/eng-app', {
      method: 'DELETE',
      headers: auth,
    });
    expect(delRes.status).toBe(200);
    expect((await router.request('/projects/eng-app', { headers: auth })).status).toBe(404);
  });
});
