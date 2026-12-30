import type pg from 'pg';
import type { BugSeverity, ConfigStore, ProjectConfig } from '../types/index.js';
import { sanitizeGitHubUsernames } from '../services/notifications.js';

export interface ProjectNotificationsRecord {
  enabled: boolean;
  githubUsers: string[];
  minSeverity: BugSeverity;
}

export interface ProjectRecord {
  id: string;
  projectKey: string;
  ownerUserId: string | null;
  ownerGithubLogin?: string | null;
  displayName: string | null;
  owner: string;
  repo: string;
  installationId: number | null;
  allowedOrigins: string[];
  requireOrigin: boolean;
  assetsBranch: string;
  storage: 'github-branch' | 's3';
  exposeIssueUrl: boolean;
  exposeIssueNumber: boolean;
  titlePrefix: string | null;
  labels: { base: string[]; autoCreate: boolean };
  rateLimit: { windowMs?: number; perIp?: number; perProject?: number };
  turnstile: { enabled: boolean; secretEnv?: string };
  notifications?: ProjectNotificationsRecord;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertProjectInput {
  projectKey: string;
  ownerUserId?: string | null;
  displayName?: string | null;
  owner: string;
  repo: string;
  installationId?: number | null;
  allowedOrigins: string[];
  requireOrigin?: boolean;
  assetsBranch?: string;
  storage?: 'github-branch' | 's3';
  exposeIssueUrl?: boolean;
  exposeIssueNumber?: boolean;
  titlePrefix?: string | null;
  labels?: { base?: string[]; autoCreate?: boolean };
  rateLimit?: { windowMs?: number; perIp?: number; perProject?: number };
  turnstile?: { enabled?: boolean; secretEnv?: string };
  notifications?: { enabled?: boolean; githubUsers?: string[]; minSeverity?: BugSeverity };
  isActive?: boolean;
}

export interface UpdateProjectInput {
  displayName?: string | null;
  owner?: string;
  repo?: string;
  installationId?: number | null;
  allowedOrigins?: string[];
  requireOrigin?: boolean;
  assetsBranch?: string;
  storage?: 'github-branch' | 's3';
  exposeIssueUrl?: boolean;
  exposeIssueNumber?: boolean;
  titlePrefix?: string | null;
  labels?: { base?: string[]; autoCreate?: boolean };
  rateLimit?: { windowMs?: number; perIp?: number; perProject?: number };
  turnstile?: { enabled?: boolean; secretEnv?: string };
  notifications?: { enabled?: boolean; githubUsers?: string[]; minSeverity?: BugSeverity };
  isActive?: boolean;
}

export interface BugDropUserRecord {
  id: string;
  githubUserId: number;
  githubLogin: string;
  avatarUrl: string | null;
  email: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportLogEntry {
  id: string;
  projectKey: string;
  title: string;
  category: string;
  severity: string;
  issueNumber: number | null;
  screenshotCount: number;
  pageUrl: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  createdAt: string;
}

export interface ProjectRepository extends ConfigStore {
  listProjects(options?: { ownerUserId?: string }): Promise<ProjectRecord[]>;
  getProjectRecord(projectKey: string): Promise<ProjectRecord | null>;
  createProject(input: UpsertProjectInput): Promise<ProjectRecord>;
  updateProject(projectKey: string, input: UpdateProjectInput): Promise<ProjectRecord | null>;
  deleteProject(projectKey: string): Promise<boolean>;
  upsertUser(input: {
    githubUserId: number;
    githubLogin: string;
    avatarUrl?: string | null;
    email?: string | null;
  }): Promise<BugDropUserRecord>;
  recordReport(entry: Omit<ReportLogEntry, 'createdAt'>): Promise<void>;
  listReports(projectKey: string, limit?: number): Promise<ReportLogEntry[]>;
}

interface ProjectRow {
  id: string;
  project_key: string;
  owner_user_id: string | null;
  display_name: string | null;
  github_owner: string;
  github_repo: string;
  installation_id: string | number | null;
  allowed_origins: string[];
  require_origin: boolean;
  assets_branch: string;
  storage: 'github-branch' | 's3';
  expose_issue_url: boolean;
  expose_issue_number: boolean;
  title_prefix: string | null;
  labels_base: string[];
  labels_auto_create: boolean;
  rate_limit_window_ms: number | null;
  rate_limit_per_ip: number | null;
  rate_limit_per_project: number | null;
  turnstile_enabled: boolean;
  turnstile_secret_env: string | null;
  notify_enabled?: boolean | null;
  notify_github_users?: string[] | null;
  notify_min_severity?: BugSeverity | null;
  owner_github_login?: string | null;
  is_active: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapProjectRow(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    projectKey: row.project_key,
    ownerUserId: row.owner_user_id,
    ownerGithubLogin: row.owner_github_login ?? null,
    displayName: row.display_name,
    owner: row.github_owner,
    repo: row.github_repo,
    installationId: row.installation_id !== null ? Number(row.installation_id) : null,
    allowedOrigins: row.allowed_origins ?? [],
    requireOrigin: row.require_origin,
    assetsBranch: row.assets_branch,
    storage: row.storage,
    exposeIssueUrl: row.expose_issue_url,
    exposeIssueNumber: row.expose_issue_number,
    titlePrefix: row.title_prefix,
    labels: {
      base: row.labels_base ?? ['bugdrop'],
      autoCreate: row.labels_auto_create,
    },
    rateLimit: {
      windowMs: row.rate_limit_window_ms ?? undefined,
      perIp: row.rate_limit_per_ip ?? undefined,
      perProject: row.rate_limit_per_project ?? undefined,
    },
    turnstile: {
      enabled: row.turnstile_enabled,
      secretEnv: row.turnstile_secret_env ?? undefined,
    },
    notifications: {
      enabled: row.notify_enabled ?? true,
      githubUsers: sanitizeGitHubUsernames(row.notify_github_users ?? []),
      minSeverity: row.notify_min_severity ?? 'low',
    },
    isActive: row.is_active,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function recordToProjectConfig(record: ProjectRecord): ProjectConfig {
  return {
    owner: record.owner,
    repo: record.repo,
    ownerGithubLogin: record.ownerGithubLogin ?? undefined,
    installationId: record.installationId ?? undefined,
    allowedOrigins: record.allowedOrigins,
    requireOrigin: record.requireOrigin,
    assetsBranch: record.assetsBranch,
    storage: record.storage,
    exposeIssueUrl: record.exposeIssueUrl,
    exposeIssueNumber: record.exposeIssueNumber,
    titlePrefix: record.titlePrefix ?? undefined,
    labels: record.labels,
    rateLimit: record.rateLimit,
    turnstile: record.turnstile,
    notifications: record.notifications,
  };
}

interface CacheEntry {
  config: ProjectConfig | null;
  expiresAtMs: number;
}

export class PostgresConfigStore implements ProjectRepository {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly pool: pg.Pool,
    private readonly cacheTtlMs = 30_000,
  ) {}

  invalidate(projectKey?: string): void {
    if (projectKey) {
      this.cache.delete(projectKey);
    } else {
      this.cache.clear();
    }
  }

  async getProject(projectKey: string): Promise<ProjectConfig | null> {
    const cached = this.cache.get(projectKey);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.config;
    }

    const record = await this.getProjectRecord(projectKey);
    const config = record && record.isActive ? recordToProjectConfig(record) : null;
    // Never cache missing/inactive results so newly registered projects work immediately
    // across all warm serverless instances.
    if (config) {
      this.cache.set(projectKey, { config, expiresAtMs: Date.now() + this.cacheTtlMs });
    } else {
      this.cache.delete(projectKey);
    }
    return config;
  }

