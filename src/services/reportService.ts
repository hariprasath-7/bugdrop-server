import { randomUUID } from 'node:crypto';
import type {
  CreateReportResponse,
  ProjectConfig,
  StorageAdapter,
  ValidatedReport,
} from '../types/index.js';
import type { GitHubTokenProvider } from '../github/auth.js';
import type { GitHubClient } from '../github/client.js';
import { formatIssueBody, formatIssueTitle } from './markdown.js';
import {
  resolveGitHubNotifyRecipients,
  type CreatedReportEvent,
  type ReportNotifier,
} from './notifications.js';

export type { CreatedReportEvent, ReportNotifier };

export class ReportService {
  constructor(
    private readonly options: {
      tokenProvider: GitHubTokenProvider;
      github: GitHubClient;
      storageAdapters: Record<string, StorageAdapter>;
      onReportCreated?: (event: CreatedReportEvent) => Promise<void>;
      notifiers?: ReportNotifier[];
    },
  ) {}

  async submitReport(
    report: ValidatedReport,
    project: ProjectConfig,
  ): Promise<CreateReportResponse> {
    const reportId = `bd-${randomUUID().slice(0, 8)}`;
    const token = await this.options.tokenProvider.getInstallationToken({
      owner: project.owner,
      repo: project.repo,
      installationId: project.installationId,
    });

    const adapter = this.options.storageAdapters[project.storage];
    if (!adapter) {
      throw new Error(`Storage adapter "${project.storage}" is not registered`);
    }

    const desiredLabels = Array.from(
      new Set([
        ...(project.labels.base ?? ['bugdrop']),
        `type: ${report.category}`,
        `severity: ${report.severity}`,
      ]),
    );

    const notifyUsers = resolveGitHubNotifyRecipients(report, project);

    // Run screenshot upload, label resolution, and assignee lookup concurrently to cut submit latency.
    const [assets, safeLabels, assigneeCheck] = await Promise.all([
      report.screenshots.length > 0
        ? adapter.uploadScreenshots({
            reportId,
            project,
            screenshots: report.screenshots,
            token,
          })
        : Promise.resolve([]),
      this.options.github.ensureLabels({
        owner: project.owner,
        repo: project.repo,
        labels: desiredLabels,
        autoCreate: project.labels.autoCreate,
        token,
      }),
      notifyUsers.length > 0
        ? this.options.github.filterValidAssignees({
            owner: project.owner,
            repo: project.repo,
            candidates: notifyUsers,
            token,
          })
        : Promise.resolve({ valid: [] as string[], invalid: [] as string[], checked: true }),
    ]);

    if (assigneeCheck.invalid.length > 0) {
      console.warn(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: 'bugdrop-server',
          event: 'issue_assignees_filtered',
          owner: project.owner,
          repo: project.repo,
          invalidAssignees: assigneeCheck.invalid,
          validAssignees: assigneeCheck.valid,
        }),
      );
    }

    const issue = await this.options.github.createIssue({
      owner: project.owner,
      repo: project.repo,
      title: formatIssueTitle(report, project),
      body: formatIssueBody({ reportId, report, assets, notifyUsers }),
      labels: safeLabels,
      assignees: assigneeCheck.valid,
      token,
    });

    const event: CreatedReportEvent = {
      id: reportId,
      projectKey: report.projectKey,
      title: report.title,
      category: report.category,
      severity: report.severity,
      issueNumber: issue.number,
      issueUrl: issue.htmlUrl,
      notifiedUsers: notifyUsers,
      screenshotCount: report.screenshots.length,
      pageUrl: report.environment.url,
      reporterName: report.reporter?.name ?? null,
      reporterEmail: report.reporter?.email ?? null,
    };

    // Await report logging safely so serverless runtimes don't drop DB rows after returning 201.
    if (this.options.onReportCreated) {
      try {
        await this.options.onReportCreated(event);
      } catch (err) {
        console.error(
          JSON.stringify({
            ts: new Date().toISOString(),
            service: 'bugdrop-server',
            event: 'report_log_error',
            reportId,
            message: err instanceof Error ? err.message : 'unknown',
          }),
        );
      }
    }

    // Run optional external notifiers (Slack/Discord/email/webhook) without failing the report.
    if (this.options.notifiers && this.options.notifiers.length > 0) {
      const results = await Promise.allSettled(
        this.options.notifiers.map((notifier) => notifier.notify(event, project)),
      );
      results.forEach((res, idx) => {
        if (res.status === 'rejected') {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              service: 'bugdrop-server',
              event: 'notifier_error',
              notifier: this.options.notifiers![idx]?.name ?? 'unknown',
              reportId,
              message: res.reason instanceof Error ? res.reason.message : 'unknown',
            }),
          );
        }
      });
    }

    const response: CreateReportResponse = {
      id: reportId,
      status: 'created',
    };

    if (project.exposeIssueNumber) {
      response.issueNumber = issue.number;
    }

    if (project.exposeIssueUrl) {
      response.issueUrl = issue.htmlUrl;
    }

    return response;
  }
}
