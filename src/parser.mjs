import path from 'node:path';

export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_MAX_DEPTH = 64;

const CSS_EXTS = new Set(['.css', '.scss', '.pcss', '.postcss', '.less', '.sss']);
const HTML_LIKE_EXTS = new Set(['.html', '.htm', '.vue', '.svelte', '.astro']);
const JS_LIKE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);

/**
 * Compute 1-based line and column from character offset using a prebuilt line-start index.
 */
function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineCol(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, hi);
  return { line: lineIdx + 1, column: offset - starts[lineIdx] + 1 };
}

function stripBlockComments(str) {
  let out = '';
  let i = 0;
  while (i < str.length) {
    if (str[i] === '/' && str[i + 1] === '*') {
      const end = str.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += str[i];
    i++;
  }
  return out;
}

/**
 * Parse inline suppression directives:
 *   cssvar-gate-disable-next-line [CV001 CV004 ...]
 *   cssvar-gate-disable-line [CV001 ...]
 * Returns Map<lineNumber, Set<ruleId> | '*'>
 */
function recordSuppression(commentBody, commentLine, suppressions) {
  const trimmed = commentBody.trim();
  let match = /^cssvar-gate-disable-next-line(?:\s+(.+))?$/i.exec(trimmed);
  let targetLine = commentLine + 1;
  if (!match) {
    match = /^cssvar-gate-disable-line(?:\s+(.+))?$/i.exec(trimmed);
    targetLine = commentLine;
  }
  if (!match) return;

  const rest = (match[1] || '').trim();
  if (!rest) {
    suppressions.set(targetLine, '*');
    return;
  }
  const rules = rest
    .split(/[\s,]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^CV\d{3}$/.test(s));
  if (rules.length === 0) {
    suppressions.set(targetLine, '*');
    return;
  }
  const existing = suppressions.get(targetLine);
  if (existing === '*') return;
  const set = existing instanceof Set ? existing : new Set();
  for (const r of rules) set.add(r);
  suppressions.set(targetLine, set);
}

function isIdentChar(ch) {
  const c = ch.charCodeAt(0);
  // a-z, A-Z, 0-9, -, _, non-ASCII (>= 128)
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    (c >= 48 && c <= 57) ||
    c === 45 ||
    c === 95 ||
    c >= 128
  );
}

/**
 * Validate CSS custom property name (must start with '--' and have >=1 valid ident chars).
 * Supports CSS backslash escapes like --col\:1.
 */
export function isValidCustomPropName(name) {
  if (typeof name !== 'string' || name.length < 3) return false;
  if (name.charCodeAt(0) !== 45 || name.charCodeAt(1) !== 45) return false;
  for (let i = 2; i < name.length; i++) {
    const ch = name[i];
    if (ch === '\\') {
      if (i + 1 >= name.length) return false;
      i++; // skip escaped char
      continue;
    }
    if (!isIdentChar(ch)) return false;
  }
  return true;
}

/**
 * Classify a selector/at-rule stack into theme metadata for CV006.
 */
