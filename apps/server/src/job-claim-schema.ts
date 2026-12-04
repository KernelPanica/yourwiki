/** Keep immutable job history out of the queue's write-critical claim path. */
export const jobClaimIndexesMigration=`
CREATE INDEX jobs_active_kind_order ON jobs(kind,created_at,id) WHERE state IN ('queued','running');
CREATE INDEX jobs_active_order ON jobs(created_at,id) WHERE state IN ('queued','running');
`;
