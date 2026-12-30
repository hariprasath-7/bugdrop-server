import type { ProjectConfig, UploadedAsset, ValidatedReport } from '../types/index.js';

function escapeMarkdown(value: string): string {
  return value.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function formatIssueTitle(report: ValidatedReport, project: ProjectConfig): string {
  const prefix = project.titlePrefix?.trim();
  return prefix ? `${prefix} ${report.title}` : report.title;
}

export function formatIssueBody(params: {
  reportId: string;
  report: ValidatedReport;
  assets: UploadedAsset[];
  notifyUsers?: string[];
}): string {
  const { reportId, report, assets, notifyUsers } = params;
  const lines: string[] = [];

  lines.push('### Description');
  lines.push('');
  lines.push(report.description);
  lines.push('');

  lines.push('### Summary');
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  lines.push(`| **Report ID** | \`${reportId}\` |`);
  lines.push(`| **Category** | \`${report.category}\` |`);
  lines.push(`| **Severity** | \`${report.severity}\` |`);
  lines.push(`| **Page URL** | ${escapeMarkdown(report.environment.url)} |`);
  if (report.reporter?.name || report.reporter?.email) {
    const parts = [report.reporter.name, report.reporter.email].filter(Boolean).join(' — ');
    lines.push(`| **Reporter** | ${escapeMarkdown(parts)} |`);
  }
  lines.push(`| **Reported At** | ${escapeMarkdown(report.environment.timestamp)} |`);
  lines.push('');

  if (assets.length > 0) {
    lines.push('### Screenshots');
    lines.push('');
    for (const asset of assets) {
      lines.push(`#### ${escapeMarkdown(asset.filename)}`);
      lines.push('');
      lines.push(`![${escapeMarkdown(asset.filename)}](${asset.url})`);
      lines.push('');
    }
  }

  lines.push('<details>');
  lines.push('<summary>Environment &amp; Browser Details</summary>');
  lines.push('');
  lines.push('| Property | Value |');
  lines.push('| --- | --- |');
  lines.push(`| **User Agent** | \`${escapeMarkdown(report.environment.userAgent)}\` |`);
  lines.push(
    `| **Viewport** | \`${report.environment.viewport.width}x${report.environment.viewport.height}\` |`,
  );
  if (report.environment.screen) {
    const dpr = report.environment.screen.pixelRatio
      ? ` @ ${report.environment.screen.pixelRatio}x`
      : '';
    lines.push(
      `| **Screen** | \`${report.environment.screen.width}x${report.environment.screen.height}${dpr}\` |`,
    );
  }
  if (report.environment.platform) {
    lines.push(`| **Platform** | \`${escapeMarkdown(report.environment.platform)}\` |`);
  }
  if (report.environment.language) {
    lines.push(`| **Language** | \`${escapeMarkdown(report.environment.language)}\` |`);
  }
  if (report.environment.timezone) {
    lines.push(`| **Timezone** | \`${escapeMarkdown(report.environment.timezone)}\` |`);
  }
  if (report.environment.referrer) {
    lines.push(`| **Referrer** | ${escapeMarkdown(report.environment.referrer)} |`);
  }
  lines.push('');
  lines.push('</details>');
  lines.push('');

  if (report.metadata && Object.keys(report.metadata).length > 0) {
    lines.push('<details>');
    lines.push('<summary>Custom Metadata</summary>');
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(report.metadata, null, 2));
    lines.push('```');
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (report.consoleErrors.length > 0) {
    lines.push('<details>');
    lines.push(`<summary>Console Errors (${report.consoleErrors.length})</summary>`);
    lines.push('');
    lines.push('```text');
    for (const entry of report.consoleErrors) {
      lines.push(`[${entry.timestamp}] [${entry.level}] ${entry.message}`);
      if (entry.stack) {
        lines.push(entry.stack);
      }
      lines.push('---');
    }
    lines.push('```');
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (report.networkErrors.length > 0) {
    lines.push('<details>');
    lines.push(`<summary>Failed Network Requests (${report.networkErrors.length})</summary>`);
    lines.push('');
    lines.push('| Method | Status | URL | Duration | Time |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const entry of report.networkErrors) {
      const statusLabel = entry.status === 0 ? 'ERR' : String(entry.status);
      const durationLabel = entry.durationMs !== undefined ? `${entry.durationMs}ms` : '—';
      const safeUrl = escapeMarkdown(entry.url).replaceAll('|', '\\|');
      lines.push(
        `| \`${escapeMarkdown(entry.method)}\` | \`${statusLabel}\` | \`${safeUrl}\` | ${durationLabel} | ${escapeMarkdown(entry.timestamp)} |`,
      );
    }
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (report.breadcrumbs.length > 0) {
    lines.push('<details>');
    lines.push(`<summary>User Breadcrumbs (${report.breadcrumbs.length})</summary>`);
    lines.push('');
    lines.push('```text');
    for (const crumb of report.breadcrumbs) {
      lines.push(`[${crumb.timestamp}] [${crumb.type}] ${crumb.message}`);
    }
    lines.push('```');
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (notifyUsers && notifyUsers.length > 0) {
    const mentions = notifyUsers.map((u) => `@${u}`).join(' ');
    lines.push(`**Notify:** ${mentions}`);
    lines.push('');
  }

  lines.push('---');
  lines.push('*Submitted automatically via [BugDrop](https://github.com/hariprasath-7/bugdrop).*');

  return lines.join('\n');
}
