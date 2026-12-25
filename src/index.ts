import { loadServerEnvSync } from './config/env.js';
import { JsonFileConfigStore, parseConfigJson } from './config/store.js';
import { GitHubAppTokenProvider } from './github/auth.js';
import { GitHubClient } from './github/client.js';
import { GitHubBranchStorageAdapter } from './storage/githubBranch.js';
import { S3StorageAdapter } from './storage/s3.js';
import { ReportService } from './services/reportService.js';
import { createApp, SERVER_VERSION } from './api/app.js';
import type { ConfigStore } from './types/index.js';

const env = loadServerEnvSync();
const credentialsConfigured = Boolean(env.githubAppId && env.githubAppPrivateKey);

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
let configError: string | null = null;
const configSource = env.configJson ? 'env:BUGDROP_CONFIG_JSON' : 'file:BUGDROP_CONFIG_PATH';

if (env.configJson) {
  try {
    configStore = parseConfigJson(env.configJson);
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
  configStore = new JsonFileConfigStore(env.configPath);
}

const github = new GitHubClient();
const tokenProvider = new GitHubAppTokenProvider({
  appId: env.githubAppId ?? '',
  privateKey: env.githubAppPrivateKey ?? '',
  defaultInstallationId: env.githubAppInstallationId,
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
    windowMs: env.rateLimitWindowMs,
    perIp: env.rateLimitPerIp,
    perProject: env.rateLimitPerProject,
  },
  defaultTurnstileSecretKey: env.turnstileSecretKey,
  getHealthDetails: () => ({
    credentialsConfigured,
    configSource,
    configValid: configError === null,
  }),
});

// Export the Hono app directly so Vercel's zero-config Hono runtime can serve it.
export default app;

// Only start the standalone HTTP server when not running on Vercel.
if (!process.env.VERCEL) {
  void import('@hono/node-server').then(({ serve }) => {
    const server = serve(
      {
        fetch: app.fetch,
        port: env.port,
        hostname: env.host,
      },
      (info) => {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            service: 'bugdrop-server',
            event: 'server_started',
            version: SERVER_VERSION,
            address: info.address,
            port: info.port,
            configSource,
            configValid: configError === null,
          }),
        );
      },
    );

    const shutdown = (signal: string) => {
      console.log(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: 'bugdrop-server',
          event: 'server_stopping',
          signal,
        }),
      );
      server.close((err) => {
        if (err) {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              service: 'bugdrop-server',
              event: 'shutdown_error',
              message: err.message,
            }),
          );
          process.exit(1);
        }
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10_000).unref();
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  });
}