  async listProjectKeys(): Promise<string[]> {
    const res = await this.pool.query<{ project_key: string }>(
      'SELECT project_key FROM bugdrop_projects WHERE is_active = true ORDER BY project_key ASC',
    );
    return res.rows.map((r) => r.project_key);
  }

  async listProjects(options?: { ownerUserId?: string }): Promise<ProjectRecord[]> {
    const res = options?.ownerUserId
      ? await this.pool.query<ProjectRow>(
          `SELECT p.*, u.github_login AS owner_github_login
           FROM bugdrop_projects p
           LEFT JOIN bugdrop_users u ON u.id = p.owner_user_id
           WHERE p.owner_user_id = $1
           ORDER BY p.created_at DESC`,
          [options.ownerUserId],
        )
      : await this.pool.query<ProjectRow>(
          `SELECT p.*, u.github_login AS owner_github_login
           FROM bugdrop_projects p
           LEFT JOIN bugdrop_users u ON u.id = p.owner_user_id
           ORDER BY p.created_at DESC`,
        );
    return res.rows.map(mapProjectRow);
  }

  async getProjectRecord(projectKey: string): Promise<ProjectRecord | null> {
    const res = await this.pool.query<ProjectRow>(
      `SELECT p.*, u.github_login AS owner_github_login
       FROM bugdrop_projects p
       LEFT JOIN bugdrop_users u ON u.id = p.owner_user_id
       WHERE p.project_key = $1
       LIMIT 1`,
      [projectKey],
    );
    const row = res.rows[0];
    return row ? mapProjectRow(row) : null;
  }

