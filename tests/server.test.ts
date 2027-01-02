import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, verify } from 'node:crypto';
import { isOriginAllowed } from '../src/security/origin.js';
import { InMemoryRateLimiter } from '../src/security/rateLimit.js';
import { createGitHubAppJwt } from '../src/github/auth.js';
import { GitHubClient } from '../src/github/client.js';
import { GitHubBranchStorageAdapter } from '../src/storage/githubBranch.js';
import { InMemoryConfigStore, parseConfigJson } from '../src/config/store.js';
import { PostgresConfigStore } from '../src/config/postgresStore.js';
import { ReportService } from '../src/services/reportService.js';
import { createApp } from '../src/api/app.js';

const sampleEnv = {
  url: 'https://app.example.com/settings',
  userAgent: 'Mozilla/5.0 TestBrowser',
  viewport: { width: 1280, height: 720 },
  timestamp: '2026-12-24T15:30:00.000Z',
};

function makeFakeGitHub() {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });

    if (url.includes('/git/ref/heads/bugdrop-assets')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.endsWith('/git/blobs')) {
      return new Response(JSON.stringify({ sha: 'blob-sha-1' }), { status: 201 });
    }
    if (url.endsWith('/git/trees')) {
      return new Response(JSON.stringify({ sha: 'tree-sha-1' }), { status: 201 });
    }
    if (url.endsWith('/git/commits')) {
      return new Response(JSON.stringify({ sha: 'commit-sha-1' }), { status: 201 });
    }
    if (url.endsWith('/git/refs')) {
      return new Response(JSON.stringify({ ref: 'refs/heads/bugdrop-assets' }), { status: 201 });
    }
    if (url.includes('/contents/')) {
      return new Response(JSON.stringify({ content: { path: 'uploaded' } }), { status: 201 });
    }
    if (url.includes('/labels?per_page=100')) {
      return new Response(JSON.stringify([{ name: 'bugdrop' }]), { status: 200 });
    }
    if (url.endsWith('/labels')) {
      return new Response(JSON.stringify({ name: (body as { name: string }).name }), { status: 201 });
    }
    if (url.endsWith('/issues')) {
      return new Response(
        JSON.stringify({ number: 42, html_url: 'https://github.com/acme/private-app/issues/42' }),
        { status: 201 },
      );
    }
    return new Response('Not Found', { status: 404 });
  });

  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

function makeTestApp(options?: {
  exposeIssueUrl?: boolean;
  exposeIssueNumber?: boolean;
  requireOrigin?: boolean;
  turnstileEnabled?: boolean;
  perIp?: number;
  verifyTurnstile?: () => Promise<{ success: boolean }>;
}) {
  const { fetchImpl, calls } = makeFakeGitHub();
  const github = new GitHubClient({ fetchImpl });
  const configStore = new InMemoryConfigStore({
    projects: {
      demo: {
        owner: 'acme',
        repo: 'private-app',
        allowedOrigins: ['https://app.example.com', 'https://*.preview.example.com'],
        requireOrigin: options?.requireOrigin ?? false,
        assetsBranch: 'bugdrop-assets',
        storage: 'github-branch',
        exposeIssueUrl: options?.exposeIssueUrl ?? false,
        exposeIssueNumber: options?.exposeIssueNumber ?? false,
        titlePrefix: '[BugDrop]',
        labels: { base: ['bugdrop'], autoCreate: true },
        rateLimit: options?.perIp ? { windowMs: 60_000, perIp: options.perIp, perProject: 50 } : undefined,
        turnstile: options?.turnstileEnabled ? { enabled: true } : undefined,
      },
    },
  });

  const reportService = new ReportService({
    tokenProvider: { getInstallationToken: async () => 'ghs_test_token' },
    github,
    storageAdapters: { 'github-branch': new GitHubBranchStorageAdapter(github) },
  });

  const app = createApp({
    configStore,
    reportService,
    defaultTurnstileSecretKey: options?.turnstileEnabled ? 'secret-key' : null,
    verifyTurnstile: options?.verifyTurnstile,
    logger: () => {},
  });

  return { app, calls };
}

