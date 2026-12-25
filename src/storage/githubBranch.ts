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
    let exists = await this.github.branchExists({
      owner: project.owner,
      repo: project.repo,
      branch,
      token,
    });

    const dateFolder = new Date().toISOString().slice(0, 10);
    const uploaded: UploadedAsset[] = [];

    // Upload sequentially (max 3) to avoid Git ref update conflicts on the assets branch.
    for (let i = 0; i < screenshots.length; i += 1) {
      const shot = screenshots[i]!;
      const filePath = `reports/${dateFolder}/${reportId}/${i + 1}-${shot.filename}`;
      const contentBase64 = Buffer.from(shot.data).toString('base64');
      const commitMessage = `chore(bugdrop): attach screenshot ${i + 1} for ${reportId}`;

      if (!exists) {
        await this.github.createOrphanBranchWithFile({
          owner: project.owner,
          repo: project.repo,
          branch,
          path: filePath,
          contentBase64,
          commitMessage,
          token,
        });
        exists = true;
      } else {
        await this.github.putFileToBranch({
          owner: project.owner,
          repo: project.repo,
          branch,
          path: filePath,
          contentBase64,
          commitMessage,
          token,
        });
      }

      const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
      const url = `https://github.com/${project.owner}/${project.repo}/blob/${encodeURIComponent(branch)}/${encodedPath}?raw=true`;

      uploaded.push({
        filename: shot.filename,
        path: filePath,
        url,
      });
    }

    return uploaded;
  }
}
