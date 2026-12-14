-- GitHub App installations connected to a workspace. No credentials: tokens are minted on demand.
CREATE TABLE github_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  installation_id text NOT NULL,
  account_login text NOT NULL,
  repos jsonb NOT NULL DEFAULT '[]',   -- "owner/name" list the connecting user could see
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, installation_id)
);

ALTER TABLE github_installations ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON github_installations
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON github_installations TO uptime_app;
