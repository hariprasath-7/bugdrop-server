import { serve } from '@hono/node-server';
import app, { configError, configSource, serverEnv, SERVER_VERSION } from './index.js';

const port = serverEnv.port;
const hostname = serverEnv.host;

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname,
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
