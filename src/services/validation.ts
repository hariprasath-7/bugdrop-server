import { z } from 'zod';
import type { ScreenshotInput, ValidatedReport } from '../types/index.js';

export const MAX_SCREENSHOTS = 6;
export const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024; // 3 MB per image
export const MAX_TOTAL_REQUEST_BYTES = 14 * 1024 * 1024; // 14 MB total payload
const MAX_TOTAL_REQUEST_MB = MAX_TOTAL_REQUEST_BYTES / (1024 * 1024);
const MAX_METADATA_VALUE_LENGTH = 500;
const MAX_SCREENSHOT_CONTEXT_LENGTH = 4000;

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const consoleErrorSchema = z.object({
  level: z.enum(['error', 'unhandledrejection']),
  message: z.string().max(2000),
  stack: z.string().max(4000).optional(),
  timestamp: z.string().max(64),
});

const networkErrorSchema = z.object({
  method: z.string().max(16),
  url: z.string().max(1024),
  status: z.number().int().min(0).max(999),
  statusText: z.string().max(120).optional(),
  durationMs: z.number().int().min(0).max(600_000).optional(),
  source: z.enum(['fetch', 'xhr']).optional(),
  timestamp: z.string().max(64),
});

const breadcrumbSchema = z.object({
  type: z.enum(['navigation', 'click']),
  message: z.string().max(300),
  timestamp: z.string().max(64),
});

const environmentSchema = z.object({
  url: z.string().url().max(2048),
  pathname: z.string().max(1024).optional(),
  referrer: z.string().max(2048).optional(),
  userAgent: z.string().max(1024),
  language: z.string().max(64).optional(),
  platform: z.string().max(128).optional(),
  viewport: z.object({
    width: z.number().int().min(0).max(20000),
    height: z.number().int().min(0).max(20000),
  }),
  screen: z
    .object({
      width: z.number().int().min(0).max(20000),
      height: z.number().int().min(0).max(20000),
      pixelRatio: z.number().positive().max(10).optional(),
    })
    .optional(),
  timezone: z.string().max(128).optional(),
  timestamp: z.string().max(64),
});

const reporterSchema = z
  .object({
    name: z.string().trim().max(120).optional(),
    email: z.string().trim().email().max(254).optional().or(z.literal('')),
  })
  .optional()
  .transform((val) => {
    if (!val) return undefined;
    const name = val.name || undefined;
    const email = val.email || undefined;
    return name || email ? { name, email } : undefined;
  });

const metadataSchema = z
  .record(z.string().max(64), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .superRefine((obj, ctx) => {
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value !== 'string') continue;
      const limit =
        key === 'screenshotContext' ? MAX_SCREENSHOT_CONTEXT_LENGTH : MAX_METADATA_VALUE_LENGTH;
      if (value.length > limit) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_big,
          type: 'string',
          maximum: limit,
          inclusive: true,
          path: [key],
          message: `String must contain at most ${limit} character(s)`,
        });
      }
    }
  })
  .optional();

const baseReportSchema = z.object({
  projectKey: z.string().trim().min(1).max(100),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(5).max(10_000),
  category: z.enum(['bug', 'ui', 'performance', 'feature', 'other']).default('bug'),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  reporter: reporterSchema,
  environment: environmentSchema,
  consoleErrors: z.array(consoleErrorSchema).max(50).default([]),
  networkErrors: z.array(networkErrorSchema).max(30).default([]),
  breadcrumbs: z.array(breadcrumbSchema).max(40).default([]),
  honeypot: z.string().max(200).optional(),
  turnstileToken: z.string().max(4096).optional(),
  metadata: metadataSchema,
});

const jsonScreenshotSchema = z.object({
  filename: z.string().min(1).max(120),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  dataUrl: z.string().min(1),
});

const jsonReportSchema = baseReportSchema.extend({
  screenshots: z.array(jsonScreenshotSchema).max(MAX_SCREENSHOTS).default([]),
});

export class ValidationError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 413 = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ValidationError';
  }
}

