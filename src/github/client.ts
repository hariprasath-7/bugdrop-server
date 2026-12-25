export interface GitHubIssueResult {
  number: number;
  htmlUrl: string;
}

export interface GitHubClientOptions {
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_LABEL_COLORS: Record<string, string> = {
  bugdrop: '6366f1',
  'type: bug': 'd73a4a',
  'type: ui': 'a2eeef',
  'type: performance': 'fbca04',
  'type: feature': '0e8a16',
  'type: other': 'cfd3d7',
  'severity: low': 'c2e0c6',
  'severity: medium': 'fef2c0',
  'severity: high': 'f9a825',
  'severity: critical': 'b60205',
};

export class GitHubClient {
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GitHubClientOptions = {}) {
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(token: string): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bugdrop-server/0.1.0',
      'Content-Type': 'application/json',
    };
  }

  async branchExists(params: {
    owner: string;
    repo: string;
    branch: string;
    token: string;
  }): Promise<boolean> {
    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/git/ref/heads/${encodeURIComponent(params.branch)}`,
      { headers: this.headers(params.token) },
    );
    if (res.status === 404) return false;
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed checking branch "${params.branch}" (${res.status}): ${text}`);
    }
    return true;
  }

  /**
   * Creates an orphan branch containing a single initial file so screenshot assets
   * stay completely separated from code history.
   */
  async createOrphanBranchWithFile(params: {
    owner: string;
    repo: string;
    branch: string;
    path: string;
    contentBase64: string;
    commitMessage: string;
    token: string;
  }): Promise<void> {
    const { owner, repo, branch, path, contentBase64, commitMessage, token } = params;
    const base = `${this.apiBaseUrl}/repos/${owner}/${repo}/git`;

    const blobRes = await this.fetchImpl(`${base}/blobs`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify({ content: contentBase64, encoding: 'base64' }),
    });
    if (!blobRes.ok) {
      throw new Error(`Failed creating git blob (${blobRes.status}): ${await blobRes.text()}`);
    }
    const blob = (await blobRes.json()) as { sha: string };

    const treeRes = await this.fetchImpl(`${base}/trees`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify({
        tree: [{ path, mode: '100644', type: 'blob', sha: blob.sha }],
      }),
    });
    if (!treeRes.ok) {
      throw new Error(`Failed creating git tree (${treeRes.status}): ${await treeRes.text()}`);
    }
    const tree = (await treeRes.json()) as { sha: string };

    const commitRes = await this.fetchImpl(`${base}/commits`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify({
        message: commitMessage,
        tree: tree.sha,
        parents: [],
      }),
    });
    if (!commitRes.ok) {
      throw new Error(`Failed creating git commit (${commitRes.status}): ${await commitRes.text()}`);
    }
    const commit = (await commitRes.json()) as { sha: string };

    const refRes = await this.fetchImpl(`${base}/refs`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      }),
    });
    if (!refRes.ok && refRes.status !== 422) {
      throw new Error(`Failed creating branch ref (${refRes.status}): ${await refRes.text()}`);
    }
  }

  async putFileToBranch(params: {
    owner: string;
    repo: string;
    branch: string;
    path: string;
    contentBase64: string;
    commitMessage: string;
    token: string;
  }): Promise<void> {
    const encodedPath = params.path.split('/').map(encodeURIComponent).join('/');
    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/contents/${encodedPath}`,
      {
        method: 'PUT',
        headers: this.headers(params.token),
        body: JSON.stringify({
          message: params.commitMessage,
          content: params.contentBase64,
          branch: params.branch,
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`Failed uploading file "${params.path}" (${res.status}): ${await res.text()}`);
    }
  }

  /**
   * Attempts to ensure labels exist. Silently skips any label that cannot be created
   * (e.g. insufficient permission) and returns only labels safe to attach.
   */
  async ensureLabels(params: {
    owner: string;
    repo: string;
    labels: string[];
    autoCreate: boolean;
    token: string;
  }): Promise<string[]> {
    const existingRes = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/labels?per_page=100`,
      { headers: this.headers(params.token) },
    );

    if (!existingRes.ok) {
      return [];
    }

    const existingList = (await existingRes.json()) as Array<{ name: string }>;
    const existingNames = new Set(existingList.map((l) => l.name.toLowerCase()));
    const result: string[] = [];

    for (const label of params.labels) {
      if (existingNames.has(label.toLowerCase())) {
        result.push(label);
        continue;
      }

      if (!params.autoCreate) {
        continue;
      }

      const color = DEFAULT_LABEL_COLORS[label.toLowerCase()] ?? '6b7280';
      const createRes = await this.fetchImpl(
        `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/labels`,
        {
          method: 'POST',
          headers: this.headers(params.token),
          body: JSON.stringify({ name: label, color }),
        },
      );

      if (createRes.ok || createRes.status === 422) {
        result.push(label);
      }
      // 403/404 are intentionally skipped so missing label permissions don't block issue creation.
    }

    return result;
  }

  async createIssue(params: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    labels: string[];
    token: string;
  }): Promise<GitHubIssueResult> {
    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/issues`,
      {
        method: 'POST',
        headers: this.headers(params.token),
        body: JSON.stringify({
          title: params.title,
          body: params.body,
          labels: params.labels,
        }),
      },
    );

    if (!res.ok) {
      throw new Error(`Failed creating GitHub issue (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as { number: number; html_url: string };
    return { number: data.number, htmlUrl: data.html_url };
  }
}
