import { describe, expect, it, vi } from 'vitest';
import { GitHubClient } from '../src/github/client.js';
import { formatIssueBody } from '../src/services/markdown.js';
import {
  resolveGitHubNotifyRecipients,
  sanitizeGitHubUsernames,
  shouldNotifyForSeverity,
  type ReportNotifier,
} from '../src/services/notifications.js';
import { ReportService } from '../src/services/reportService.js';
import { createAdminRoutes } from '../src/api/adminRoutes.js';
import { parseConfigJson } from '../src/config/store.js';
import type { ProjectConfig, ValidatedReport } from '../src/types/index.js';
import type {
  BugDropUserRecord,
  ProjectRecord,
  ProjectRepository,
  ReportLogEntry,
} from '../src/config/postgresStore.js';
import { recordToProjectConfig } from '../src/config/postgresStore.js';

const baseReport: ValidatedReport = {
  projectKey: 'demo',
  title: 'Checkout crashes',
  description: 'Clicking Pay crashes the page.',
  category: 'bug',
  severity: 'high',
  environment: {
    url: 'https://app.example.com/checkout',
    userAgent: 'TestBrowser/1.0',
    viewport: { width: 1280, height: 720 },
    timestamp: '2026-12-30T10:00:00.000Z',
  },
  consoleErrors: [],
  networkErrors: [],
  breadcrumbs: [],
  screenshots: [],
};

const baseProject: ProjectConfig = {
  owner: 'my-org',
  repo: 'my-repo',
  ownerGithubLogin: 'hariprasath-7',
  allowedOrigins: ['https://app.example.com'],
  requireOrigin: true,
  assetsBranch: 'bugdrop-assets',
  storage: 'github-branch',
  exposeIssueUrl: false,
  exposeIssueNumber: false,
  labels: { base: ['bugdrop'], autoCreate: true },
};

describe('notification helpers', () => {
  it('sanitizes, deduplicates, drops invalid handles, and caps at 10', () => {
    const result = sanitizeGitHubUsernames([
      ' @Alice ',
      'alice',
      'bob-1',
      'bad user',
      '../evil',
      '-starts-with-dash',
      'u1',
      'u2',
      'u3',
      'u4',
      'u5',
      'u6',
      'u7',
      'u8',
      'u9',
    ]);
    expect(result).toEqual(['Alice', 'bob-1', 'u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8']);
    expect(result).toHaveLength(10);
  });

  it('evaluates minimum severity ordering accurately', () => {
    expect(shouldNotifyForSeverity('low', 'low')).toBe(true);
    expect(shouldNotifyForSeverity('low', 'high')).toBe(false);
    expect(shouldNotifyForSeverity('medium', 'high')).toBe(false);
    expect(shouldNotifyForSeverity('high', 'high')).toBe(true);
    expect(shouldNotifyForSeverity('critical', 'high')).toBe(true);
  });

  it('resolves recipients with owner fallback, filtering, and org safety', () => {
    // Defaults to ownerGithubLogin when notifications is omitted (existing projects)
    expect(resolveGitHubNotifyRecipients(baseReport, baseProject)).toEqual(['hariprasath-7']);

    // Respects explicit githubUsers list over ownerGithubLogin
    expect(
      resolveGitHubNotifyRecipients(baseReport, {
        ...baseProject,
        notifications: { enabled: true, githubUsers: ['@alice', 'bob'], minSeverity: 'low' },
      }),
    ).toEqual(['alice', 'bob']);

    // Respects enabled: false
    expect(
      resolveGitHubNotifyRecipients(baseReport, {
        ...baseProject,
        notifications: { enabled: false, githubUsers: ['alice'], minSeverity: 'low' },
      }),
    ).toEqual([]);

    // Respects minSeverity
    expect(
      resolveGitHubNotifyRecipients(
        { severity: 'medium' },
        {
          ...baseProject,
          notifications: { enabled: true, githubUsers: ['alice'], minSeverity: 'high' },
        },
      ),
    ).toEqual([]);

    // Never falls back to project.owner (could be an organization)
    expect(
      resolveGitHubNotifyRecipients(baseReport, {
        ownerGithubLogin: undefined,
        notifications: { enabled: true, githubUsers: [], minSeverity: 'low' },
      }),
    ).toEqual([]);
  });

  it('parses optional notifications block in BUGDROP_CONFIG_JSON', async () => {
    const store = parseConfigJson(
      JSON.stringify({
        projects: {
          web: {
            owner: 'acme',
            repo: 'web',
            allowedOrigins: ['https://web.example.com'],
            notifications: {
              enabled: true,
              githubUsers: ['@hariprasath-7'],
              minSeverity: 'high',
            },
          },
        },
      }),
    );
    const proj = await store.getProject('web');
    expect(proj?.notifications).toEqual({
      enabled: true,
      githubUsers: ['hariprasath-7'],
      minSeverity: 'high',
    });
  });
});

