/** File formats accepted by YourWiki's existing creation endpoints. */
export const fileCreateFormats = ['md', 'docx', 'xlsx', 'pptx', 'canvas', 'drawio'] as const;
export type FileCreateFormat = typeof fileCreateFormats[number];

export function fileCreateRequest(format: FileCreateFormat, input: string, parentId: string | null, groupId?: string) {
 const name = input.trim();
 if (!name) throw new Error('A file name is required');
 const title = name.toLowerCase().endsWith('.' + format) ? name : name + '.' + format;
 return {
  path: format === 'md' ? '/api/text-documents' : ['canvas', 'drawio'].includes(format) ? '/api/graphs' : '/api/office/documents',
  body: {title, parentId, ...(parentId ? {} : {groupId}), ...(format === 'md' ? {} : {format})},
 };
}
