CREATE TABLE jobs (
  id text PRIMARY KEY, kind text NOT NULL, dedupe_key text NOT NULL, payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed')),
  available_at bigint NOT NULL, attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 100),
  lease_token text, lease_until bigint, error_code text, created_at bigint NOT NULL,
  UNIQUE (kind,dedupe_key)
);
CREATE INDEX jobs_active_order ON jobs(created_at,id) WHERE state IN ('queued','running');
CREATE INDEX jobs_active_kind_order ON jobs(kind,created_at,id) WHERE state IN ('queued','running');
ALTER TABLE documents ADD CONSTRAINT document_preview_job FOREIGN KEY(preview_job_id) REFERENCES jobs(id);
