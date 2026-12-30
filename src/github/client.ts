export interface GitHubIssueResult {
  number: number;
  htmlUrl: string;
}

export interface GitHubClientOptions {
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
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

interface CachedLabels {
  names: Set<string>;
  expiresAtMs: number;
}

interface CachedAssignees {
  logins: Set<string>;
  expiresAtMs: number;
}

export interface AssigneeFilterResult {
  valid: string[];
  invalid: string[];
  checked: boolean;
}

interface CachedBranchRef {
  sha: string | null; // null means branch confirmed missing (not cached long)
  expiresAtMs: number;
}

export class GitHubClient {
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly labelsCache = new Map<string, CachedLabels>();
  private readonly assigneesCache = new Map<string, CachedAssignees>();
  private readonly branchRefCache = new Map<string, CachedBranchRef>();

  constructor(options: GitHubClientOptions = {}) {
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60 * 1000; // 10 min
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

  private repoKey(owner: string, repo: string): string {
    return `${owner}/${repo}`.toLowerCase();
  }

  private branchKey(owner: string, repo: string, branch: string): string {
    return `${owner}/${repo}#${branch}`.toLowerCase();
  }

  async getBranchHeadSha(params: {
    owner: string;
    repo: string;
    branch: string;
    token: string;
    bypassCache?: boolean;
  }): Promise<string | null> {
    const key = this.branchKey(params.owner, params.repo, params.branch);
    if (!params.bypassCache) {
      const cached = this.branchRefCache.get(key);
      if (cached && cached.expiresAtMs > Date.now()) {
        return cached.sha;
      }
    }

    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/git/ref/heads/${encodeURIComponent(params.branch)}`,
      { headers: this.headers(params.token) },
    );
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed checking branch "${params.branch}" (${res.status}): ${text}`);
    }
    const data = (await res.json()) as { object?: { sha?: string } };
    const sha = data.object?.sha ?? null;
    if (sha) {
      this.branchRefCache.set(key, { sha, expiresAtMs: Date.now() + this.cacheTtlMs });
    }
    return sha;
  }

  /**
   * Commits 1–N files in a single atomic commit on `branch`.
   * Creates an orphan branch automatically if `branch` does not exist yet.
   * Blobs are uploaded in parallel to minimize latency.
   */
  async commitFilesAtomic(params: {
    owner: string;
    repo: string;
    branch: string;
    files: Array<{ path: string; contentBase64: string }>;
    commitMessage: string;
    token: string;
  }): Promise<void> {
    const { owner, repo, branch, files, commitMessage, token } = params;
    if (files.length === 0) return;

    const base = `${this.apiBaseUrl}/repos/${owner}/${repo}/git`;
    const key = this.branchKey(owner, repo, branch);

    // Fetch current branch head (cached) and upload all blobs in parallel!
    const [headSha, blobShas] = await Promise.all([
      this.getBranchHeadSha({ owner, repo, branch, token }),
      Promise.all(
        files.map(async (file) => {
          const blobRes = await this.fetchImpl(`${base}/blobs`, {
            method: 'POST',
            headers: this.headers(token),
            body: JSON.stringify({ content: file.contentBase64, encoding: 'base64' }),
          });
          if (!blobRes.ok) {
            throw new Error(`Failed creating git blob (${blobRes.status}): ${await blobRes.text()}`);
          }
          const blob = (await blobRes.json()) as { sha: string };
          return { path: file.path, sha: blob.sha };
        }),
      ),
    ]);

    const treePayload: {
      base_tree?: string;
      tree: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }>;
    } = {
      tree: blobShas.map((b) => ({
        path: b.path,
        mode: '100644',
        type: 'blob',
        sha: b.sha,
      })),
    };
    if (headSha) {
      treePayload.base_tree = headSha;
    }