describe('origin allowlist', () => {
  it('matches exact and wildcard subdomains and blocks unauthorized origins', () => {
    const allowed = ['https://app.example.com', 'https://*.preview.example.com'];
    expect(isOriginAllowed('https://app.example.com', allowed)).toBe(true);
    expect(isOriginAllowed('https://pr-12.preview.example.com/', allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.com', allowed)).toBe(false);
    expect(isOriginAllowed(undefined, allowed)).toBe(false);
  });
});

describe('rate limiter', () => {
  it('enforces sliding window limits', async () => {
    const limiter = new InMemoryRateLimiter();
    expect((await limiter.check('k', 2, 10_000)).allowed).toBe(true);
    expect((await limiter.check('k', 2, 10_000)).allowed).toBe(true);
    expect((await limiter.check('k', 2, 10_000)).allowed).toBe(false);
  });
});

describe('GitHub App JWT', () => {
  it('signs a valid RS256 JWT with issuer and timestamps', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const jwt = createGitHubAppJwt({ appId: '98765', privateKey, nowSeconds: 1_700_000_000 });
    const [headerB64, payloadB64, sigB64] = jwt.split('.');
    expect(headerB64 && payloadB64 && sigB64).toBeTruthy();

    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      Buffer.from(sigB64!, 'base64url'),
    );
    expect(ok).toBe(true);

    const payload = JSON.parse(Buffer.from(payloadB64!, 'base64url').toString('utf8')) as {
      iss: string;
      iat: number;
      exp: number;
    };
    expect(payload.iss).toBe('98765');
    expect(payload.iat).toBe(1_700_000_000 - 60);
    expect(payload.exp).toBe(1_700_000_000 + 540);
  });
});