describe('formatIssueBody notify footer', () => {
  it('omits Notify line when no recipients are passed', () => {
    const body = formatIssueBody({ reportId: 'bd-11111111', report: baseReport, assets: [] });
    expect(body).not.toContain('**Notify:**');
  });

  it('includes Notify mentions when recipients are provided', () => {
    const body = formatIssueBody({
      reportId: 'bd-11111111',
      report: baseReport,
      assets: [],
      notifyUsers: ['alice', 'bob'],
    });
    expect(body).toContain('**Notify:** @alice @bob');
  });
});

describe('GitHubClient.createIssue assignees fallback', () => {
  it('retries without assignees when GitHub returns 422', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(parsed);
      if (parsed.assignees) {
        return new Response(JSON.stringify({ message: 'Validation Failed' }), { status: 422 });
      }
      return new Response(
        JSON.stringify({ number: 77, html_url: 'https://github.com/my-org/my-repo/issues/77' }),
        { status: 201 },
      );
    });

    const client = new GitHubClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const issue = await client.createIssue({
      owner: 'my-org',
      repo: 'my-repo',
      title: 'Test',
      body: 'Body',
      labels: ['bugdrop'],
      assignees: ['non-collaborator'],
      token: 'ghs_tok',
    });

    expect(issue.number).toBe(77);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.assignees).toEqual(['non-collaborator']);
    expect(bodies[1]?.assignees).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});

describe('ReportService notifications and notifier hook', () => {
  it('assigns, @mentions, and runs pluggable notifiers without failing submission', async () => {
    let issuePayload: { body?: string; assignees?: string[] } | undefined;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/labels?per_page=100')) {
        return new Response(JSON.stringify([{ name: 'bugdrop' }]), { status: 200 });
      }
      if (url.endsWith('/labels')) {
        return new Response(JSON.stringify({ name: 'ok' }), { status: 201 });
      }
      if (url.endsWith('/issues')) {
        issuePayload = JSON.parse(String(init?.body)) as { body?: string; assignees?: string[] };
        return new Response(
          JSON.stringify({ number: 99, html_url: 'https://github.com/my-org/my-repo/issues/99' }),
          { status: 201 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const okNotify = vi.fn(async () => {});
    const notifiers: ReportNotifier[] = [
      { name: 'failing-webhook', notify: async () => { throw new Error('boom'); } },
      { name: 'ok-webhook', notify: okNotify },
    ];

    const service = new ReportService({
      tokenProvider: { getInstallationToken: async () => 'ghs_tok' },
      github: new GitHubClient({ fetchImpl: fetchImpl as unknown as typeof fetch }),
      storageAdapters: {
        'github-branch': { name: 'github-branch', uploadScreenshots: async () => [] },
      },
      notifiers,
    });

    const result = await service.submitReport(baseReport, baseProject);
    expect(result.status).toBe('created');
    expect(issuePayload?.assignees).toEqual(['hariprasath-7']);
    expect(issuePayload?.body).toContain('**Notify:** @hariprasath-7');
    expect(okNotify).toHaveBeenCalledTimes(1);
    expect(okNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        issueNumber: 99,
        issueUrl: 'https://github.com/my-org/my-repo/issues/99',
        notifiedUsers: ['hariprasath-7'],
      }),
      baseProject,
    );
    expect(errSpy).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });
});

