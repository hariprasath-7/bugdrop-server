export type BugCategory = 'bug' | 'ui' | 'performance' | 'feature' | 'other';
export type BugSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface ProjectRateLimitConfig {
  windowMs: number;
  perIp: number;
  perProject: number;
}

export interface ProjectLabelsConfig {
  base: string[];
  autoCreate: boolean;
}

export interface ProjectTurnstileConfig {
  enabled: boolean;
  secretEnv?: string;
}

export interface ProjectNotificationsConfig {
  enabled: boolean;
  githubUsers?: string[];
  minSeverity?: BugSeverity;
}

export interface ProjectConfig {
  owner: string;
  repo: string;
  ownerGithubLogin?: string;
  installationId?: number;
  allowedOrigins: string[];
  requireOrigin: boolean;
  assetsBranch: string;
  storage: 'github-branch' | 's3';
  exposeIssueUrl: boolean;
  exposeIssueNumber: boolean;
  titlePrefix?: string;
  labels: ProjectLabelsConfig;
  rateLimit?: Partial<ProjectRateLimitConfig>;
  turnstile?: ProjectTurnstileConfig;
  notifications?: ProjectNotificationsConfig;
}

export interface BugDropServerConfig {
  projects: Record<string, ProjectConfig>;
}

export interface ConsoleErrorEntry {
  level: 'error' | 'unhandledrejection';
  message: string;
  stack?: string;
  timestamp: string;
}

export interface NetworkErrorEntry {
  method: string;
  url: string;
  status: number;
  statusText?: string;
  durationMs?: number;
  source?: 'fetch' | 'xhr';
  timestamp: string;
}

export interface BreadcrumbEntry {
  type: 'navigation' | 'click';
  message: string;
  timestamp: string;
}

export interface EnvironmentInfo {
  url: string;
  pathname?: string;
  referrer?: string;
  userAgent: string;
  language?: string;
  platform?: string;
  viewport: { width: number; height: number };
  screen?: { width: number; height: number; pixelRatio?: number };
  timezone?: string;
  timestamp: string;
}

export interface ReporterInfo {
  name?: string;
  email?: string;
}

export interface ScreenshotInput {
  filename: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: Uint8Array;
}

export interface ValidatedReport {
  projectKey: string;
  title: string;
  description: string;
  category: BugCategory;
  severity: BugSeverity;
  reporter?: ReporterInfo;
  environment: EnvironmentInfo;
  consoleErrors: ConsoleErrorEntry[];
  networkErrors: NetworkErrorEntry[];
  breadcrumbs: BreadcrumbEntry[];
  screenshots: ScreenshotInput[];
  honeypot?: string;
  turnstileToken?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface UploadedAsset {
  filename: string;
  path: string;
  url: string;
}

export interface CreateReportResponse {
  id: string;
  status: 'created';
  issueNumber?: number;
  issueUrl?: string;
}

export interface ConfigStore {
  getProject(projectKey: string): Promise<ProjectConfig | null>;
  listProjectKeys(): Promise<string[]>;
}

export interface StorageAdapter {
  readonly name: string;
  uploadScreenshots(params: {
    reportId: string;
    project: ProjectConfig;
    screenshots: ScreenshotInput[];
    token: string;
  }): Promise<UploadedAsset[]>;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

export interface RateLimiter {
  check(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}