describe('POST /v1/reports', () => {
  it('responds to /health with version and uptime without leaking project info', async () => {
    const { app } = makeTestApp();
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const data = (await res.json()) as { status: string; version: string; uptimeSeconds: number };
    expect(data.status).toBe('ok');
    expect(typeof data.version).toBe('string');
    expect(typeof data.uptimeSeconds).toBe('number');
  });

  it('parses BUGDROP_CONFIG_JSON env payloads via parseConfigJson', async () => {
    const store = parseConfigJson(
      JSON.stringify({
        projects: {
          web: {
            owner: 'acme',
            repo: 'web-app',
            allowedOrigins: ['https://web.example.com'],
            requireOrigin: true,
          },
        },
      }),
    );
    const project = await store.getProject('web');
    expect(project?.requireOrigin).toBe(true);
    expect(project?.exposeIssueUrl).toBe(false);
    expect(project?.exposeIssueNumber).toBe(false);
  });

  it('rejects requests missing Origin header when requireOrigin is true', async () => {
    const { app } = makeTestApp({ requireOrigin: true });
    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'No origin header',
        description: 'Should be blocked when requireOrigin is enabled.',
        environment: sampleEnv,
      }),
    });
    expect(res.status).toBe(403);
  });

  it('creates an issue without exposing private URL by default and creates orphan branch for screenshots', async () => {
    const { app, calls } = makeTestApp();
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');

    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Save button fails',
        description: 'Clicking Save on settings page does nothing.',
        category: 'bug',
        severity: 'high',
        reporter: { name: 'Ada', email: 'ada@example.com' },
        environment: sampleEnv,
        consoleErrors: [
          {
            level: 'error',
            message: 'TypeError: cannot read properties of undefined',
            timestamp: '2026-12-24T15:29:50.000Z',
          },
        ],
        screenshots: [
          { filename: 'shot-1.png', mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64}` },
          { filename: 'shot-2.png', mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64}` },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const data = (await res.json()) as { status: string; issueNumber?: number; issueUrl?: string };
    expect(data.status).toBe('created');
    expect(data.issueNumber).toBeUndefined();
    expect(data.issueUrl).toBeUndefined();

    // Verify atomic multi-file commit: 2 parallel blobs + 1 tree + 1 commit + 1 orphan ref.
    expect(calls.filter((c) => c.url.endsWith('/git/blobs'))).toHaveLength(2);
    expect(calls.filter((c) => c.url.endsWith('/git/trees'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith('/git/commits'))).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith('/git/refs'))).toBe(true);

    const issueCall = calls.find((c) => c.url.endsWith('/issues'));
    const issueBody = issueCall?.body as { title: string; body: string; labels: string[] };
    expect(issueBody.title).toBe('[BugDrop] Save button fails');
    expect(issueBody.labels).toEqual(['bugdrop', 'type: bug', 'severity: high']);
    expect(issueBody.body).toContain('blob/bugdrop-assets/');
    expect(issueBody.body).toContain('?raw=true');
    expect(issueBody.body).toContain('Console Errors (1)');
  });

  it('exposes issueUrl and issueNumber only when enabled', async () => {
    const { app } = makeTestApp({ exposeIssueUrl: true, exposeIssueNumber: true });
    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Minor spacing issue',
        description: 'Header padding looks tight on mobile.',
        category: 'ui',
        severity: 'low',
        environment: sampleEnv,
      }),
    });

    expect(res.status).toBe(201);
    const data = (await res.json()) as { status: string; issueNumber?: number; issueUrl?: string };
    expect(data.issueNumber).toBe(42);
    expect(data.issueUrl).toBe('https://github.com/acme/private-app/issues/42');
  });

  it('accepts multipart/form-data reports with screenshot files', async () => {
    const { app, calls } = makeTestApp();
    const form = new FormData();
    form.set(
      'payload',
      JSON.stringify({
        projectKey: 'demo',
        title: 'Upload test',
        description: 'Testing multipart form data screenshot upload.',
        category: 'bug',
        severity: 'medium',
        environment: sampleEnv,
      }),
    );
    form.append('screenshots', new File([new Uint8Array([1, 2, 3, 4])], 'capture.png', { type: 'image/png' }));

    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: { Origin: 'https://app.example.com' },
      body: form,
    });

    expect(res.status).toBe(201);
    expect(calls.some((c) => c.url.endsWith('/git/blobs'))).toBe(true);
  });

  it('rejects disallowed origin, unknown project, honeypot spam, and failed turnstile', async () => {
    const { app, calls } = makeTestApp();
    const badOrigin = await app.request('/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Bad origin',
        description: 'Should be blocked by origin allowlist.',
        environment: sampleEnv,
      }),
    });
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get('access-control-allow-origin')).toBe('https://evil.example.com');
    const badOriginBody = (await badOrigin.json()) as {
      error: string;
      hint?: string;
      setupUrl?: string;
    };
    expect(badOriginBody.hint).toContain('BugDrop Dashboard');
    expect(badOriginBody.setupUrl).toBe(
      'https://bugdrop-dashboard.vercel.app/dashboard/demo?approveOrigin=https%3A%2F%2Fevil.example.com',
    );

    const unknownProj = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://new-app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'nope',
        title: 'Unknown project',
        description: 'Should return 404.',
        environment: sampleEnv,
      }),
    });
    expect(unknownProj.status).toBe(404);
    const unknownBody = (await unknownProj.json()) as {
      error: string;
      hint?: string;
      setupUrl?: string;
    };
    expect(unknownBody.hint).toContain('Authorize and register');
    expect(unknownBody.setupUrl).toBe(
      'https://bugdrop-dashboard.vercel.app/dashboard?setup=1&projectKey=nope&origin=https%3A%2F%2Fnew-app.example.com',
    );

    const bot = await app.request('/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Spam report',
        description: 'Bot filled the hidden field.',
        honeypot: 'http://spam.example',
        environment: sampleEnv,
      }),
    });
    expect(bot.status).toBe(201);
    expect(calls.length).toBe(0);

    const turnstileApp = makeTestApp({
      turnstileEnabled: true,
      verifyTurnstile: async () => ({ success: false }),
    }).app;
    const captchaFail = await turnstileApp.request('/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Captcha test',
        description: 'Should fail turnstile verification.',
        environment: sampleEnv,
      }),
    });
    expect(captchaFail.status).toBe(403);
  });

  it('enforces per-IP rate limiting', async () => {
    const { app } = makeTestApp({ perIp: 1 });
    const makeReq = () =>
      app.request('/v1/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.example.com',
          'X-Forwarded-For': '203.0.113.7',
        },
        body: JSON.stringify({
          projectKey: 'demo',
          title: 'Rate limit test',
          description: 'Checking sliding window enforcement.',
          environment: sampleEnv,
        }),
      });

    expect((await makeReq()).status).toBe(201);
    expect((await makeReq()).status).toBe(429);
  });

  it('includes optional networkErrors and breadcrumbs in formatted issue body', async () => {
    const { app, calls } = makeTestApp();
    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'API checkout failed',
        description: 'Clicking Pay returned HTTP 500.',
        environment: sampleEnv,
        networkErrors: [
          {
            method: 'POST',
            url: 'https://api.example.com/checkout?token=[redacted]',
            status: 500,
            durationMs: 243,
            source: 'fetch',
            timestamp: '2026-12-27T08:00:00.000Z',
          },
        ],
        breadcrumbs: [
          {
            type: 'navigation',
            message: '/cart -> /checkout',
            timestamp: '2026-12-27T07:59:55.000Z',
          },
          {
            type: 'click',
            message: 'button "Pay now"',
            timestamp: '2026-12-27T07:59:59.000Z',
          },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const issueCall = calls.find((c) => c.url.endsWith('/issues'));
    expect(issueCall).toBeDefined();
    const bodyText = (issueCall?.body as { body: string }).body;
    expect(bodyText).toContain('Failed Network Requests (1)');
    expect(bodyText).toContain('POST');
    expect(bodyText).toContain('243ms');
    expect(bodyText).toContain('User Breadcrumbs (2)');
    expect(bodyText).toContain('/cart -> /checkout');
    expect(bodyText).toContain('button "Pay now"');
  });

  it('accepts screenshotContext > 500 chars, renders per-screenshot context, and hides it from Custom Metadata', async () => {
    const { app, calls } = makeTestApp();
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
    const screenshotContext = JSON.stringify([
      {
        index: 1,
        filename: 'page-capture.webp',
        capturedAt: '2027-01-01T16:35:00.000Z',
        pagePath: '/learn/90171ebe-0ee3-4350-b364-c1ab73932573',
        pageUrl:
          'http://localhost:5173/learn/90171ebe-0ee3-4350-b364-c1ab73932573?topic=1.2&sum=exercise-10&step=1',
        caption: 'First state before clicking next',
        stepIndex: 1,
      },
      {
        index: 2,
        filename: 'page-capture.webp',
        capturedAt: '2027-01-01T16:35:15.000Z',
        pagePath: '/learn/90171ebe-0ee3-4350-b364-c1ab73932573',
        pageUrl:
          'http://localhost:5173/learn/90171ebe-0ee3-4350-b364-c1ab73932573?topic=1.2&sum=exercise-10&step=2',
        caption: 'Unexpected state after clicking next',
        stepIndex: 2,
      },
    ]);
    expect(screenshotContext.length).toBeGreaterThan(500);

    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Multi-page capture test',
        description: 'Ensuring long screenshotContext passes validation and renders cleanly.',
        environment: sampleEnv,
        metadata: {
          screenshotContext,
          release: '1.2.3',
        },
        screenshots: [
          { filename: 'shot-1.png', mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64}` },
          { filename: 'shot-2.png', mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64}` },
        ],
      }),
    });

    expect(res.status).toBe(201);
    const issueCall = calls.find((c) => c.url.endsWith('/issues'));
    const bodyText = (issueCall?.body as { body: string }).body;
    expect(bodyText).toContain('*First state before clicking next*');
    expect(bodyText).toContain('*Unexpected state after clicking next*');
    expect(bodyText).toContain('**Page:** `/learn/90171ebe-0ee3-4350-b364-c1ab73932573`');
    expect(bodyText).toContain('**Captured:** `2027-01-01T16:35:00.000Z`');
    expect(bodyText).toContain('**Captured:** `2027-01-01T16:35:15.000Z`');
    expect(bodyText).toContain('Custom Metadata');
    expect(bodyText).toContain('"release": "1.2.3"');
    expect(bodyText).not.toContain('"screenshotContext"');
  });

  it('hides Custom Metadata when screenshotContext is the only key and tolerates malformed JSON', async () => {
    const { app, calls } = makeTestApp();
    const res = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Malformed context test',
        description: 'Should not fail when legacy screenshotContext is malformed JSON.',
        environment: sampleEnv,
        metadata: {
          screenshotContext: '{not valid json',
        },
      }),
    });

    expect(res.status).toBe(201);
    const issueCall = calls.find((c) => c.url.endsWith('/issues'));
    const bodyText = (issueCall?.body as { body: string }).body;
    expect(bodyText).not.toContain('Custom Metadata');
  });

  it('still rejects other metadata strings exceeding 500 chars and enforces MAX_SCREENSHOTS = 6', async () => {
    const { app } = makeTestApp();
    const badMetaRes = await app.request('/v1/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://app.example.com',
      },
      body: JSON.stringify({
        projectKey: 'demo',
        title: 'Oversized metadata',
        description: 'Should reject generic metadata values longer than 500 chars.',
        environment: sampleEnv,
        metadata: {
          customNote: 'x'.repeat(501),
        },
      }),
    });
    expect(badMetaRes.status).toBe(400);
    const badMetaBody = (await badMetaRes.json()) as {
      error: string;
      details?: { fieldErrors?: Record<string, string[]> };
    };
    expect(badMetaBody.error).toBe('Invalid report payload');
    expect(badMetaBody.details?.fieldErrors?.metadata).toBeDefined();

    const makeMultipart = (count: number) => {
      const form = new FormData();
      form.set(
        'payload',
        JSON.stringify({
          projectKey: 'demo',
          title: 'Screenshot count test',
          description: 'Checking six allowed and seven rejected.',
          environment: sampleEnv,
        }),
      );
      for (let i = 0; i < count; i += 1) {
        form.append(
          'screenshots',
          new File([new Uint8Array([1, 2, 3, 4])], `shot-${i + 1}.png`, { type: 'image/png' }),
        );
      }
      return form;
    };

    const sixRes = await app.request('/v1/reports', {
      method: 'POST',
      headers: { Origin: 'https://app.example.com' },
      body: makeMultipart(6),
    });
    expect(sixRes.status).toBe(201);

    const sevenRes = await app.request('/v1/reports', {
      method: 'POST',
      headers: { Origin: 'https://app.example.com' },
      body: makeMultipart(7),
    });
    expect(sevenRes.status).toBe(400);
    const sevenBody = (await sevenRes.json()) as { error: string };
    expect(sevenBody.error).toContain('Maximum of 6 screenshots allowed');
  });

  it('does not cache missing projects in PostgresConfigStore', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'proj-1',
            project_key: 'fresh-proj',
            owner_user_id: null,
            display_name: 'Fresh',
            github_owner: 'acme',
            github_repo: 'fresh',
            installation_id: null,
            allowed_origins: ['https://fresh.example.com'],
            require_origin: true,
            assets_branch: 'bugdrop-assets',
            storage: 'github-branch',
            expose_issue_url: false,
            expose_issue_number: false,
            title_prefix: '[BugDrop]',
            labels_base: ['bugdrop'],
            labels_auto_create: true,
            rate_limit_window_ms: null,
            rate_limit_per_ip: null,
            rate_limit_per_project: null,
            turnstile_enabled: false,
            turnstile_secret_env: null,
            is_active: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        ],
      });
    const store = new PostgresConfigStore({ query } as unknown as ConstructorParameters<
      typeof PostgresConfigStore
    >[0]);

    expect(await store.getProject('fresh-proj')).toBeNull();
    const second = await store.getProject('fresh-proj');
    expect(second?.repo).toBe('fresh');
    expect(query).toHaveBeenCalledTimes(2);
  });
});
