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

export interface CreatedReportEvent {
  id: string;
  projectKey: string;
  title: string;
  category: ValidatedReport['category'];
  severity: ValidatedReport['severity'];
  issueNumber: number;
  screenshotCount: number;
  pageUrl: string;
  reporterName: string | null;
  reporterEmail: string | null;
}

export class ReportService {
  constructor(
    private readonly options: {
      tokenProvider: GitHubTokenProvider;
      github: GitHubClient;
      storageAdapters: Record<string, StorageAdapter>;
      onReportCreated?: (event: CreatedReportEvent) => Promise<void>;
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

    // Run screenshot upload and label resolution concurrently to cut submit latency.
    const [assets, safeLabels] = await Promise.all([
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
    ]);

    const issue = await this.options.github.createIssue({
      owner: project.owner,
      repo: project.repo,
      title: formatIssueTitle(report, project),
      body: formatIssueBody({ reportId, report, assets }),
      labels: safeLabels,
      token,
    });

    // Fire-and-forget report logging so database latency doesn't delay the user response.
    if (this.options.onReportCreated) {
      void this.options
        .onReportCreated({
          id: reportId,
          projectKey: report.projectKey,
          title: report.title,
          category: report.category,
          severity: report.severity,
          issueNumber: issue.number,
          screenshotCount: report.screenshots.length,
          pageUrl: report.environment.url,
          reporterName: report.reporter?.name ?? null,
          reporterEmail: report.reporter?.email ?? null,
        })
        .catch((err) => {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              service: 'bugdrop-server',
              event: 'report_log_error',
              reportId,
              message: err instanceof Error ? err.message : 'unknown',
            }),
          );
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
