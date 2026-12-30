import { loadServerEnvSync } from './config/env.js';
import { JsonFileConfigStore, parseConfigJson } from './config/store.js';
import { PostgresConfigStore } from './config/postgresStore.js';
import { CompositeConfigStore } from './config/compositeStore.js';
import { createPgPool } from './db/pool.js';
import { GitHubAppTokenProvider } from './github/auth.js';
import { GitHubClient } from './github/client.js';
import { GitHubBranchStorageAdapter } from './storage/githubBranch.js';
import { S3StorageAdapter } from './storage/s3.js';
import { ReportService } from './services/reportService.js';
import { createApp, SERVER_VERSION } from './api/app.js';
import { createAdminRoutes } from './api/adminRoutes.js';
import type { ConfigStore } from './types/index.js';

export { SERVER_VERSION };

export const serverEnv = loadServerEnvSync();
export const credentialsConfigured = Boolean(serverEnv.githubAppId && serverEnv.githubAppPrivateKey);
export const dbConfigured = Boolean(serverEnv.databaseUrl);
export const adminApiEnabled = Boolean(serverEnv.adminApiKey && serverEnv.databaseUrl);

if (!credentialsConfigured) {
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      service: 'bugdrop-server',
      event: 'config_warning',
      message:
        'GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY is not configured. Issue creation will fail until set.',
    }),
  );
}

let fallbackConfigStore: ConfigStore;
export let configError: string | null = null;
const fallbackSource = serverEnv.configJson
  ? 'env:BUGDROP_CONFIG_JSON'
  : 'file:BUGDROP_CONFIG_PATH';

if (serverEnv.configJson) {
  try {
    fallbackConfigStore = parseConfigJson(serverEnv.configJson);
  } catch (err) {
    configError = err instanceof Error ? err.message : 'Invalid BUGDROP_CONFIG_JSON';
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'bugdrop-server',
        event: 'config_error',
        configSource: fallbackSource,
        message: configError,
      }),
    );
    fallbackConfigStore = {
      async getProject() {
        throw new Error(`Invalid BUGDROP_CONFIG_JSON: ${configError}`);
      },
      async listProjectKeys() {
        return [];
      },
    };
  }
} else {
  fallbackConfigStore = new JsonFileConfigStore(serverEnv.configPath);
}

let pgStore: PostgresConfigStore | null = null;
if (serverEnv.databaseUrl) {
  const pool = createPgPool(serverEnv.databaseUrl);
  pgStore = new PostgresConfigStore(pool);
}

export const configSource = pgStore ? `postgres+${fallbackSource}` : fallbackSource;
const configStore: ConfigStore = pgStore
  ? new CompositeConfigStore(pgStore, fallbackConfigStore)
  : fallbackConfigStore;

const github = new GitHubClient();
const tokenProvider = new GitHubAppTokenProvider({
  appId: serverEnv.githubAppId ?? '',
  privateKey: serverEnv.githubAppPrivateKey ?? '',
  defaultInstallationId: serverEnv.githubAppInstallationId,
});

const reportService = new ReportService({
  tokenProvider,
  github,
  storageAdapters: {
    'github-branch': new GitHubBranchStorageAdapter(github),
    s3: new S3StorageAdapter(),
  },
  onReportCreated: pgStore ? (event) => pgStore!.recordReport(event) : undefined,
});

const adminRouter = createAdminRoutes({
  repository: pgStore,
  adminApiKey: serverEnv.adminApiKey,
  github,
  tokenProvider,
});

const app = createApp({
  configStore,
  reportService,
  adminRouter,
  defaultRateLimit: {
    windowMs: serverEnv.rateLimitWindowMs,
    perIp: serverEnv.rateLimitPerIp,
    perProject: serverEnv.rateLimitPerProject,
  },
  defaultTurnstileSecretKey: serverEnv.turnstileSecretKey,
  dashboardUrl: serverEnv.dashboardUrl,
  getHealthDetails: () => ({
    credentialsConfigured,
    dbConfigured,
    adminApiEnabled,
    configSource,
    configValid: configError === null,
  }),
});

export default app;
