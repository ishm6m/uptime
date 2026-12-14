-- "inconclusive": the observation window ended without enough evidence to say whether the fix worked.
ALTER TABLE issues DROP CONSTRAINT issues_verification_check;
ALTER TABLE issues ADD CONSTRAINT issues_verification_check CHECK (verification IN ('none','pending','passed','failed','inconclusive'));

-- Two projects of one workspace can receive the same provider event: deduplicate per project.
ALTER TABLE events DROP CONSTRAINT events_workspace_id_source_external_id_key;
ALTER TABLE events ADD CONSTRAINT events_project_id_source_external_id_key UNIQUE (project_id, source, external_id);