function classifyThemeContext(selectorStack) {
  const joined = selectorStack.join(' ').trim();
  const lower = joined.toLowerCase();

  // Check explicit [data-theme="..."] or [data-color-scheme="..."]
  const dataThemeMatch = /\[data-(?:theme|color-scheme)\s*=\s*["']?([a-z0-9_-]+)["']?\]/i.exec(joined);
  if (dataThemeMatch) {
    return {
      isRoot: dataThemeMatch[1].toLowerCase() === 'light' || dataThemeMatch[1].toLowerCase() === 'default',
      themeKind: 'explicit',
      themeKey: `data-theme:${dataThemeMatch[1].toLowerCase()}`,
    };
  }

  // Check @media (prefers-color-scheme: dark|light) in strictly linear time (no ReDoS)
  const mediaIdx = lower.indexOf('@media');
  const pcsIdx = mediaIdx !== -1 ? lower.indexOf('prefers-color-scheme', mediaIdx) : -1;
  const mediaSchemeMatch =
    pcsIdx !== -1 ? /^prefers-color-scheme\s*:\s*(dark|light)/i.exec(lower.slice(pcsIdx, pcsIdx + 40)) : null;
  if (mediaSchemeMatch) {
    const mode = mediaSchemeMatch[1];
    return {
      isRoot: mode === 'light',
      themeKind: mode === 'dark' ? 'override' : 'root',
      themeKey: `media:${mode}`,
    };
  }

  // Check .dark / .theme-dark / .dark-theme
  if (/(?:^|[\s,+>~])(?:\.dark|\.theme-dark|\.dark-theme)(?=$|[\s.:#\[,+>~])/.test(lower)) {
    return {
      isRoot: false,
      themeKind: 'override',
      themeKey: 'class:dark',
    };
  }

  // Check :root, html, :host, @theme
  if (/(?:^|[\s,])(?::root|html|:host|@theme)(?=$|[\s,:{])/.test(lower)) {
    return {
      isRoot: true,
      themeKind: 'root',
      themeKey: 'root',
    };
  }

  return {
    isRoot: false,
    themeKind: 'other',
    themeKey: null,
  };
}

/**
 * Extract all var(...) usages (including nested fallbacks) from a CSS value or expression string.
 * Linear-time balanced paren scan — zero backtracking regexes.
 */
const MAX_VAR_DEPTH = 32;

export function extractVarCalls(text, baseOffset, lineStarts, file, outUsages, outErrors, skipDynamicTemplate = false, varDepth = 0) {
  if (varDepth > MAX_VAR_DEPTH) return;
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];

    // Skip CSS strings inside values
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Skip CSS comments if any remain
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }

    // Detect 'var(' case-insensitively with word boundary before 'v'
    if (
      (ch === 'v' || ch === 'V') &&
      (text[i + 1] === 'a' || text[i + 1] === 'A') &&
      (text[i + 2] === 'r' || text[i + 2] === 'R') &&
      text[i + 3] === '('
    ) {
      const prev = i > 0 ? text[i - 1] : '';
      if (prev && isIdentChar(prev)) {
        i++;
        continue;
      }

      const callStart = i;
      let j = i + 4;
      let depth = 1;
      let firstComma = -1;

      while (j < len && depth > 0) {
        const c = text[j];
        if (c === '"' || c === "'") {
          const q = c;
          j++;
          while (j < len) {
            if (text[j] === '\\') {
              j += 2;
              continue;
            }
            if (text[j] === q) {
              j++;
              break;
            }
            j++;
          }
          continue;
        }
        if (c === '/' && text[j + 1] === '*') {
          const endC = text.indexOf('*/', j + 2);
          if (endC === -1) {
            j = len;
            break;
          }
          j = endC + 2;
          continue;
        }
        if (c === '(') {
          depth++;
        } else if (c === ')') {
          depth--;
          if (depth === 0) break;
        } else if (c === ',' && depth === 1 && firstComma === -1) {
          firstComma = j;
        }
        j++;
      }

      const pos = offsetToLineCol(lineStarts, baseOffset + callStart);

      if (depth !== 0) {
        outErrors.push({
          file,
          line: pos.line,
          column: pos.column,
          raw: text.slice(callStart, Math.min(len, callStart + 40)),
          reason: 'Unclosed var() expression',
        });
        i = i + 4;
        continue;
      }

      const innerEnd = j;
      const rawSlice = firstComma === -1 ? text.slice(i + 4, innerEnd) : text.slice(i + 4, firstComma);
      const rawName = stripBlockComments(rawSlice).trim();
      const hasFallback = firstComma !== -1;

      // Skip dynamic JS template interpolations like var(--${token})
      if (skipDynamicTemplate && rawName.includes('${')) {
        i = innerEnd + 1;
        continue;
      }

      if (!rawName) {
        outErrors.push({
          file,
          line: pos.line,
          column: pos.column,
          raw: text.slice(callStart, innerEnd + 1),
          reason: 'Empty var() call requires a custom property name starting with --',
        });
      } else if (!isValidCustomPropName(rawName)) {
        outErrors.push({
          file,
          line: pos.line,
          column: pos.column,
          raw: text.slice(callStart, innerEnd + 1),
          reason: `Invalid custom property identifier '${rawName}' inside var() (must start with '--' and contain valid CSS identifier characters)`,
        });
      } else {
        outUsages.push({
          name: rawName,
          file,
          line: pos.line,
          column: pos.column,
          hasFallback,
          source: 'var',
        });
      }

      // Recursively scan fallback value for nested var() calls
      if (hasFallback) {
        const fallbackText = text.slice(firstComma + 1, innerEnd);
        extractVarCalls(
          fallbackText,
          baseOffset + firstComma + 1,
          lineStarts,
          file,
          outUsages,
          outErrors,
          skipDynamicTemplate,
          varDepth + 1
        );
      }

      i = innerEnd + 1;
      continue;
    }

    i++;
  }
}

/**
 * Parse a CSS/SCSS/LESS stylesheet or <style> block in O(n) time.
 */
export function parseCssContent(text, file, options = {}) {
  const baseOffset = options.baseOffset ?? 0;
  const lineStarts = options.lineStarts ?? buildLineIndex(text);
  const allowLineComments = options.allowLineComments ?? false;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const suppressions = options.suppressions ?? new Map();

  const definitions = [];
  const usages = [];
  const syntaxErrors = [];
  let depthExceeded = false;

  const len = text.length;
  let i = 0;
  let blockIdSeq = 0;

  const stack = [{ id: 0, selector: '', isAtRule: false }];
  let stmtBuf = '';
  let stmtStart = 0;

  function flushDeclaration(declText, declStartOffset, currentBlock) {
    const trimmed = declText.trim();
    if (!trimmed) return;

    // Find first top-level colon (ignoring strings & parens)
    let colonIdx = -1;
    let pDepth = 0;
    for (let k = 0; k < declText.length; k++) {
      const c = declText[k];
      if (c === '\\') {
        k++;
        continue;
      }
      if (c === '"' || c === "'") {
        const q = c;
        k++;
        while (k < declText.length) {
          if (declText[k] === '\\') {
            k += 2;
            continue;
          }
          if (declText[k] === q) break;
          k++;
        }
        continue;
      }
      if (c === '(') pDepth++;
      else if (c === ')') pDepth = Math.max(0, pDepth - 1);
      else if (c === ':' && pDepth === 0) {
        colonIdx = k;
        break;
      }
    }

    if (colonIdx === -1) return;

    const rawProp = declText.slice(0, colonIdx);
    const propName = rawProp.trim();
    const rawVal = declText.slice(colonIdx + 1);
    const valOffset = declStartOffset + colonIdx + 1;

    const valUsages = [];
    extractVarCalls(rawVal, baseOffset + valOffset, lineStarts, file, valUsages, syntaxErrors, false);
    for (const u of valUsages) {
      usages.push(u);
    }

    if (propName.startsWith('--') && isValidCustomPropName(propName)) {
      const leadingSpaces = rawProp.length - rawProp.trimStart().length;
      const pos = offsetToLineCol(lineStarts, baseOffset + declStartOffset + leadingSpaces);
      const selectorStack = stack.map((s) => s.selector).filter(Boolean);
      const theme = classifyThemeContext(selectorStack);
      const deps = [];
      for (const u of valUsages) {
        if (!deps.includes(u.name)) deps.push(u.name);
      }

      definitions.push({
        name: propName,
        file,
        line: pos.line,
        column: pos.column,
        selector: selectorStack.join(' > ') || ':root',
        blockId: `${file}#${currentBlock.id}`,
        themeKind: theme.themeKind,
        themeKey: theme.themeKey,
        isRoot: theme.isRoot,
        deps,
        source: 'css',
      });
    }
  }

  let parenDepth = 0;

  while (i < len) {
    const ch = text[i];

    // Block comment /* ... */
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) break;
      const body = text.slice(i + 2, end);
      const pos = offsetToLineCol(lineStarts, baseOffset + i);
      recordSuppression(body, pos.line, suppressions);

      const commentLen = end + 2 - i;
      if (stmtBuf.length > 0) {
        stmtBuf += ' '.repeat(commentLen);
      } else {
        stmtStart = end + 2;
      }
      i = end + 2;
      continue;
    }

    // SCSS/LESS single-line comment // ... (only outside parens like url(https://...))
    if (allowLineComments && parenDepth === 0 && ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      const body = text.slice(i + 2, end);
      const pos = offsetToLineCol(lineStarts, baseOffset + i);
      recordSuppression(body, pos.line, suppressions);

      if (stmtBuf.length > 0) {
        stmtBuf += ' '.repeat(end - i);
      } else {
        stmtStart = end;
      }
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      if (stmtBuf.length === 0) stmtStart = i;
      let j = i + 1;
      while (j < len) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      stmtBuf += text.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '(') {
      if (stmtBuf.length === 0) stmtStart = i;
      parenDepth++;
      stmtBuf += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      stmtBuf += ch;
      i++;
      continue;
    }

    if (ch === '{' && parenDepth === 0) {
      const header = stmtBuf.trim();
      blockIdSeq++;

      // Handle @property --my-var { ... } as a valid custom property definition
      const atPropMatch = /^@property\s+(--[^\s{]+)/i.exec(header);
      if (atPropMatch && isValidCustomPropName(atPropMatch[1])) {
        const pos = offsetToLineCol(lineStarts, baseOffset + stmtStart);
        definitions.push({
          name: atPropMatch[1],
          file,
          line: pos.line,
          column: pos.column,
          selector: '@property',
          blockId: `${file}#atprop-${blockIdSeq}`,
          themeKind: 'root',
          themeKey: 'root',
          isRoot: true,
          deps: [],
          source: 'at-property',
        });
      }

      if (stack.length >= maxDepth) {
        depthExceeded = true;
      } else {
        stack.push({
          id: blockIdSeq,
          selector: header.length > 512 ? header.slice(0, 512) : header,
          isAtRule: header.startsWith('@'),
        });
      }

      stmtBuf = '';
      stmtStart = i + 1;
      i++;
      continue;
    }

    if (ch === '}' && parenDepth === 0) {
      const currentBlock = stack[stack.length - 1];
      if (stmtBuf.trim()) {
        flushDeclaration(stmtBuf, stmtStart, currentBlock);
      }
      if (stack.length > 1) {
        stack.pop();
      }
      stmtBuf = '';
      stmtStart = i + 1;
      i++;
      continue;
    }

    if (ch === ';' && parenDepth === 0) {
      const currentBlock = stack[stack.length - 1];
      if (stmtBuf.trim()) {
        flushDeclaration(stmtBuf, stmtStart, currentBlock);
      }
      stmtBuf = '';
      stmtStart = i + 1;
      i++;
      continue;
    }

    if (stmtBuf.length === 0) {
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        stmtStart = i + 1;
        i++;
        continue;
      }
      stmtStart = i;
    }
    stmtBuf += ch;
    i++;
  }

  // Flush trailing declaration (e.g. inline style without trailing semicolon)
  if (stmtBuf.trim()) {
    flushDeclaration(stmtBuf, stmtStart, stack[stack.length - 1]);
  }

  return { definitions, usages, syntaxErrors, depthExceeded, suppressions };
}

