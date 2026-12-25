import { createSign } from 'node:crypto';

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

export function createGitHubAppJwt(params: {
  appId: string;
  privateKey: string;
  nowSeconds?: number;
}): string {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: now - 60, // allow 60s clock drift
      exp: now + 9 * 60, // max 10 min allowed by GitHub
      iss: params.appId,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(params.privateKey));

  return `${signingInput}.${signature}`;
}

export interface GitHubTokenProvider {
  getInstallationToken(params: {
    owner: string;
    repo: string;
    installationId?: number;
  }): Promise<string>;
}

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

export class GitHubAppTokenProvider implements GitHubTokenProvider {
  private readonly tokenCache = new Map<number, CachedToken>();
  private readonly repoInstallCache = new Map<string, number>();
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: {
      appId: string;
      privateKey: string;
      defaultInstallationId?: number | null;
      apiBaseUrl?: string;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private appHeaders(jwt: string): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${jwt}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bugdrop-server/0.1.0',
    };
  }

  private async resolveInstallationId(owner: string, repo: string, jwt: string): Promise<number> {
    if (this.options.defaultInstallationId) {
      return this.options.defaultInstallationId;
    }

    const cacheKey = `${owner}/${repo}`.toLowerCase();
    const cached = this.repoInstallCache.get(cacheKey);
    if (cached) return cached;

    const res = await this.fetchImpl(`${this.apiBaseUrl}/repos/${owner}/${repo}/installation`, {
      headers: this.appHeaders(jwt),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to resolve GitHub App installation for ${owner}/${repo} (${res.status}): ${text}`,
      );
    }

    const data = (await res.json()) as { id?: number };
    if (!data.id) {
      throw new Error(`GitHub API did not return installation id for ${owner}/${repo}`);
    }

    this.repoInstallCache.set(cacheKey, data.id);
    return data.id;
  }

  async getInstallationToken(params: {
    owner: string;
    repo: string;
    installationId?: number;
  }): Promise<string> {
    const jwt = createGitHubAppJwt({
      appId: this.options.appId,
      privateKey: this.options.privateKey,
    });

    const installationId =
      params.installationId ?? (await this.resolveInstallationId(params.owner, params.repo, jwt));

    const cached = this.tokenCache.get(installationId);
    const safetyBufferMs = 2 * 60 * 1000;
    if (cached && cached.expiresAtMs - safetyBufferMs > Date.now()) {
      return cached.token;
    }

    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: this.appHeaders(jwt),
      },
    );

    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Failed to create installation access token for installation ${installationId} (${res.status}): ${text}`,
      );
    }

    const data = (await res.json()) as { token?: string; expires_at?: string };
    if (!data.token || !data.expires_at) {
      throw new Error('GitHub API returned an incomplete installation token response');
    }

    const expiresAtMs = Date.parse(data.expires_at);
    this.tokenCache.set(installationId, { token: data.token, expiresAtMs });
    return data.token;
  }
}