  async createProject(input: UpsertProjectInput): Promise<ProjectRecord> {
    const res = await this.pool.query<ProjectRow>(
      `WITH inserted AS (
        INSERT INTO bugdrop_projects (
          project_key, owner_user_id, display_name, github_owner, github_repo, installation_id,
          allowed_origins, require_origin, assets_branch, storage,
          expose_issue_url, expose_issue_number, title_prefix,
          labels_base, labels_auto_create,
          rate_limit_window_ms, rate_limit_per_ip, rate_limit_per_project,
          turnstile_enabled, turnstile_secret_env, is_active,
          notify_enabled, notify_github_users, notify_min_severity
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10,
          $11, $12, $13,
          $14, $15,
          $16, $17, $18,
          $19, $20, $21,
          $22, $23, $24
        ) RETURNING *
      )
      SELECT inserted.*, u.github_login AS owner_github_login
      FROM inserted
      LEFT JOIN bugdrop_users u ON u.id = inserted.owner_user_id`,
      [
        input.projectKey,
        input.ownerUserId ?? null,
        input.displayName ?? null,
        input.owner,
        input.repo,
        input.installationId ?? null,
        input.allowedOrigins,
        input.requireOrigin ?? true,
        input.assetsBranch ?? 'bugdrop-assets',
        input.storage ?? 'github-branch',
        input.exposeIssueUrl ?? false,
        input.exposeIssueNumber ?? false,
        input.titlePrefix ?? '[BugDrop]',
        input.labels?.base ?? ['bugdrop'],
        input.labels?.autoCreate ?? true,
        input.rateLimit?.windowMs ?? null,
        input.rateLimit?.perIp ?? null,
        input.rateLimit?.perProject ?? null,
        input.turnstile?.enabled ?? false,
        input.turnstile?.secretEnv ?? null,
        input.isActive ?? true,
        input.notifications?.enabled ?? true,
        sanitizeGitHubUsernames(input.notifications?.githubUsers ?? []),
        input.notifications?.minSeverity ?? 'low',
      ],
    );
    const record = mapProjectRow(res.rows[0]!);
    this.invalidate(record.projectKey);
    return record;
  }

  async updateProject(projectKey: string, input: UpdateProjectInput): Promise<ProjectRecord | null> {
    const existing = await this.getProjectRecord(projectKey);
    if (!existing) return null;

    const existingNotifications = existing.notifications ?? {
      enabled: true,
      githubUsers: [],
      minSeverity: 'low' as BugSeverity,
    };

    const res = await this.pool.query<ProjectRow>(
      `WITH updated AS (
        UPDATE bugdrop_projects SET
          display_name = $2,
          github_owner = $3,
          github_repo = $4,
          installation_id = $5,
          allowed_origins = $6,
          require_origin = $7,
          assets_branch = $8,
          storage = $9,
          expose_issue_url = $10,
          expose_issue_number = $11,
          title_prefix = $12,
          labels_base = $13,
          labels_auto_create = $14,
          rate_limit_window_ms = $15,
          rate_limit_per_ip = $16,
          rate_limit_per_project = $17,
          turnstile_enabled = $18,
          turnstile_secret_env = $19,
          is_active = $20,
          notify_enabled = $21,
          notify_github_users = $22,
          notify_min_severity = $23,
          updated_at = now()
        WHERE project_key = $1
        RETURNING *
      )
      SELECT updated.*, u.github_login AS owner_github_login
      FROM updated
      LEFT JOIN bugdrop_users u ON u.id = updated.owner_user_id`,
      [
        projectKey,
        input.displayName !== undefined ? input.displayName : existing.displayName,
        input.owner ?? existing.owner,
        input.repo ?? existing.repo,
        input.installationId !== undefined ? input.installationId : existing.installationId,
        input.allowedOrigins ?? existing.allowedOrigins,
        input.requireOrigin ?? existing.requireOrigin,
        input.assetsBranch ?? existing.assetsBranch,
        input.storage ?? existing.storage,
        input.exposeIssueUrl ?? existing.exposeIssueUrl,
        input.exposeIssueNumber ?? existing.exposeIssueNumber,
        input.titlePrefix !== undefined ? input.titlePrefix : existing.titlePrefix,
        input.labels?.base ?? existing.labels.base,
        input.labels?.autoCreate ?? existing.labels.autoCreate,
        input.rateLimit?.windowMs !== undefined
          ? input.rateLimit.windowMs
          : (existing.rateLimit.windowMs ?? null),
        input.rateLimit?.perIp !== undefined
          ? input.rateLimit.perIp
          : (existing.rateLimit.perIp ?? null),
        input.rateLimit?.perProject !== undefined
          ? input.rateLimit.perProject
          : (existing.rateLimit.perProject ?? null),
        input.turnstile?.enabled ?? existing.turnstile.enabled,
        input.turnstile?.secretEnv !== undefined
          ? input.turnstile.secretEnv
          : (existing.turnstile.secretEnv ?? null),
        input.isActive ?? existing.isActive,
        input.notifications?.enabled ?? existingNotifications.enabled,
        input.notifications?.githubUsers !== undefined
          ? sanitizeGitHubUsernames(input.notifications.githubUsers)
          : existingNotifications.githubUsers,
        input.notifications?.minSeverity ?? existingNotifications.minSeverity,
      ],
    );
    const updated = res.rows[0] ? mapProjectRow(res.rows[0]) : null;
    this.invalidate(projectKey);
    return updated;
  }

