import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';

if (!process.env.VERCEL) {
  dotenv.config();
}

export interface ServerEnv {
  port: number;
  host: string;
  configPath: string;
  configJson: string | null;
  databaseUrl: string | null;
  adminApiKey: string | null;
  githubAppId: string | null;
  githubAppPrivateKey: string | null;
  githubAppInstallationId: number | null;
  rateLimitWindowMs: number;
  rateLimitPerIp: number;
  rateLimitPerProject: number;
  turnstileSecretKey: string | null;
  dashboardUrl: string;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadServerEnvSync(): ServerEnv {
  const inlineKey = process.env.GITHUB_APP_PRIVATE_KEY?.trim();
  const keyPath = process.env.GITHUB_APP_PRIVATE_KEY_PATH?.trim();

  let githubAppPrivateKey: string | null = null;
  if (inlineKey) {
    githubAppPrivateKey = inlineKey.replace(/\\n/g, '\n');
  } else if (keyPath) {
    const absPath = resolve(keyPath);
    if (existsSync(absPath)) {
      githubAppPrivateKey = readFileSync(absPath, 'utf8');
    }
  }

  const installRaw = process.env.GITHUB_APP_INSTALLATION_ID?.trim();
  const githubAppInstallationId = installRaw ? Number.parseInt(installRaw, 10) : null;

  return {
    port: parsePositiveInt(process.env.PORT, 8787),
    host: process.env.HOST?.trim() || '0.0.0.0',
    configPath: resolve(process.env.BUGDROP_CONFIG_PATH?.trim() || './bugdrop.config.json'),
    configJson: process.env.BUGDROP_CONFIG_JSON?.trim() || null,
    databaseUrl:
      process.env.DATABASE_URL?.trim() ||
      process.env.POSTGRES_URL?.trim() ||
      process.env.POSTGRES_PRISMA_URL?.trim() ||
      process.env.POSTGRES_URL_NON_POOLING?.trim() ||
      null,
    adminApiKey: process.env.ADMIN_API_KEY?.trim() || null,
    githubAppId: process.env.GITHUB_APP_ID?.trim() || null,
    githubAppPrivateKey,
    githubAppInstallationId:
      githubAppInstallationId && Number.isFinite(githubAppInstallationId)
        ? githubAppInstallationId
        : null,
    rateLimitWindowMs: parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
    rateLimitPerIp: parsePositiveInt(process.env.RATE_LIMIT_PER_IP, 10),
    rateLimitPerProject: parsePositiveInt(process.env.RATE_LIMIT_PER_PROJECT, 60),
    turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY?.trim() || null,
    dashboardUrl: (
      process.env.DASHBOARD_URL?.trim() || 'https://bugdrop-dashboard.vercel.app'
    ).replace(/\/+$/, ''),
  };
}

export async function loadServerEnv(): Promise<ServerEnv> {
  return loadServerEnvSync();
}
