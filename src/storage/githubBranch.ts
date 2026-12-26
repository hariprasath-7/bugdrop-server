import type { ProjectConfig, ScreenshotInput, StorageAdapter, UploadedAsset } from '../types/index.js';
import type { GitHubClient } from '../github/client.js';

export class GitHubBranchStorageAdapter implements StorageAdapter {
  readonly name = 'github-branch';

  constructor(private readonly github: GitHubClient) {}

  async uploadScreenshots(params: {
    reportId: string;
    project: ProjectConfig;
    screenshots: ScreenshotInput[];
    token: string;
  }): Promise<UploadedAsset[]> {
    const { reportId, project, screenshots, token } = params;
    if (screenshots.length === 0) return [];

    const branch = project.assetsBranch || 'bugdrop-assets';
    const dateFolder = new Date().toISOString().slice(0, 10);

    const files = screenshots.map((shot, i) => ({
      filename: shot.filename,
      path: `reports/${dateFolder}/${reportId}/${i + 1}-${shot.filename}`,
      contentBase64: Buffer.from(shot.data).toString('base64'),
    }));

    // Single atomic commit with parallel blob uploads (and auto-orphan branch creation).
    await this.github.commitFilesAtomic({
      owner: project.owner,
      repo: project.repo,
      branch,
      files: files.map((f) => ({ path: f.path, contentBase64: f.contentBase64 })),
      commitMessage: `chore(bugdrop): attach ${files.length} screenshot${files.length === 1 ? '' : 's'} for ${reportId}`,
      token,
    });

    return files.map((f) => {
      const encodedPath = f.path.split('/').map(encodeURIComponent).join('/');
      return {
        filename: f.filename,
        path: f.path,
        url: `https://github.com/${project.owner}/${project.repo}/blob/${encodeURIComponent(branch)}/${encodedPath}?raw=true`,
      };
    });
  }
}
