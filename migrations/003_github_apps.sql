-- GitHub App a workspace created with "Connect GitHub". Absent when the server's GITHUB_APP_* app is used.
CREATE TABLE github_apps (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  slug text NOT NULL,
  credentials_enc text NOT NULL,       -- encrypted JSON: client id, client secret, private key
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE github_apps ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON github_apps
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON github_apps TO uptime_app;
