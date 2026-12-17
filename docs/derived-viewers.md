# Viewing without source export

PDF preparation retains the original PDF primary for ordinary export-authorized viewers and additionally creates `rendered` HTML with page PNGs. The restricted viewer selects that HTML. The existing Office bwrap/prlimit sandbox performs rasterization with networking disabled, at most 200 pages, 1600px longest dimension, a 64 MiB output/tmpfs bound, 90 CPU seconds and a 120 second wall limit. Source PDF metadata, attachments, annotations and text objects are not included in the rendition; page pixels can include anything visibly drawn on a page. Converter failure or unavailable tools preserve the original authorized PDF viewer; export-denied readers see the explicit unavailable message.

Canvas preparation adds a text-only HTML rendition of visible text/group labels. It omits node IDs, edges, file references, URLs in non-text nodes, hidden nodes and unknown extension fields; text is escaped and scripts never execute. This is a reduced text view, not a visual layout. Raw graph APIs and original digest assets still require export.

Draw.io remains explicitly unavailable without export. Safely supporting its compressed XML, nested layer visibility and custom objects needs a dedicated renderer; copying XML or arbitrary cell attributes into HTML would expose data that is not visibly rendered.

## Existing documents

Run this maintenance command **after installing the updated worker**, inside the configured application environment with its usual database and storage access:

```sh
node tools/maintenance/regenerate-derived-preview.ts DB_PATH STORAGE_PATH ACTOR_ID DOCUMENT_ID...
```

The command invokes the existing `DocumentService.requestPreview` generation/queue mechanism. ACTOR_ID must already have read/write access. It changes no document revision, policy or source bytes. The normal worker claims the resulting jobs and atomically publishes new manifests; the API keeps serving the previous preview until publication. Use the existing `/api/documents/ID/processing` endpoint to observe completion. For PostgreSQL use the normal database configuration variables; DB_PATH is ignored by that configured adapter. No automatic mass regeneration occurs. Historical PDF previews retain their stricter existing export restriction.

The worker image requires its existing LibreOffice, bwrap, prlimit, pdfinfo, pdftoppm and tar dependencies. A blocked namespace sandbox never falls back to running the converter unsandboxed.