function sanitizeFilename(name: string, index: number, mimeType: string): string {
  const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';
  const base = name
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${base || `screenshot-${index + 1}`}.${ext}`;
}

function decodeDataUrl(dataUrl: string, expectedMime: string): Uint8Array {
  const prefix = `data:${expectedMime};base64,`;
  if (!dataUrl.startsWith(prefix)) {
    throw new ValidationError(`Invalid data URL for mimeType ${expectedMime}`);
  }
  const base64 = dataUrl.slice(prefix.length);
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.byteLength === 0) {
    throw new ValidationError('Screenshot image data is empty');
  }
  if (buffer.byteLength > MAX_SCREENSHOT_BYTES) {
    throw new ValidationError(
      `Screenshot exceeds maximum size of ${MAX_SCREENSHOT_BYTES / (1024 * 1024)} MB`,
      413,
    );
  }
  return new Uint8Array(buffer);
}

export async function parseReportRequest(request: Request): Promise<ValidatedReport> {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const size = Number.parseInt(contentLength, 10);
    if (Number.isFinite(size) && size > MAX_TOTAL_REQUEST_BYTES) {
      throw new ValidationError(
        `Request payload exceeds maximum allowed size (${MAX_TOTAL_REQUEST_MB} MB)`,
        413,
      );
    }
  }

  const contentType = request.headers.get('content-type') || '';

  if (contentType.includes('multipart/form-data')) {
    const formData = await request.formData();
    const payloadRaw = formData.get('payload');
    if (typeof payloadRaw !== 'string') {
      throw new ValidationError('Multipart request must include a JSON "payload" field');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(payloadRaw);
    } catch {
      throw new ValidationError('Invalid JSON in "payload" field');
    }

    const baseResult = baseReportSchema.safeParse(parsedJson);
    if (!baseResult.success) {
      throw new ValidationError('Invalid report payload', 400, baseResult.error.flatten());
    }

    const files = formData.getAll('screenshots');
    if (files.length > MAX_SCREENSHOTS) {
      throw new ValidationError(`Maximum of ${MAX_SCREENSHOTS} screenshots allowed`);
    }

    const screenshots: ScreenshotInput[] = [];
    let totalBytes = Buffer.byteLength(payloadRaw, 'utf8');

    for (let i = 0; i < files.length; i += 1) {
      const entry = files[i];
      if (!(entry instanceof File)) {
        throw new ValidationError('Invalid screenshot attachment');
      }
      if (!ALLOWED_MIME_TYPES.has(entry.type)) {
        throw new ValidationError(`Unsupported screenshot MIME type: ${entry.type || 'unknown'}`);
      }
      if (entry.size > MAX_SCREENSHOT_BYTES) {
        throw new ValidationError(
          `Screenshot "${entry.name}" exceeds maximum size of ${MAX_SCREENSHOT_BYTES / (1024 * 1024)} MB`,
          413,
        );
      }
      totalBytes += entry.size;
      if (totalBytes > MAX_TOTAL_REQUEST_BYTES) {
        throw new ValidationError(
          `Total upload size exceeds maximum allowed size (${MAX_TOTAL_REQUEST_MB} MB)`,
          413,
        );
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
      const mimeType = entry.type as ScreenshotInput['mimeType'];
      screenshots.push({
        filename: sanitizeFilename(entry.name, i, mimeType),
        mimeType,
        data: bytes,
      });
    }

    return {
      ...baseResult.data,
      screenshots,
    };
  }

  let bodyJson: unknown;
  try {
    bodyJson = await request.json();
  } catch {
    throw new ValidationError('Request body must be valid JSON or multipart/form-data');
  }

  const result = jsonReportSchema.safeParse(bodyJson);
  if (!result.success) {
    throw new ValidationError('Invalid report payload', 400, result.error.flatten());
  }

  let totalBytes = 0;
  const screenshots: ScreenshotInput[] = result.data.screenshots.map((shot, i) => {
    const data = decodeDataUrl(shot.dataUrl, shot.mimeType);
    totalBytes += data.byteLength;
    if (totalBytes > MAX_TOTAL_REQUEST_BYTES) {
      throw new ValidationError(
        `Total screenshot payload exceeds maximum allowed size (${MAX_TOTAL_REQUEST_MB} MB)`,
        413,
      );
    }
    return {
      filename: sanitizeFilename(shot.filename, i, shot.mimeType),
      mimeType: shot.mimeType,
      data,
    };
  });

  return {
    projectKey: result.data.projectKey,
    title: result.data.title,
    description: result.data.description,
    category: result.data.category,
    severity: result.data.severity,
    reporter: result.data.reporter,
    environment: result.data.environment,
    consoleErrors: result.data.consoleErrors,
    networkErrors: result.data.networkErrors,
    breadcrumbs: result.data.breadcrumbs,
    honeypot: result.data.honeypot,
    turnstileToken: result.data.turnstileToken,
    metadata: result.data.metadata,
    screenshots,
  };
}