/**
 * Parse JS/TS/JSX/TSX content for var(--...), getPropertyValue('--...'),
 * setProperty('--...', ...), and JSX style object custom property keys ('--foo': ...).
 */
export function parseJsContent(text, file, options = {}) {
  const baseOffset = options.baseOffset ?? 0;
  const lineStarts = options.lineStarts ?? buildLineIndex(text);
  const suppressions = options.suppressions ?? new Map();

  const definitions = [];
  const usages = [];
  const syntaxErrors = [];

  const len = text.length;
  let i = 0;

  let lastIdent = '';

  while (i < len) {
    const ch = text[i];

    // Single-line comment
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      const end = nl === -1 ? len : nl;
      const pos = offsetToLineCol(lineStarts, baseOffset + i);
      recordSuppression(text.slice(i + 2, end), pos.line, suppressions);
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    // Block comment
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) break;
      const pos = offsetToLineCol(lineStarts, baseOffset + i);
      recordSuppression(text.slice(i + 2, end), pos.line, suppressions);
      i = end + 2;
      continue;
    }

    // String or template literal
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const strStart = i + 1;
      let j = i + 1;
      while (j < len) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === quote) {
          break;
        }
        j++;
      }
      const strVal = text.slice(strStart, j);

      // 1. Scan string contents for var(...) calls
      if (strVal.includes('var(') || strVal.includes('VAR(')) {
        extractVarCalls(
          strVal,
          baseOffset + strStart,
          lineStarts,
          file,
          usages,
          syntaxErrors,
          quote === '`'
        );
      }

      // 2. Check if this string is a custom property name in getPropertyValue / setProperty / JSX style object key
      const trimmed = strVal.trim();
      if (trimmed.startsWith('--') && isValidCustomPropName(trimmed)) {
        let k = j + 1;
        while (k < len && (text[k] === ' ' || text[k] === '\t')) k++;
        if (text[k] === ':') {
          const pos = offsetToLineCol(lineStarts, baseOffset + strStart);
          definitions.push({
            name: trimmed,
            file,
            line: pos.line,
            column: pos.column,
            selector: 'js-style',
            blockId: `${file}#js-${pos.line}`,
            themeKind: 'other',
            themeKey: null,
            isRoot: false,
            deps: [],
            source: 'js-object',
          });
        } else if (lastIdent === 'setProperty') {
          const pos = offsetToLineCol(lineStarts, baseOffset + strStart);
          definitions.push({
            name: trimmed,
            file,
            line: pos.line,
            column: pos.column,
            selector: 'js-setProperty',
            blockId: `${file}#jsset-${pos.line}`,
            themeKind: 'other',
            themeKey: null,
            isRoot: false,
            deps: [],
            source: 'js-api',
          });
        } else if (lastIdent === 'getPropertyValue') {
          const pos = offsetToLineCol(lineStarts, baseOffset + strStart);
          usages.push({
            name: trimmed,
            file,
            line: pos.line,
            column: pos.column,
            hasFallback: false,
            source: 'js-api',
          });
        }
      }

      i = j < len ? j + 1 : len;
      continue;
    }

    // Track identifier names
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$') {
      let j = i + 1;
      while (
        j < len &&
        ((text[j] >= 'a' && text[j] <= 'z') ||
          (text[j] >= 'A' && text[j] <= 'Z') ||
          (text[j] >= '0' && text[j] <= '9') ||
          text[j] === '_' ||
          text[j] === '$')
      ) {
        j++;
      }
      lastIdent = text.slice(i, j);
      i = j;
      continue;
    }

    if (ch !== '(' && ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') {
      lastIdent = '';
    }

    i++;
  }

  return { definitions, usages, syntaxErrors, depthExceeded: false, suppressions };
}

