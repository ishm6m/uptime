-- Uptime initial schema. Runs on PostgreSQL >= 15 and PGlite.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uptime_app') THEN
    CREATE ROLE uptime_app NOLOGIN;
  END IF;
END $$;
GRANT uptime_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO uptime_app;

-- ── global tables (system role only) ─────────────────────────────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  id text PRIMARY KEY,               -- sha256(token)
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE rate_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count int NOT NULL
);

-- ── workspace tables ─────────────────────────────────────────────────────
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  ai_enabled boolean NOT NULL DEFAULT true,
  observation_minutes int NOT NULL DEFAULT 30 CHECK (observation_minutes BETWEEN 1 AND 1440),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  production_url text,
  repo_full_name text,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_ws_idx ON projects (workspace_id);

CREATE TABLE integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('github','sentry','vercel')),
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','error')),
  config jsonb NOT NULL DEFAULT '{}',
  secrets_enc text,
  webhook_secret_enc text,
  last_event_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind)
);

CREATE TABLE checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  url text NOT NULL,
  interval_seconds int NOT NULL DEFAULT 300 CHECK (interval_seconds BETWEEN 60 AND 3600),
  expected_status int NOT NULL DEFAULT 200 CHECK (expected_status BETWEEN 100 AND 599),
  timeout_ms int NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 1000 AND 30000),
  expected_text text,
  enabled boolean NOT NULL DEFAULT true,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_ok boolean,
  consecutive_failures int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checks_due_idx ON checks (next_run_at) WHERE enabled;

CREATE TABLE check_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  check_id uuid NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
  ok boolean NOT NULL,
  status_code int,
  latency_ms int,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX check_results_check_idx ON check_results (check_id, created_at DESC);

CREATE TABLE deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source text NOT NULL,
  external_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('building','ready','error','canceled')),
  commit_sha text,
  commit_message text,
  branch text,
  author text,
  environment text NOT NULL DEFAULT 'production',
  url text,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  UNIQUE (project_id, source, external_id)
);
CREATE INDEX deployments_project_idx ON deployments (project_id, created_at DESC);

CREATE TABLE issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  source text NOT NULL,
  title text NOT NULL,
  message text,
  culprit text,
  stack jsonb,
  level text NOT NULL DEFAULT 'error',
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','open','investigating','fix_in_progress','resolved','reopened','ignored')),
  resolution text CHECK (resolution IN ('verified','manual')),
  verification text NOT NULL DEFAULT 'none' CHECK (verification IN ('none','pending','passed','failed')),
  verification_note text,
  environment text,
  external_url text,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  occurrences int NOT NULL DEFAULT 1,
  first_deployment_id uuid REFERENCES deployments(id) ON DELETE SET NULL,
  fix_reported_at timestamptz,
  verify_started_at timestamptz,
  verify_after timestamptz,
  resolved_at timestamptz,
  github_issue_url text,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, fingerprint)
);
CREATE INDEX issues_ws_status_idx ON issues (workspace_id, status, last_seen DESC);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  issue_id uuid REFERENCES issues(id) ON DELETE CASCADE,
  deployment_id uuid REFERENCES deployments(id) ON DELETE SET NULL,
  source text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('error','deployment','check','issue_state')),
  external_id text NOT NULL,
  title text NOT NULL,
  message text,
  level text,
  environment text,
  payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  is_demo boolean NOT NULL DEFAULT false,
  UNIQUE (workspace_id, source, external_id)
);
CREATE INDEX events_issue_idx ON events (issue_id, occurred_at DESC);
CREATE INDEX events_project_idx ON events (project_id, occurred_at DESC);

CREATE TABLE diagnoses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  issue_id uuid NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('ok','failed','skipped')),
  trigger text NOT NULL,
  provider_kind text,
  model text,
  prompt_version text,
  output jsonb,
  evidence jsonb,
  error text,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(12,6),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX diagnoses_issue_idx ON diagnoses (issue_id, created_at DESC);

CREATE TABLE investigations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  issue_id uuid REFERENCES issues(id) ON DELETE CASCADE,
  created_by text NOT NULL,
  question text,
  answer jsonb,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fix_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  issue_id uuid NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  summary text NOT NULL,
  commit_sha text,
  pr_url text,
  deployed boolean NOT NULL DEFAULT false,
  reported_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('openai','anthropic','gemini','openai_compatible','ollama','mock')),
  label text NOT NULL,
  base_url text,
  model text NOT NULL,
  api_key_enc text,
  key_hint text,
  is_default boolean NOT NULL DEFAULT false,
  json_mode boolean NOT NULL DEFAULT true,
  last_test_ok boolean,
  last_test_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ai_providers_default_idx ON ai_providers (workspace_id) WHERE is_default;

CREATE TABLE ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider_kind text NOT NULL,
  model text NOT NULL,
  purpose text NOT NULL,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(12,6),
  ok boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_ws_idx ON ai_usage (workspace_id, created_at DESC);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_type text NOT NULL CHECK (actor_type IN ('user','token','system')),
  actor_id text,
  action text NOT NULL,
  target_type text,
  target_id text,
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_ws_idx ON audit_logs (workspace_id, created_at DESC);

-- ── jobs (system) ────────────────────────────────────────────────────────
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}',
  dedupe_key text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','dead')),
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_due_idx ON jobs (status, run_at);
-- one pending job per dedupe key (e.g. one queued diagnosis per issue)
CREATE UNIQUE INDEX jobs_dedupe_idx ON jobs (dedupe_key) WHERE status IN ('queued','running');

-- ── row level security ───────────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workspace_members','api_tokens','projects','integrations','checks',
    'check_results','deployments','issues','events','diagnoses','investigations','fix_reports',
    'ai_providers','ai_usage','audit_logs','jobs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY ws_isolation ON %I
      USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
      WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO uptime_app', t);
  END LOOP;
END $$;

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON workspaces
  USING (id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, UPDATE ON workspaces TO uptime_app;

-- tenant code may read public fields of its own members (member lists), never password hashes
GRANT SELECT (id, email, name) ON users TO uptime_app;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY members_only ON users FOR SELECT
  USING (id IN (SELECT user_id FROM workspace_members)); -- workspace_members is itself RLS-filtered
