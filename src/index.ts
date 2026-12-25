import { loadServerEnvSync } from './config/env.js';
import { JsonFileConfigStore, parseConfigJson } from './config/store.js';
import { GitHubAppTokenProvider } from './github/auth.js';
import { GitHubClient } from './github/client.js';
import { GitHubBranchStorageAdapter } from './storage/githubBranch.js';
import { S3StorageAdapter } from './storage/s3.js';
import { ReportService } from './services/reportService.js';
import { createApp, SERVER_VERSION } from './api/app.js';
import type { ConfigStore } from './types/index.js';

export { SERVER_VERSION };

export const serverEnv = loadServerEnvSync();
export const credentialsConfigured = Boolean(serverEnv.githubAppId && serverEnv.githubAppPrivateKey);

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

let configStore: ConfigStore;
export let configError: string | null = null;
export const configSource = serverEnv.configJson
  ? 'env:BUGDROP_CONFIG_JSON'
  : 'file:BUGDROP_CONFIG_PATH';

if (serverEnv.configJson) {
  try {
    configStore = parseConfigJson(serverEnv.configJson);
  } catch (err) {
    configError = err instanceof Error ? err.message : 'Invalid BUGDROP_CONFIG_JSON';
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        service: 'bugdrop-server',
        event: 'config_error',
        configSource,
        message: configError,
      }),
    );
    configStore = {
      async getProject() {
        throw new Error(`Invalid BUGDROP_CONFIG_JSON: ${configError}`);
      },
      async listProjectKeys() {
        return [];
      },
    };
  }
} else {
  configStore = new JsonFileConfigStore(serverEnv.configPath);
}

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
});

const app = createApp({
  configStore,
  reportService,
  defaultRateLimit: {
    windowMs: serverEnv.rateLimitWindowMs,
    perIp: serverEnv.rateLimitPerIp,
    perProject: serverEnv.rateLimitPerProject,
  },
  defaultTurnstileSecretKey: serverEnv.turnstileSecretKey,
  getHealthDetails: () => ({
    credentialsConfigured,
    configSource,
    configValid: configError === null,
  }),
});

export default app;
