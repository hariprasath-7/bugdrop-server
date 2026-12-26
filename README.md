# bugdrop-server

Self-hosted backend for [BugDrop](https://github.com/hariprasath-7/bugdrop). It validates incoming bug reports, uploads screenshots to an orphan `bugdrop-assets` branch in the target private repository, and creates structured GitHub Issues using a GitHub App.

## GitHub App Setup

1. Create a GitHub App in your GitHub account or organization settings (`https://github.com/settings/apps`).
2. Under **Permissions & events → Repository permissions**, grant:
   - **Issues**: Read & write (create issues and apply/create labels)
   - **Contents**: Read & write (create orphan `bugdrop-assets` branch and commit screenshots)
3. Under **Credentials → Key pairs → New key**, generate and download a `.pem` private key. Never commit this file.
4. Under **Install App**, install the app on each private repository you want BugDrop to report into.

## Local Configuration

```bash
cp .env.example .env
cp bugdrop.config.example.json bugdrop.config.json
```

Fill in `GITHUB_APP_ID` (numeric App ID from **General**), `GITHUB_APP_PRIVATE_KEY_PATH` (or inline `GITHUB_APP_PRIVATE_KEY`), and map each `projectKey` in `bugdrop.config.json`:

```json
{
  "projects": {
    "my-web-app": {
      "owner": "your-org",
      "repo": "your-private-repo",
      "allowedOrigins": ["http://localhost:5173", "https://app.example.com"],
      "requireOrigin": false,
      "assetsBranch": "bugdrop-assets",
      "storage": "github-branch",
      "exposeIssueUrl": false,
      "exposeIssueNumber": false,
      "titlePrefix": "[BugDrop]",
      "labels": {
        "base": ["bugdrop"],
        "autoCreate": true
      }
    }
  }
}
```

## Deploy to Vercel (Recommended)

`src/index.ts` exports the Hono app as the default export, so Vercel's zero-config Hono runtime deploys it directly with zero extra adapter code.

1. Push `bugdrop-server` to GitHub (confirm `.env`, `bugdrop.config.json`, and `*.pem` are not committed).
2. In [Vercel](https://vercel.com/new), import your `bugdrop-server` repository (Vercel auto-detects **Hono**).
3. Under **Environment Variables**, add:
   - `GITHUB_APP_ID`: your numeric GitHub App ID.
   - `GITHUB_APP_PRIVATE_KEY`: full contents of your `.pem` file (actual newlines or `\n`-escaped single line both work).
   - `BUGDROP_CONFIG_JSON`: single-line JSON config for your production sites. Set `"requireOrigin": true` and list your exact HTTPS origins (never commit private repo names to a public repo).
   - `TURNSTILE_SECRET_KEY`: optional, if Turnstile is enabled for any project.
4. Click **Deploy**.
5. Verify `https://<your-project>.vercel.app/health` returns `{"status":"ok",...}`.

> **Vercel notes:**
> - Request payload limit on Vercel Functions is **4.5 MB** (1–2 compressed BugDrop screenshots fit comfortably).
> - In-memory rate limiting runs per warm function instance; enable Cloudflare Turnstile (`turnstile.enabled: true`) or swap in a shared store (e.g. Upstash Redis) for strict global rate limiting.

## Dynamic Project Registry (Supabase / Postgres)

To add/edit websites without editing `BUGDROP_CONFIG_JSON` or redeploying:

1. Run [`migrations/001_init.sql`](./migrations/001_init.sql) once in your Supabase SQL Editor (or any PostgreSQL 14+ database).
2. Set these env vars in Vercel (or `.env`):
   - `DATABASE_URL`: your Supabase Postgres pooler connection string.
   - `ADMIN_API_KEY`: a strong random secret Bearer token used by `bugdrop-dashboard` / admin scripts.
3. Keep `BUGDROP_CONFIG_JSON` during migration — `CompositeConfigStore` checks Postgres first and falls back to JSON config automatically.

Admin endpoints (require `Authorization: Bearer <ADMIN_API_KEY>`):
- `POST /v1/admin/users/sync`
- `GET /v1/admin/projects` *(optional `?ownerUserId=<uuid>`)*
- `POST /v1/admin/projects`
- `GET /v1/admin/projects/:projectKey`
- `PATCH /v1/admin/projects/:projectKey`
- `DELETE /v1/admin/projects/:projectKey`
- `GET /v1/admin/projects/:projectKey/reports`

## Development

```bash
npm install
npm run dev
npm test
npm run build
```

## Endpoints

- `GET /health` → `{ "status": "ok", "version": "0.1.0", "uptimeSeconds": 12 }`
- `POST /v1/reports` → accepts JSON or `multipart/form-data`, returns `201 { id, status: "created", issueNumber?, issueUrl? }`

`issueUrl` and `issueNumber` are omitted by default so private repository URLs, names, and issue counts are not exposed to anonymous reporters. Set `"exposeIssueUrl": true` and/or `"exposeIssueNumber": true` per project only for internal teams.

## Docker (Self-Hosted Option)

```bash
docker build -t bugdrop-server .
docker run -p 8787:8787 \
  -e GITHUB_APP_ID=123456 \
  -e GITHUB_APP_PRIVATE_KEY="$(cat github-app.private-key.pem)" \
  -e BUGDROP_CONFIG_JSON='{"projects":{...}}' \
  bugdrop-server
```
