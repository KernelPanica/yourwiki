/** Translate the bounded SQLite expression vocabulary used by product repositories.
 * Values remain positional parameters; quoted strings and identifiers are preserved.
 */
export function translateProductSql(source: string): string {
  // SQLite counts bytes in this specific product metadata bound.
  source = source.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|length\(CAST\((\w+) AS BLOB\)\)/gi,(token,column:string|undefined)=>column ? 'octet_length('+column+')' : token);
  const tokens = source.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\b[A-Za-z_][A-Za-z_0-9]*\b|\?|\s+|./g) ?? [];
  let parameter = 0;
  const significant = (index: number, step: number) => { let at = index + step; while (/^\s+$/.test(tokens[at] ?? '')) at += step; return at; };
  const aliases = new Set<string>();
  // PostgreSQL folds unquoted camelCase aliases, including ORDER BY references.
  // Lowercase names need no quoting; AS TEXT and other cast targets are types.
  for (let at=0; at<tokens.length; at++) if (/^AS$/i.test(tokens[at])) { const name=tokens[significant(at,1)]; if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(name ?? '') && /[a-z][A-Z]/.test(name)) aliases.add(name); }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (/^INDEXED$/i.test(token)) { const by=significant(index,1), name=significant(by,1); if (/^BY$/i.test(tokens[by] ?? '')) { tokens[index]='';tokens[by]='';tokens[name]=''; } }
    if (token === '?') tokens[index] = '$' + ++parameter;
    if (/^offset$/i.test(token)) {
      // Product uses offset as an upload column; pagination OFFSET follows LIMIT.
      const previous = tokens[significant(index,-1)] ?? '';
      if (!/^\$\d+$/.test(previous) && !/^\d+$/.test(previous)) tokens[index] = '"offset"';
    }
    if (/^IS$/i.test(token)) {
      const next = significant(index,1), value = tokens[next] ?? '';
      if (/^NOT$/i.test(value)) {
        if (!/^(?:NULL|TRUE|FALSE|DISTINCT)$/i.test(tokens[significant(next,1)] ?? '')) { tokens[index]='IS DISTINCT FROM'; tokens[next]=''; }
      } else if (!/^(?:NULL|TRUE|FALSE|DISTINCT)$/i.test(value)) tokens[index]='IS NOT DISTINCT FROM';
    }
    if (/^sqlite_master$/i.test(token)) tokens[index]="(SELECT tablename AS name,'table' AS type FROM pg_tables WHERE schemaname='public') AS sqlite_master";
    if (/^username$/i.test(token)) {
      const eq=significant(index,1), value=significant(eq,1), collate=significant(value,1), mode=significant(collate,1);
      if(tokens[eq]==='=' && tokens[value]==='?' && /^COLLATE$/i.test(tokens[collate] ?? '') && /^NOCASE$/i.test(tokens[mode] ?? '')) {
        tokens[index]='lower(username)'; tokens[value]='lower($'+ ++parameter +')'; tokens[collate]=''; tokens[mode]='';
      }
    }
    if (/^(min|max)$/i.test(token) && tokens[significant(index,1)] === '(') {
      let depth = 0, multiple = false;
      for (let at = significant(index,1); at < tokens.length; at++) {
        if (tokens[at] === '(') depth++;
        if (tokens[at] === ')') { depth--; if (depth === 0) break; }
        if (tokens[at] === ',' && depth === 1) multiple = true;
      }
      if (multiple) tokens[index] = /^min$/i.test(token) ? 'LEAST' : 'GREATEST';
    }
    if (/^json_extract$/i.test(token)) {
      let depth = 0, end = -1;
      for (let at = significant(index,1); at < tokens.length; at++) {
        if (tokens[at] === '(') depth++;
        if (tokens[at] === ')') { depth--; if (depth === 0) { end = at; break; } }
      }
      if (end > 0) {
        const path = tokens[significant(end,-1)];
        if (/^'\$\.(revision|changed|googleMissingSource|googleDocumentTrash|googleFolderTrash)'$/.test(path)) { tokens[index] = '(json_extract'; tokens[end] += ')::bigint'; }
      }
    }
  }
  for (let at=0;at<tokens.length;at++) if (aliases.has(tokens[at])) tokens[at] = '"' + tokens[at] + '"';
  let sql = tokens.join('');
  if (/^\s*INSERT\s+OR\s+IGNORE\b/i.test(sql)) {
    sql = sql.replace(/^(\s*INSERT)\s+OR\s+IGNORE\b/i,'$1').replace(/;\s*$/,'') + ' ON CONFLICT DO NOTHING';
  }
  return sql;
}
