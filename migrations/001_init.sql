-- BugDrop Phase 2 schema (Supabase Postgres / any PostgreSQL 14+)
-- Run this once in Supabase SQL Editor or via psql.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS bugdrop_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  github_user_id BIGINT UNIQUE NOT NULL,
  github_login TEXT NOT NULL,
  avatar_url TEXT,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bugdrop_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_key TEXT UNIQUE NOT NULL CHECK (project_key ~ '^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$'),
  owner_user_id UUID REFERENCES bugdrop_users(id) ON DELETE SET NULL,
  display_name TEXT,
  github_owner TEXT NOT NULL,
  github_repo TEXT NOT NULL,
  installation_id BIGINT,
  allowed_origins TEXT[] NOT NULL DEFAULT '{}',
  require_origin BOOLEAN NOT NULL DEFAULT true,
  assets_branch TEXT NOT NULL DEFAULT 'bugdrop-assets',
  storage TEXT NOT NULL DEFAULT 'github-branch' CHECK (storage IN ('github-branch', 's3')),
  expose_issue_url BOOLEAN NOT NULL DEFAULT false,
  expose_issue_number BOOLEAN NOT NULL DEFAULT false,
  title_prefix TEXT,
  labels_base TEXT[] NOT NULL DEFAULT ARRAY['bugdrop']::TEXT[],
  labels_auto_create BOOLEAN NOT NULL DEFAULT true,
  rate_limit_window_ms INT,
  rate_limit_per_ip INT,
  rate_limit_per_project INT,
  turnstile_enabled BOOLEAN NOT NULL DEFAULT false,
  turnstile_secret_env TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bugdrop_projects_owner
  ON bugdrop_projects(owner_user_id);

CREATE TABLE IF NOT EXISTS bugdrop_reports (
  id TEXT PRIMARY KEY,
  project_id UUID REFERENCES bugdrop_projects(id) ON DELETE CASCADE,
  project_key TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  issue_number INT,
  screenshot_count INT NOT NULL DEFAULT 0,
  page_url TEXT,
  reporter_name TEXT,
  reporter_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bugdrop_reports_project_created
  ON bugdrop_reports(project_key, created_at DESC);

-- Lock down tables by default in Supabase (only server-side Postgres/service_role accesses them).
ALTER TABLE bugdrop_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE bugdrop_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE bugdrop_reports ENABLE ROW LEVEL SECURITY;