  async deleteProject(projectKey: string): Promise<boolean> {
    const res = await this.pool.query('DELETE FROM bugdrop_projects WHERE project_key = $1', [
      projectKey,
    ]);
    this.invalidate(projectKey);
    return (res.rowCount ?? 0) > 0;
  }

  async upsertUser(input: {
    githubUserId: number;
    githubLogin: string;
    avatarUrl?: string | null;
    email?: string | null;
  }): Promise<BugDropUserRecord> {
    const res = await this.pool.query<{
      id: string;
      github_user_id: string | number;
      github_login: string;
      avatar_url: string | null;
      email: string | null;
      created_at: Date | string;
      updated_at: Date | string;
    }>(
      `INSERT INTO bugdrop_users (github_user_id, github_login, avatar_url, email)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (github_user_id) DO UPDATE SET
         github_login = EXCLUDED.github_login,
         avatar_url = EXCLUDED.avatar_url,
         email = COALESCE(EXCLUDED.email, bugdrop_users.email),
         updated_at = now()
       RETURNING *`,
      [input.githubUserId, input.githubLogin, input.avatarUrl ?? null, input.email ?? null],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      githubUserId: Number(row.github_user_id),
      githubLogin: row.github_login,
      avatarUrl: row.avatar_url,
      email: row.email,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  async recordReport(entry: Omit<ReportLogEntry, 'createdAt'>): Promise<void> {
    await this.pool.query(
      `INSERT INTO bugdrop_reports (
        id, project_id, project_key, title, category, severity,
        issue_number, screenshot_count, page_url, reporter_name, reporter_email
      ) VALUES (
        $1,
        (SELECT id FROM bugdrop_projects WHERE project_key = $2 LIMIT 1),
        $2, $3, $4, $5, $6, $7, $8, $9, $10
      )`,
      [
        entry.id,
        entry.projectKey,
        entry.title,
        entry.category,
        entry.severity,
        entry.issueNumber,
        entry.screenshotCount,
        entry.pageUrl,
        entry.reporterName,
        entry.reporterEmail,
      ],
    );
  }

  async listReports(projectKey: string, limit = 50): Promise<ReportLogEntry[]> {
    const capped = Math.max(1, Math.min(limit, 200));
    const res = await this.pool.query<{
      id: string;
      project_key: string;
      title: string;
      category: string;
      severity: string;
      issue_number: number | null;
      screenshot_count: number;
      page_url: string | null;
      reporter_name: string | null;
      reporter_email: string | null;
      created_at: Date | string;
    }>(
      `SELECT id, project_key, title, category, severity, issue_number,
              screenshot_count, page_url, reporter_name, reporter_email, created_at
       FROM bugdrop_reports
       WHERE project_key = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [projectKey, capped],
    );
    return res.rows.map((r) => ({
      id: r.id,
      projectKey: r.project_key,
      title: r.title,
      category: r.category,
      severity: r.severity,
      issueNumber: r.issue_number,
      screenshotCount: r.screenshot_count,
      pageUrl: r.page_url,
      reporterName: r.reporter_name,
      reporterEmail: r.reporter_email,
      createdAt: toIso(r.created_at),
    }));
  }
}
