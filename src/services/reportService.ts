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

export class ReportService {
  constructor(
    private readonly options: {
      tokenProvider: GitHubTokenProvider;
      github: GitHubClient;
      storageAdapters: Record<string, StorageAdapter>;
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

    const assets =
      report.screenshots.length > 0
        ? await adapter.uploadScreenshots({
            reportId,
            project,
            screenshots: report.screenshots,
            token,
          })
        : [];

    const desiredLabels = Array.from(
      new Set([
        ...(project.labels.base ?? ['bugdrop']),
        `type: ${report.category}`,
        `severity: ${report.severity}`,
      ]),
    );

    const safeLabels = await this.options.github.ensureLabels({
      owner: project.owner,
      repo: project.repo,
      labels: desiredLabels,
      autoCreate: project.labels.autoCreate,
      token,
    });

    const issue = await this.options.github.createIssue({
      owner: project.owner,
      repo: project.repo,
      title: formatIssueTitle(report, project),
      body: formatIssueBody({ reportId, report, assets }),
      labels: safeLabels,
      token,
    });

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