/**
 * Parse HTML / Vue / Svelte / Astro files:
 * - <style>...</style> blocks via CSS parser
 * - <script>...</script> blocks via JS parser
 * - Inline style="..." / style='...' attributes via CSS parser
 */
export function parseHtmlLikeContent(text, file, options = {}) {
  const lineStarts = buildLineIndex(text);
  const suppressions = new Map();
  const definitions = [];
  const usages = [];
  const syntaxErrors = [];
  let depthExceeded = false;

  const lower = text.toLowerCase();
  const len = text.length;
  let i = 0;

  while (i < len) {
    // HTML comments <!-- ... -->
    if (text[i] === '<' && text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end === -1) break;
      const pos = offsetToLineCol(lineStarts, i);
      recordSuppression(text.slice(i + 4, end), pos.line, suppressions);
      i = end + 3;
      continue;
    }

    // <style ...>...</style>
    if (text[i] === '<' && lower.startsWith('<style', i)) {
      const nextCh = lower[i + 6];
      if (!nextCh || nextCh === '>' || nextCh === ' ' || nextCh === '\t' || nextCh === '\n' || nextCh === '\r') {
        const tagEnd = text.indexOf('>', i + 6);
        if (tagEnd === -1) break;
        const openTag = lower.slice(i, tagEnd + 1);
        const closeIdx = lower.indexOf('</style>', tagEnd + 1);
        const contentStart = tagEnd + 1;
        const contentEnd = closeIdx === -1 ? len : closeIdx;
        const isScss = openTag.includes('scss') || openTag.includes('less');

        const res = parseCssContent(text.slice(contentStart, contentEnd), file, {
          baseOffset: contentStart,
          lineStarts,
          allowLineComments: isScss,
          maxDepth: options.maxDepth,
          suppressions,
        });
        definitions.push(...res.definitions);
        usages.push(...res.usages);
        syntaxErrors.push(...res.syntaxErrors);
        if (res.depthExceeded) depthExceeded = true;

        i = closeIdx === -1 ? len : closeIdx + 8;
        continue;
      }
    }

    // <script ...>...</script>
    if (text[i] === '<' && lower.startsWith('<script', i)) {
      const nextCh = lower[i + 7];
      if (!nextCh || nextCh === '>' || nextCh === ' ' || nextCh === '\t' || nextCh === '\n' || nextCh === '\r') {
        const tagEnd = text.indexOf('>', i + 7);
        if (tagEnd === -1) break;
        const closeIdx = lower.indexOf('</script>', tagEnd + 1);
        const contentStart = tagEnd + 1;
        const contentEnd = closeIdx === -1 ? len : closeIdx;

        const res = parseJsContent(text.slice(contentStart, contentEnd), file, {
          baseOffset: contentStart,
          lineStarts,
          suppressions,
        });
        definitions.push(...res.definitions);
        usages.push(...res.usages);
        syntaxErrors.push(...res.syntaxErrors);

        i = closeIdx === -1 ? len : closeIdx + 9;
        continue;
      }
    }

    // Inline style="..." / style='...' and Vue :style="..." / v-bind:style="..."
    if (
      lower[i] === 's' &&
      lower.startsWith('style', i) &&
      (i === 0 ||
        text[i - 1] === ' ' ||
        text[i - 1] === '\t' ||
        text[i - 1] === '\n' ||
        text[i - 1] === '\r' ||
        text[i - 1] === ':')
    ) {
      const isVueBound = i > 0 && text[i - 1] === ':';
      let j = i + 5;
      while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
      if (text[j] === '=') {
        j++;
        while (j < len && (text[j] === ' ' || text[j] === '\t')) j++;
        if (text[j] === '"' || text[j] === "'") {
          const q = text[j];
          const valStart = j + 1;
          const valEnd = text.indexOf(q, valStart);
          if (valEnd !== -1) {
            const slice = text.slice(valStart, valEnd);
            const res = isVueBound
              ? parseJsContent(slice, file, { baseOffset: valStart, lineStarts, suppressions })
              : parseCssContent(slice, file, {
                  baseOffset: valStart,
                  lineStarts,
                  allowLineComments: false,
                  maxDepth: options.maxDepth,
                  suppressions,
                });
            definitions.push(...res.definitions);
            usages.push(...res.usages);
            syntaxErrors.push(...res.syntaxErrors);
            i = valEnd + 1;
            continue;
          }
        }
      }
    }

    i++;
  }

  return { definitions, usages, syntaxErrors, depthExceeded, suppressions };
}