describe('adminRoutes notifications validation', () => {
  function makeRepo(): ProjectRepository {
    const store = new Map<string, ProjectRecord>();
    return {
      async getProject(k) {
        const r = store.get(k);
        return r ? recordToProjectConfig(r) : null;
      },
      async listProjectKeys() {
        return Array.from(store.keys());
      },
      async listProjects() {
        return Array.from(store.values());
      },
      async getProjectRecord(k) {
        return store.get(k) ?? null;
      },
      async createProject(input) {
        const now = new Date().toISOString();
        const rec: ProjectRecord = {
          id: 'p1',
          projectKey: input.projectKey,
          ownerUserId: input.ownerUserId ?? null,
          ownerGithubLogin: 'hariprasath-7',
          displayName: input.displayName ?? null,
          owner: input.owner,
          repo: input.repo,
          installationId: null,
          allowedOrigins: input.allowedOrigins,
          requireOrigin: true,
          assetsBranch: 'bugdrop-assets',
          storage: 'github-branch',
          exposeIssueUrl: false,
          exposeIssueNumber: false,
          titlePrefix: '[BugDrop]',
          labels: { base: ['bugdrop'], autoCreate: true },
          rateLimit: {},
          turnstile: { enabled: false },
          notifications: {
            enabled: input.notifications?.enabled ?? true,
            githubUsers: input.notifications?.githubUsers ?? [],
            minSeverity: input.notifications?.minSeverity ?? 'low',
          },
          isActive: true,
          createdAt: now,
          updatedAt: now,
        };
        store.set(rec.projectKey, rec);
        return rec;
      },
      async updateProject(k, input) {
        const existing = store.get(k);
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
          notifications: {
            enabled: input.notifications?.enabled ?? existing.notifications?.enabled ?? true,
            githubUsers:
              input.notifications?.githubUsers ?? existing.notifications?.githubUsers ?? [],
            minSeverity:
              input.notifications?.minSeverity ?? existing.notifications?.minSeverity ?? 'low',
          },
          updatedAt: new Date().toISOString(),
        };
        store.set(k, updated);
        return updated;
      },
      async deleteProject(k) {
        return store.delete(k);
      },
      async upsertUser(): Promise<BugDropUserRecord> {
        throw new Error('unused');
      },
      async recordReport(_e: Omit<ReportLogEntry, 'createdAt'>) {},
      async listReports() {
        return [];
      },
    };
  }

  it('normalizes valid notifications and rejects invalid GitHub usernames', async () => {
    const headers = { Authorization: 'Bearer k', 'Content-Type': 'application/json' };
    const router = createAdminRoutes({ repository: makeRepo(), adminApiKey: 'k' });

    const badRes = await router.request('/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectKey: 'proj-bad',
        owner: 'acme',
        repo: 'web',
        allowedOrigins: ['https://app.example.com'],
        notifications: { enabled: true, githubUsers: ['invalid user!'], minSeverity: 'high' },
      }),
    });
    expect(badRes.status).toBe(400);

    const okRes = await router.request('/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectKey: 'proj-ok',
        owner: 'acme',
        repo: 'web',
        allowedOrigins: ['https://app.example.com'],
        notifications: {
          enabled: true,
          githubUsers: ['@Alice', 'alice', 'bob-99'],
          minSeverity: 'high',
        },
      }),
    });
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as { project: ProjectRecord };
    expect(created.project.notifications).toEqual({
      enabled: true,
      githubUsers: ['Alice', 'bob-99'],
      minSeverity: 'high',
    });

    // Unrelated PATCH preserves notifications
    const patchRes = await router.request('/projects/proj-ok', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ displayName: 'Renamed App' }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as { project: ProjectRecord };
    expect(updated.project.notifications).toEqual({
      enabled: true,
      githubUsers: ['Alice', 'bob-99'],
      minSeverity: 'high',
    });
  });

  it('saves and returns non-blocking warning when a username is not assignable', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/assignees?')) {
        return new Response(JSON.stringify([{ login: 'Alice' }]), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const headers = { Authorization: 'Bearer k', 'Content-Type': 'application/json' };
    const router = createAdminRoutes({
      repository: makeRepo(),
      adminApiKey: 'k',
      github: new GitHubClient({ fetchImpl: fetchImpl as unknown as typeof fetch }),
      tokenProvider: { getInstallationToken: async () => 'ghs_tok' },
    });

    await router.request('/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectKey: 'proj-warn',
        owner: 'acme',
        repo: 'web',
        allowedOrigins: ['https://app.example.com'],
      }),
    });

    const warnRes = await router.request('/projects/proj-warn', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        notifications: {
          enabled: true,
          githubUsers: ['alice', 'bobb-typo'],
          minSeverity: 'low',
        },
      }),
    });
    expect(warnRes.status).toBe(200);
    const warnBody = (await warnRes.json()) as {
      project: ProjectRecord;
      warnings?: string[];
      invalidNotifyUsers?: string[];
    };
    expect(warnBody.project.notifications?.githubUsers).toEqual(['alice', 'bobb-typo']);
    expect(warnBody.invalidNotifyUsers).toEqual(['bobb-typo']);
    expect(warnBody.warnings?.[0]).toContain('@bobb-typo');

    // Fixing the typo clears warnings cleanly
    const cleanRes = await router.request('/projects/proj-warn', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        notifications: {
          enabled: true,
          githubUsers: ['alice'],
          minSeverity: 'low',
        },
      }),
    });
    expect(cleanRes.status).toBe(200);
    const cleanBody = (await cleanRes.json()) as {
      warnings?: string[];
      invalidNotifyUsers?: string[];
    };
    expect(cleanBody.warnings).toBeUndefined();
    expect(cleanBody.invalidNotifyUsers).toBeUndefined();
  });
});

