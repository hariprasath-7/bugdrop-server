import { Hono } from 'hono';
import type { ConfigStore, RateLimiter } from '../types/index.js';
import { isOriginAllowed } from '../security/origin.js';
import { InMemoryRateLimiter } from '../security/rateLimit.js';
import { verifyTurnstileToken } from '../security/turnstile.js';
import { parseReportRequest, ValidationError } from '../services/validation.js';
import type { ReportService } from '../services/reportService.js';

export const SERVER_VERSION = '0.1.0';

export interface CreateAppOptions {
  configStore: ConfigStore;
  reportService: ReportService;
  rateLimiter?: RateLimiter;
  defaultRateLimit?: {
    windowMs: number;
    perIp: number;
    perProject: number;
  };
  defaultTurnstileSecretKey?: string | null;
  verifyTurnstile?: typeof verifyTurnstileToken;
  logger?: (entry: Record<string, unknown>) => void;
  getHealthDetails?: () => Record<string, unknown>;
  adminRouter?: Hono;
  dashboardUrl?: string;
}

const DEFAULT_DASHBOARD_URL = 'https://bugdrop-dashboard.vercel.app';

function defaultLogger(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), service: 'bugdrop-server', ...entry }));
}

function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  return 'unknown';
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const startedAtMs = Date.now();
  const rateLimiter = options.rateLimiter ?? new InMemoryRateLimiter();
  const defaultLimit = options.defaultRateLimit ?? {
    windowMs: 60_000,
    perIp: 10,
    perProject: 60,
  };
  const verifyTurnstileFn = options.verifyTurnstile ?? verifyTurnstileToken;
  const log = options.logger ?? defaultLogger;
  const dashboardUrl = (options.dashboardUrl ?? DEFAULT_DASHBOARD_URL).replace(/\/+$/, '');

  if (options.adminRouter) {
    app.route('/v1/admin', options.adminRouter);
  }

  app.get('/', (c) =>
    c.json({
      service: 'bugdrop-server',
      status: 'ok',
      version: SERVER_VERSION,
      endpoints: { health: 'GET /health', reports: 'POST /v1/reports' },
    }),
  );

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      version: SERVER_VERSION,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      ...(options.getHealthDetails ? options.getHealthDetails() : {}),
    }),
  );

  app.options('/v1/reports', (c) => {
    const origin = c.req.header('origin');
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-BugDrop-Project',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
    }
    return c.body(null, 204, headers);
  });

  app.post('/v1/reports', async (c) => {
    const requestStarted = Date.now();
    const origin = c.req.header('origin');
    const setCors = (allowedOrigin?: string) => {
      if (allowedOrigin) {
        c.header('Access-Control-Allow-Origin', allowedOrigin);
        c.header('Vary', 'Origin');
      }
    };

    let report;
    try {
      report = await parseReportRequest(c.req.raw);
    } catch (err) {
      if (err instanceof ValidationError) {
        setCors(origin);
        log({ event: 'report_rejected', reason: 'validation', status: err.status });
        return c.json({ error: err.message, details: err.details }, err.status);
      }
      throw err;
    }

    let project;
    try {
      project = await options.configStore.getProject(report.projectKey);
    } catch (err) {
      setCors(origin);
      log({
        event: 'report_error',
        reason: 'config_load_failed',
        message: err instanceof Error ? err.message : 'unknown',
        status: 500,
      });
      return c.json({ error: 'Server configuration error' }, 500);
    }

    if (!project) {
      setCors(origin);
      const setupParams = new URLSearchParams({
        setup: '1',
        projectKey: report.projectKey,
      });
      if (origin) setupParams.set('origin', origin);
      const setupUrl = `${dashboardUrl}/dashboard?${setupParams.toString()}`;
      log({
        event: 'report_rejected',
        reason: 'unknown_project',
        projectKey: report.projectKey,
        origin: origin ?? null,
        status: 404,
      });
      return c.json(
        {
          error: `Unknown projectKey "${report.projectKey}"`,
          hint: 'Authorize and register this project through the BugDrop Dashboard before sending reports. Do not invent a projectKey.',
          setupUrl,
        },
        404,
      );
    }

    if (project.requireOrigin && !origin) {
      log({
        event: 'report_rejected',
        reason: 'missing_origin',
        projectKey: report.projectKey,
        status: 403,
      });
      return c.json(
        {
          error: 'Origin header is required for this project',
          hint: 'Send reports from an allowed browser origin configured in the BugDrop Dashboard.',
          setupUrl: `${dashboardUrl}/dashboard/${encodeURIComponent(report.projectKey)}`,
        },
        403,
      );
    }

    if (origin && !isOriginAllowed(origin, project.allowedOrigins)) {
      // Allow browser JS to read the 403 error + setupUrl cleanly while still blocking submission.
      setCors(origin);
      const approveParams = new URLSearchParams({ approveOrigin: origin });
      const setupUrl = `${dashboardUrl}/dashboard/${encodeURIComponent(report.projectKey)}?${approveParams.toString()}`;
      log({
        event: 'report_rejected',
        reason: 'disallowed_origin',
        projectKey: report.projectKey,
        origin,
        status: 403,
      });
      return c.json(
        {
          error: 'Origin is not allowed for this project',
          hint: 'Authorize this origin in the BugDrop Dashboard so this site can send reports.',
          setupUrl,
        },
        403,
      );
    }

    setCors(origin);

    // Honeypot check: silently accept bots without creating GitHub issues.
    if (report.honeypot && report.honeypot.trim().length > 0) {
      log({ event: 'report_honeypot', status: 201 });
      return c.json({ id: `bd-${Math.random().toString(16).slice(2, 10)}`, status: 'created' }, 201);
    }

    const windowMs = project.rateLimit?.windowMs ?? defaultLimit.windowMs;
    const perIp = project.rateLimit?.perIp ?? defaultLimit.perIp;
    const perProject = project.rateLimit?.perProject ?? defaultLimit.perProject;
    const clientIp = getClientIp(c.req.raw);

    const ipCheck = await rateLimiter.check(`ip:${report.projectKey}:${clientIp}`, perIp, windowMs);
    if (!ipCheck.allowed) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((ipCheck.resetAt - Date.now()) / 1000))));
      log({ event: 'report_rate_limited', scope: 'ip', status: 429 });
      return c.json({ error: 'Too many requests from this IP. Please try again later.' }, 429);
    }

    const projectCheck = await rateLimiter.check(`proj:${report.projectKey}`, perProject, windowMs);
    if (!projectCheck.allowed) {
      c.header(
        'Retry-After',
        String(Math.max(1, Math.ceil((projectCheck.resetAt - Date.now()) / 1000))),
      );
      log({ event: 'report_rate_limited', scope: 'project', status: 429 });
      return c.json({ error: 'Project rate limit exceeded. Please try again later.' }, 429);
    }

    if (project.turnstile?.enabled) {
      const secretEnvName = project.turnstile.secretEnv;
      const secretKey =
        (secretEnvName ? process.env[secretEnvName] : undefined) ??
        options.defaultTurnstileSecretKey;
      if (!secretKey) {
        log({ event: 'report_error', reason: 'turnstile_misconfigured', status: 500 });
        return c.json({ error: 'Turnstile is enabled but secret key is not configured' }, 500);
      }
      const turnstileResult = await verifyTurnstileFn({
        token: report.turnstileToken,
        secretKey,
        remoteIp: clientIp === 'unknown' ? undefined : clientIp,
      });
      if (!turnstileResult.success) {
        log({ event: 'report_rejected', reason: 'turnstile_failed', status: 403 });
        return c.json({ error: 'Captcha verification failed' }, 403);
      }
    }

    try {
      const result = await options.reportService.submitReport(report, project);
      log({
        event: 'report_created',
        reportId: result.id,
        category: report.category,
        severity: report.severity,
        screenshots: report.screenshots.length,
        durationMs: Date.now() - requestStarted,
        status: 201,
      });
      return c.json(result, 201);
    } catch (err) {
      log({
        event: 'report_error',
        reason: 'github_submit_failed',
        message: err instanceof Error ? err.message : 'unknown',
        status: 502,
      });
      return c.json({ error: 'Failed to create GitHub issue' }, 502);
    }
  });

  app.onError((err, c) => {
    const origin = c.req.header('origin');
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Vary', 'Origin');
    }
    log({
      event: 'unhandled_error',
      message: err instanceof Error ? err.message : 'unknown',
      status: 500,
    });
    return c.json({ error: 'Internal server error' }, 500);
  });

  return app;
}
