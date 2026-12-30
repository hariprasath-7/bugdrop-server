import type { BugSeverity, ProjectConfig, ValidatedReport } from '../types/index.js';

export const GITHUB_USERNAME_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
export const MAX_GITHUB_NOTIFY_RECIPIENTS = 10;

const SEVERITY_RANK: Record<BugSeverity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export interface CreatedReportEvent {
  id: string;
  projectKey: string;
  title: string;
  category: ValidatedReport['category'];
  severity: ValidatedReport['severity'];
  issueNumber: number;
  issueUrl: string;
  notifiedUsers: string[];
  screenshotCount: number;
  pageUrl: string;
  reporterName: string | null;
  reporterEmail: string | null;
}

export interface ReportNotifier {
  readonly name: string;
  notify(event: CreatedReportEvent, project: ProjectConfig): Promise<void>;
}

/**
 * Normalizes, validates, deduplicates (case-insensitive), and caps GitHub usernames
 * to GitHub's 10-assignee issue limit.
 */
export function sanitizeGitHubUsernames(raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const item of raw) {
    const cleaned = item.trim().replace(/^@+/, '');
    if (!cleaned || !GITHUB_USERNAME_REGEX.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(cleaned);
    if (valid.length >= MAX_GITHUB_NOTIFY_RECIPIENTS) break;
  }

  return valid;
}

export function shouldNotifyForSeverity(
  reportSeverity: BugSeverity,
  minSeverity: BugSeverity = 'low',
): boolean {
  return (SEVERITY_RANK[reportSeverity] ?? 0) >= (SEVERITY_RANK[minSeverity] ?? 0);
}

/**
 * Resolves which GitHub usernames should be assigned & @mentioned for a report.
 * Never falls back to `project.owner` because it may be a GitHub organization.
 */
export function resolveGitHubNotifyRecipients(
  report: Pick<ValidatedReport, 'severity'>,
  project: Pick<ProjectConfig, 'notifications' | 'ownerGithubLogin'>,
): string[] {
  const settings = project.notifications;
  if (settings?.enabled === false) {
    return [];
  }
  if (!shouldNotifyForSeverity(report.severity, settings?.minSeverity ?? 'low')) {
    return [];
  }

  const explicit = sanitizeGitHubUsernames(settings?.githubUsers);
  if (explicit.length > 0) {
    return explicit;
  }

  if (project.ownerGithubLogin) {
    return sanitizeGitHubUsernames([project.ownerGithubLogin]);
  }

  return [];
}