describe('GitHubClient assignee filtering and ReportService integration', () => {
  it('filters valid assignees with caching, case-insensitivity, and graceful API failure', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      calls++;
      const url = String(input);
      if (url.includes('/assignees?')) {
        return new Response(JSON.stringify([{ login: 'Alice' }, { login: 'carol' }]), {
          status: 200,
        });
      }
      return new Response('err', { status: 500 });
    });

    const client = new GitHubClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const first = await client.filterValidAssignees({
      owner: 'my-org',
      repo: 'my-repo',
      candidates: ['alice', 'bobb-typo', 'CAROL'],
      token: 'ghs_tok',
    });
    expect(first).toEqual({
      valid: ['alice', 'CAROL'],
      invalid: ['bobb-typo'],
      checked: true,
    });
    expect(calls).toBe(1);

    // Second call uses cache (no extra HTTP call)
    const second = await client.filterValidAssignees({
      owner: 'my-org',
      repo: 'my-repo',
      candidates: ['alice', 'dave'],
      token: 'ghs_tok',
    });
    expect(second).toEqual({ valid: ['alice'], invalid: ['dave'], checked: true });
    expect(calls).toBe(1);

    // Outage returns checked: false and keeps all candidates
    const failingClient = new GitHubClient({
      fetchImpl: (async () => new Response('down', { status: 502 })) as unknown as typeof fetch,
    });
    const fallback = await failingClient.filterValidAssignees({
      owner: 'my-org',
      repo: 'my-repo',
      candidates: ['alice', 'bob'],
      token: 'ghs_tok',
    });
    expect(fallback).toEqual({ valid: ['alice', 'bob'], invalid: [], checked: false });
  });

  it('assigns only valid collaborators while keeping everyone in Notify body mentions', async () => {
    let issuePayload: { body?: string; assignees?: string[] } | undefined;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/labels?per_page=100')) {
        return new Response(JSON.stringify([{ name: 'bugdrop' }]), { status: 200 });
      }
      if (url.endsWith('/labels')) {
        return new Response(JSON.stringify({ name: 'ok' }), { status: 201 });
      }
      if (url.includes('/assignees?')) {
        return new Response(JSON.stringify([{ login: 'alice' }]), { status: 200 });
      }
      if (url.endsWith('/issues')) {
        issuePayload = JSON.parse(String(init?.body)) as { body?: string; assignees?: string[] };
        return new Response(
          JSON.stringify({ number: 120, html_url: 'https://github.com/my-org/my-repo/issues/120' }),
          { status: 201 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const service = new ReportService({
      tokenProvider: { getInstallationToken: async () => 'ghs_tok' },
      github: new GitHubClient({ fetchImpl: fetchImpl as unknown as typeof fetch }),
      storageAdapters: {
        'github-branch': { name: 'github-branch', uploadScreenshots: async () => [] },
      },
    });

    await service.submitReport(baseReport, {
      ...baseProject,
      notifications: {
        enabled: true,
        githubUsers: ['alice', 'bobb-typo'],
        minSeverity: 'low',
      },
    });

    expect(issuePayload?.assignees).toEqual(['alice']);
    expect(issuePayload?.body).toContain('**Notify:** @alice @bobb-typo');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
