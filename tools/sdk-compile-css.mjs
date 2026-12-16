// Canonical build-time compiler for the installation theme.
const modes = new Set(['light', 'dark', 'adaptive']);
const groups = /^@(?:media|supports|layer|container|scope|starting-style)\b/i;

// Structural delimiters in strings, comments, selectors and URL functions are data.
function* delimiters(source, symbols) {
  let quote = '', parentheses = 0, brackets = 0;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '\\') {
      index++;
    } else if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      if (end < 0) throw new SyntaxError('Unclosed stylesheet comment');
      index = end + 1;
    } else if (character === '(') {
      parentheses++;
    } else if (character === ')') {
      parentheses--;
    } else if (character === '[') {
      brackets++;
    } else if (character === ']') {
      brackets--;
    } else if (!parentheses && !brackets && symbols.includes(character)) {
      yield index;
    }
  }
}

function splitList(source) {
  let start = 0;
  const items = [];
  for (const index of delimiters(source, ',')) {
    items.push(source.slice(start, index));
    start = index + 1;
  }
  return [...items, source.slice(start)];
}

const themeAttribute = String.raw`\[\s*data-(?:yws-)?theme\s*=\s*(?:"(light|dark|auto|terminal)"|'(light|dark|auto|terminal)'|(light|dark|auto|terminal))\s*\]`;
const negatedTheme = new RegExp(String.raw`:not\(\s*${themeAttribute}\s*\)`, 'gi');
const positiveTheme = new RegExp(themeAttribute, 'gi');

function fixedSelector(selector, mode) {
  let excluded = false;
  const retained = selector.replace(negatedTheme, (_text, double, single, bare) => {
    if ((double ?? single ?? bare).toLowerCase() === mode) excluded = true;
    // Keep the specificity of the now-redundant attribute predicate.
    return ':not([data-yws-color-mode="adaptive"])';
  });
  const themes = retained.matchAll(positiveTheme);
  for (const [, double, single, bare] of themes) {
    if ((double ?? single ?? bare).toLowerCase() !== mode) excluded = true;
  }
  return !excluded;
}

function fixedMedia(header, mode) {
  const expression = /^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i;
  const retained = [];
  for (const rawQuery of splitList(header.replace(/^@media\s*/i, ''))) {
    const query = rawQuery.trim();
    if (!/prefers-color-scheme/i.test(query)) {
      retained.push(query);
      continue;
    }
    const clauses = query.split(/\s+and\s+/i);
    const conditions = clauses.map(clause => clause.match(expression));
    if (clauses.some((clause, index) => /prefers-color-scheme/i.test(clause) && !conditions[index])) {
      throw new SyntaxError('Unsupported installation color scheme media query: ' + query);
    }
    if (conditions.some(match => match && match[1].toLowerCase() !== mode)) continue;
    const remainder = clauses.filter((_clause, index) => !conditions[index]);
    if (!remainder.length) return '';
    retained.push(remainder.join(' and '));
  }
  return retained.length ? '@media ' + retained.join(', ') : null;
}

function fixDeclarations(source, mode) {
  let output = '', start = 0;
  for (const end of [...delimiters(source, ';'), source.length]) {
    const statement = source.slice(start, end);
    output += statement.replace(/^(\s*color-scheme\s*:\s*)(.*?)(\s*!important\s*)?$/is,
      (_text, prefix, _value, priority) => prefix + mode + (priority ?? ''));
    if (end < source.length) output += ';';
    start = end + 1;
  }
  return output;
}

