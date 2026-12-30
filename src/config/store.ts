import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { BugDropServerConfig, ConfigStore, ProjectConfig } from '../types/index.js';
import {
  GITHUB_USERNAME_REGEX,
  MAX_GITHUB_NOTIFY_RECIPIENTS,
} from '../services/notifications.js';

const githubUsernameSchema = z
  .string()
  .trim()
  .transform((val) => val.replace(/^@+/, ''))
  .refine((val) => GITHUB_USERNAME_REGEX.test(val), 'Invalid GitHub username');

const projectConfigSchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  ownerGithubLogin: githubUsernameSchema.optional(),
  installationId: z.number().int().positive().optional(),
  allowedOrigins: z.array(z.string().min(1)).default([]),
  requireOrigin: z.boolean().default(false),
  assetsBranch: z.string().min(1).default('bugdrop-assets'),
  storage: z.enum(['github-branch', 's3']).default('github-branch'),
  exposeIssueUrl: z.boolean().default(false),
  exposeIssueNumber: z.boolean().default(false),
  titlePrefix: z.string().max(40).optional(),
  labels: z
    .object({
      base: z.array(z.string().min(1).max(50)).default(['bugdrop']),
      autoCreate: z.boolean().default(true),
    })
    .default({ base: ['bugdrop'], autoCreate: true }),
  rateLimit: z
    .object({
      windowMs: z.number().int().positive().optional(),
      perIp: z.number().int().positive().optional(),
      perProject: z.number().int().positive().optional(),
    })
    .optional(),
  turnstile: z
    .object({
      enabled: z.boolean().default(false),
      secretEnv: z.string().min(1).optional(),
    })
    .optional(),
  notifications: z
    .object({
      enabled: z.boolean().default(true),
      githubUsers: z.array(githubUsernameSchema).max(MAX_GITHUB_NOTIFY_RECIPIENTS).default([]),
      minSeverity: z.enum(['low', 'medium', 'high', 'critical']).default('low'),
    })
    .optional(),
});

const serverConfigSchema = z.object({
  projects: z.record(z.string().min(1), projectConfigSchema),
});

export class InMemoryConfigStore implements ConfigStore {
  private readonly projects: Map<string, ProjectConfig>;

  constructor(config: BugDropServerConfig) {
    const parsed = serverConfigSchema.parse(config);
    this.projects = new Map(Object.entries(parsed.projects));
  }

  async getProject(projectKey: string): Promise<ProjectConfig | null> {
    return this.projects.get(projectKey) ?? null;
  }

  async listProjectKeys(): Promise<string[]> {
    return Array.from(this.projects.keys());
  }
}

export function parseConfigJson(rawJson: string): InMemoryConfigStore {
  const json: unknown = JSON.parse(rawJson);
  const parsed = serverConfigSchema.parse(json);
  return new InMemoryConfigStore(parsed);
}

export class JsonFileConfigStore implements ConfigStore {
  private cached: InMemoryConfigStore | null = null;

  constructor(private readonly filePath: string) {}

  private async load(): Promise<InMemoryConfigStore> {
    if (!this.cached) {
      const raw = await readFile(this.filePath, 'utf8');
      const json: unknown = JSON.parse(raw);
      const parsed = serverConfigSchema.parse(json);
      this.cached = new InMemoryConfigStore(parsed);
    }
    return this.cached;
  }

  async reload(): Promise<void> {
    this.cached = null;
    await this.load();
  }

  async getProject(projectKey: string): Promise<ProjectConfig | null> {
    const store = await this.load();
    return store.getProject(projectKey);
  }

  async listProjectKeys(): Promise<string[]> {
    const store = await this.load();
    return store.listProjectKeys();
  }
}
