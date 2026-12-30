-- BugDrop notification settings (GitHub auto-assign + @mention)
-- Run once in Supabase SQL Editor or via psql. Safe and idempotent.

ALTER TABLE bugdrop_projects
  ADD COLUMN IF NOT EXISTS notify_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_github_users TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS notify_min_severity TEXT NOT NULL DEFAULT 'low';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'bugdrop_projects_notify_min_severity_check'
  ) THEN
    ALTER TABLE bugdrop_projects
      ADD CONSTRAINT bugdrop_projects_notify_min_severity_check
      CHECK (notify_min_severity IN ('low', 'medium', 'high', 'critical'));
  END IF;
END $$;