function compile(source, mode) {
  let output = '', start = 0, blockStart = -1, depth = 0;
  for (const index of delimiters(source, '{};')) {
    if (source[index] === '{') {
      if (depth++ === 0) blockStart = index;
      continue;
    }
    if (source[index] === ';') {
      if (depth === 0) {
        output += source.slice(start, index + 1);
        start = index + 1;
      }
      continue;
    }
    if (--depth < 0) throw new SyntaxError('Unexpected stylesheet block end');
    if (depth) continue;
    const header = source.slice(start, blockStart);
    const body = source.slice(blockStart + 1, index);
    const content = header.replace(/^(?:\s|\/\*[\s\S]*?\*\/)+/, '');
    if (groups.test(content)) {
      const group = /^@media\b/i.test(content) && /prefers-color-scheme/i.test(content)
        ? fixedMedia(content, mode) : header;
      if (group !== null) {
        const compiled = compile(body, mode);
        if (compiled.trim()) output += group ? group + '{' + compiled + '}' : compiled;
      }
    } else if (content.startsWith('@')) {
      output += header + '{' + body + '}';
    } else {
      const selectors = splitList(content).filter(selector => fixedSelector(selector, mode));
      if (selectors.length) {
        const selected = selectors.join(',').replace(negatedTheme, ':not([data-yws-color-mode="adaptive"])');
        output += header.slice(0, header.length - content.length) + selected + '{' + fixDeclarations(body, mode) + '}';
      }
    }
    start = index + 1;
  }
  if (depth) throw new SyntaxError('Unclosed stylesheet block');
  return output + source.slice(start);
}

export function compileInstallationCss(source, mode) {
  if (!modes.has(mode)) throw new RangeError('Unknown installation color mode: ' + mode);
  return mode === 'adaptive' ? source : compile(source, mode);
}

function terminalPagePalette(terminalStyles) {
  const block = terminalStyles.match(/:root\[data-theme=(?:"terminal"|'terminal'|terminal)\]\s*\{([^{}]*)\}/);
  if (!block) throw new Error('Missing YourWiki terminal palette');
  const tokens = {
    'surface-subtle': 'canvas',
    surface: 'surface',
    text: 'text',
    'text-secondary': 'muted',
    border: 'line',
  };
  const declarations = Object.entries(tokens).map(([target, source]) => {
    const color = block[1].match(new RegExp('(?:^|;)\\s*--' + source + ':\\s*(#[0-9a-f]{3,8})\\s*;', 'i'))?.[1];
    if (!color) throw new Error('Missing YourWiki terminal color: --' + source);
    return '  --yws-color-' + target + ': ' + color + ';';
  });
  return ':root[data-theme="terminal"] {\n  color-scheme: dark;\n' + declarations.join('\n') + '\n}';
}

/** Extract local palette definitions from the already materialized token CSS for a server-rendered page. */
export function apiKeyPaletteModule(tokenStyles, colorMode, terminalStyles) {
  if (!modes.has(colorMode)) throw new RangeError('Unknown installation color mode: ' + colorMode);
  // Accent overrides follow the picker controls and are separate from base mode rules.
  const controls = tokenStyles.indexOf('fieldset.yws-accent-picker');
  const start = tokenStyles.indexOf(':root[data-yws-accent=');
  const accents = start < 0 ? '' : tokenStyles.slice(start);
  const paletteRules = (controls < 0 ? tokenStyles : tokenStyles.slice(0,controls)).match(/(?::root|\[data-yws-theme)[^{]*\{\s*--yws-color-primary:[^{}]*\}/g) ?? [];
  if (paletteRules.length !== (colorMode === 'adaptive' ? 3 : 1)) {
    throw new Error('Expected tokens for a single materialized installation palette');
  }
  const [base, dark, automatic] = paletteRules;
  const nativeScheme = (rule, mode) => rule.replace('{', '{\n  color-scheme: ' + mode + ';');
  const css = automatic
    ? [
      nativeScheme(base, 'light'),
      nativeScheme(dark, 'dark'),
      '@media (prefers-color-scheme: dark) {' +
        nativeScheme(automatic.replace(/^[^{]+/, ':root:not([data-yws-theme]):is(:not([data-theme]), [data-theme="auto"]) '), 'dark') +
      '}',
      ...(terminalStyles ? [terminalPagePalette(terminalStyles)] : []),
    ].join('\n')
    : nativeScheme(base, colorMode);
  return '// Generated from the selected SDK token palette.\nexport const apiKeyColorMode = ' + JSON.stringify(colorMode) + ';\nexport const apiKeyPaletteCss = ' + JSON.stringify(css + accents) + ';\n';
}
