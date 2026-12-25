import type { ProjectConfig, ScreenshotInput, StorageAdapter, UploadedAsset } from '../types/index.js';

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
}

/**
 * Placeholder adapter documenting the pluggable S3 / Cloudflare R2 storage contract.
 * Implement with `@aws-sdk/client-s3` or SigV4 `fetch` and register it in `createApp()`.
 */
export class S3StorageAdapter implements StorageAdapter {
  readonly name = 's3';

  constructor(private readonly _config?: S3StorageConfig) {}

  async uploadScreenshots(_params: {
    reportId: string;
    project: ProjectConfig;
    screenshots: ScreenshotInput[];
    token: string;
  }): Promise<UploadedAsset[]> {
    throw new Error(
      'S3StorageAdapter is not configured in this build. Use storage: "github-branch" or provide a custom StorageAdapter implementation.',
    );
  }
}