    const treeRes = await this.fetchImpl(`${base}/trees`, {
      method: 'POST',
      headers: this.headers(token),
      body: JSON.stringify(treePayload),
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
        parents: headSha ? [headSha] : [],
      }),
    });
    if (!commitRes.ok) {
      throw new Error(`Failed creating git commit (${commitRes.status}): ${await commitRes.text()}`);
    }
    const commit = (await commitRes.json()) as { sha: string };

    if (!headSha) {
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
      this.branchRefCache.set(key, { sha: commit.sha, expiresAtMs: Date.now() + this.cacheTtlMs });
      return;
    }

    // Fast-forward existing branch ref; retry once on 422 if another report moved head concurrently.
    const updateRes = await this.fetchImpl(`${base}/refs/heads/${encodeURIComponent(branch)}`, {
      method: 'PATCH',
      headers: this.headers(token),
      body: JSON.stringify({ sha: commit.sha, force: false }),
    });

    if (updateRes.ok) {
      this.branchRefCache.set(key, { sha: commit.sha, expiresAtMs: Date.now() + this.cacheTtlMs });
      return;
    }

    if (updateRes.status === 422) {
      this.branchRefCache.delete(key);
      const freshSha = await this.getBranchHeadSha({ owner, repo, branch, token, bypassCache: true });
      if (freshSha) {
        const retryTreeRes = await this.fetchImpl(`${base}/trees`, {
          method: 'POST',
          headers: this.headers(token),
          body: JSON.stringify({ ...treePayload, base_tree: freshSha }),
        });
        if (!retryTreeRes.ok) {
          throw new Error(`Failed retrying git tree (${retryTreeRes.status}): ${await retryTreeRes.text()}`);
        }
        const retryTree = (await retryTreeRes.json()) as { sha: string };
        const retryCommitRes = await this.fetchImpl(`${base}/commits`, {
          method: 'POST',
          headers: this.headers(token),
          body: JSON.stringify({
            message: commitMessage,
            tree: retryTree.sha,
            parents: [freshSha],
          }),
        });
        if (!retryCommitRes.ok) {
          throw new Error(`Failed retrying git commit (${retryCommitRes.status}): ${await retryCommitRes.text()}`);
        }
        const retryCommit = (await retryCommitRes.json()) as { sha: string };
        const retryRefRes = await this.fetchImpl(`${base}/refs/heads/${encodeURIComponent(branch)}`, {
          method: 'PATCH',
          headers: this.headers(token),
          body: JSON.stringify({ sha: retryCommit.sha, force: false }),
        });
        if (!retryRefRes.ok) {
          throw new Error(`Failed updating branch ref on retry (${retryRefRes.status}): ${await retryRefRes.text()}`);
        }
        this.branchRefCache.set(key, { sha: retryCommit.sha, expiresAtMs: Date.now() + this.cacheTtlMs });
        return;
      }
    }

    throw new Error(`Failed updating branch ref (${updateRes.status}): ${await updateRes.text()}`);
  }

  /**
   * Ensures labels exist using an in-memory TTL cache so repeated reports skip
   * `GET /labels` and `POST /labels` round-trips. Silently skips labels that
   * cannot be created (e.g. insufficient permissions).
   */
  async ensureLabels(params: {
    owner: string;
    repo: string;
    labels: string[];
    autoCreate: boolean;
    token: string;
  }): Promise<string[]> {
    const key = this.repoKey(params.owner, params.repo);
    let existingNames: Set<string>;
    const cached = this.labelsCache.get(key);

    if (cached && cached.expiresAtMs > Date.now()) {
      existingNames = cached.names;
    } else {
      const existingRes = await this.fetchImpl(
        `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/labels?per_page=100`,
        { headers: this.headers(params.token) },
      );

      if (!existingRes.ok) {
        return [];
      }

      const existingList = (await existingRes.json()) as Array<{ name: string }>;
      existingNames = new Set(existingList.map((l) => l.name.toLowerCase()));
      this.labelsCache.set(key, {
        names: existingNames,
        expiresAtMs: Date.now() + this.cacheTtlMs,
      });
    }

    const result: string[] = [];
    const missing: string[] = [];

    for (const label of params.labels) {
      if (existingNames.has(label.toLowerCase())) {
        result.push(label);
      } else if (params.autoCreate) {
        missing.push(label);
      }
    }

    if (missing.length > 0) {
      const created = await Promise.all(
        missing.map(async (label) => {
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
            existingNames.add(label.toLowerCase());
            return label;
          }
          return null;
        }),
      );
      for (const label of created) {
        if (label) result.push(label);
      }
    }

    return result;
  }

  /**
   * Lists assignable GitHub logins (lowercase) for a repo using an in-memory TTL cache.
   * Caps pagination at 5 pages (500 users) and returns null if the lookup fails so callers
   * never block submissions or emit false warnings during API outages.
   */
  async listAssignableLogins(params: {
    owner: string;
    repo: string;
    token: string;
    bypassCache?: boolean;
  }): Promise<Set<string> | null> {
    const key = this.repoKey(params.owner, params.repo);
    if (!params.bypassCache) {
      const cached = this.assigneesCache.get(key);
      if (cached && cached.expiresAtMs > Date.now()) {
        return cached.logins;
      }
    }

    const logins = new Set<string>();
    const maxPages = 5;

    for (let page = 1; page <= maxPages; page++) {
      const res = await this.fetchImpl(
        `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/assignees?per_page=100&page=${page}`,
        { headers: this.headers(params.token) },
      );

      if (!res.ok) {
        return null;
      }

      const list = (await res.json()) as Array<{ login?: string }>;
      for (const user of list) {
        if (user.login) logins.add(user.login.toLowerCase());
      }

      const linkHeader = res.headers.get('link') ?? '';
      if (list.length < 100 || !linkHeader.includes('rel="next"')) {
        break;
      }
    }

    this.assigneesCache.set(key, {
      logins,
      expiresAtMs: Date.now() + this.cacheTtlMs,
    });
    return logins;
  }

  /**
   * Splits candidate GitHub usernames into assignable vs. non-assignable logins.
   * When GitHub cannot be queried (`checked: false`), keeps all candidates as `valid`
   * so callers fall back gracefully without false warnings.
   */
  async filterValidAssignees(params: {
    owner: string;
    repo: string;
    candidates: string[];
    token: string;
    bypassCache?: boolean;
  }): Promise<AssigneeFilterResult> {
    if (params.candidates.length === 0) {
      return { valid: [], invalid: [], checked: true };
    }

    const assignable = await this.listAssignableLogins({
      owner: params.owner,
      repo: params.repo,
      token: params.token,
      bypassCache: params.bypassCache,
    });

    if (!assignable) {
      return { valid: [...params.candidates], invalid: [], checked: false };
    }

    const valid: string[] = [];
    const invalid: string[] = [];
    for (const candidate of params.candidates) {
      if (assignable.has(candidate.toLowerCase())) {
        valid.push(candidate);
      } else {
        invalid.push(candidate);
      }
    }

    return { valid, invalid, checked: true };
  }

  async createIssue(params: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    labels: string[];
    assignees?: string[];
    token: string;
  }): Promise<GitHubIssueResult> {
    const endpoint = `${this.apiBaseUrl}/repos/${params.owner}/${params.repo}/issues`;
    const basePayload = {
      title: params.title,
      body: params.body,
      labels: params.labels,
    };
    const assignees = params.assignees?.filter(Boolean) ?? [];

    let res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: this.headers(params.token),
      body: JSON.stringify(assignees.length > 0 ? { ...basePayload, assignees } : basePayload),
    });

    // Never fail a bug report if GitHub rejects an assignee (e.g. non-collaborator/typo).
    if (!res.ok && res.status === 422 && assignees.length > 0) {
      const errText = await res.text().catch(() => '');
      console.warn(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: 'bugdrop-server',
          event: 'issue_assign_fallback',
          owner: params.owner,
          repo: params.repo,
          assignees,
          status: res.status,
          message: errText.slice(0, 300),
        }),
      );
      res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: this.headers(params.token),
        body: JSON.stringify(basePayload),
      });
    }

    if (!res.ok) {
      throw new Error(`Failed creating GitHub issue (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as { number: number; html_url: string };
    return { number: data.number, htmlUrl: data.html_url };
  }
}
