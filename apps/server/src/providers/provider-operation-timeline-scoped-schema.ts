import {providerOperationTimelineSchema} from './provider-operation-timeline-schema.ts';

/** Native append migration: the installed v2 schema and its checksum stay immutable. */
export function providerOperationTimelineScopedSchema():string {
 const original=providerOperationTimelineSchema(true);
 const view=original.match(/CREATE VIEW provider_operation_values AS\n([\s\S]*?);\n/);
 const capture=original.match(/CREATE FUNCTION provider_operation_capture\(ids text\[\],[\s\S]*? END \$\$;/);
 if(!view||!capture)throw Error('Historical operation timeline schema is unavailable');
 // Restrict documents before joins and UNION branches. An outer IN on the old
 // view lets PostgreSQL evaluate status joins for the entire workspace.
 const values=view[1]!.replace('WITH base AS NOT MATERIALIZED (','WITH base AS MATERIALIZED (')
  .replace('WHERE NOT EXISTS(SELECT 1 FROM resource_tombstones','WHERE d.id=ANY(ids) AND NOT EXISTS(SELECT 1 FROM resource_tombstones');
 return `
CREATE FUNCTION provider_operation_values_for(ids text[]) RETURNS TABLE(document_id text,kind text,status text,due_at bigint,expired_status text) LANGUAGE sql AS $scoped$
${values}
$scoped$;
${capture[0].replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION').replaceAll('FROM provider_operation_values','FROM provider_operation_values_for(ids)')}
CREATE INDEX provider_timeline_binding_connection ON provider_source_bindings(connection_id,document_id);
CREATE INDEX provider_timeline_attempt_job ON provider_delivery_attempts(lease_job_id,document_id);
CREATE INDEX provider_timeline_request_job ON provider_delivery_requests(delivery_job_id,document_id);
CREATE INDEX provider_timeline_ingress_job ON provider_ingress_snapshots(lease_job_id,document_id);
CREATE INDEX provider_timeline_check_job ON provider_sync_checks(job_id,document_id);
CREATE INDEX provider_timeline_action_job ON provider_sync_actions(job_id,document_id);
CREATE INDEX provider_timeline_ingress_slot ON provider_ingress_snapshots(slot_token,document_id);
`;
}