/**
 * Parse a single file based on its extension.
 */
export function parseFile(file, content, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const byteLength = Buffer.byteLength(content, 'utf8');

  if (byteLength > maxBytes) {
    return {
      file,
      definitions: [],
      usages: [],
      syntaxErrors: [],
      suppressions: new Map(),
      structuralWarnings: [
        {
          file,
          line: 1,
          column: 1,
          message: `File size (${byteLength} bytes) exceeds limit (${maxBytes} bytes); skipped for safety.`,
        },
      ],
    };
  }

  const ext = path.extname(file).toLowerCase();
  let res;

  if (CSS_EXTS.has(ext) || !ext) {
    res = parseCssContent(content, file, {
      allowLineComments: ext === '.scss' || ext === '.less',
      maxDepth,
    });
  } else if (HTML_LIKE_EXTS.has(ext)) {
    res = parseHtmlLikeContent(content, file, { maxDepth });
  } else if (JS_LIKE_EXTS.has(ext)) {
    res = parseJsContent(content, file, {});
  } else {
    res = { definitions: [], usages: [], syntaxErrors: [], depthExceeded: false, suppressions: new Map() };
  }

  const structuralWarnings = [];
  if (res.depthExceeded) {
    structuralWarnings.push({
      file,
      line: 1,
      column: 1,
      message: `CSS block nesting depth exceeded safe limit (${maxDepth}).`,
    });
  }

  return {
    file,
    definitions: res.definitions,
    usages: res.usages,
    syntaxErrors: res.syntaxErrors,
    suppressions: res.suppressions || new Map(),
    structuralWarnings,
  };
}
