import type { ConfigStore, ProjectConfig } from '../types/index.js';

/**
 * Checks the primary store (Postgres) first and falls back to the secondary store
 * (BUGDROP_CONFIG_JSON / bugdrop.config.json) so existing projects keep working seamlessly,
 * even if the database is temporarily unreachable.
 */
export class CompositeConfigStore implements ConfigStore {
  constructor(
    private readonly primary: ConfigStore,
    private readonly fallback: ConfigStore,
  ) {}

  async getProject(projectKey: string): Promise<ProjectConfig | null> {
    try {
      const fromPrimary = await this.primary.getProject(projectKey);
      if (fromPrimary) return fromPrimary;
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: 'bugdrop-server',
          event: 'primary_config_store_error',
          message: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
    return this.fallback.getProject(projectKey);
  }

  async listProjectKeys(): Promise<string[]> {
    const [primaryKeys, fallbackKeys] = await Promise.all([
      this.primary.listProjectKeys().catch(() => []),
      this.fallback.listProjectKeys().catch(() => []),
    ]);
    return Array.from(new Set([...primaryKeys, ...fallbackKeys])).sort();
  }
}
