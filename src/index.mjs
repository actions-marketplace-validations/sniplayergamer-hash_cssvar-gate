import fs from 'node:fs';
import { RULES, SEVERITY_RANK, isValidRuleId } from './rules.mjs';
import { parseFile, parseCssContent, parseHtmlLikeContent, parseJsContent, extractVarCalls, DEFAULT_MAX_BYTES, DEFAULT_MAX_DEPTH } from './parser.mjs';
import { analyzeParsedFiles, shouldFail, levenshtein } from './analyzer.mjs';
import { collectTargetFiles, DEFAULT_EXTENSIONS, DEFAULT_IGNORE_DIRS } from './scanner.mjs';
import { formatResult, formatText, formatJson, formatSarif, formatGithub, formatMarkdown } from './formatters.mjs';

/**
 * Scan one or more files/directories and run cross-file CSS custom property analysis.
 */
export function scanProject(targets, options = {}) {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const files = collectTargetFiles(targets, options);
  const parsed = [];

  for (const f of files) {
    let stat;
    try {
      stat = fs.statSync(f.absPath);
    } catch {
      continue;
    }

    if (stat.size > maxBytes) {
      parsed.push({
        file: f.relPath,
        definitions: [],
        usages: [],
        syntaxErrors: [],
        structuralWarnings: [
          {
            file: f.relPath,
            line: 1,
            column: 1,
            message: `File size (${stat.size} bytes) exceeds limit (${maxBytes} bytes); skipped for safety.`,
          },
        ],
      });
      continue;
    }

    const content = fs.readFileSync(f.absPath, 'utf8');
    parsed.push(parseFile(f.relPath, content, { maxBytes, maxDepth }));
  }

  return analyzeParsedFiles(parsed, options);
}

/**
 * Analyze an in-memory map/array of `{ file, content }` objects.
 */
export function analyzeSources(sources, options = {}) {
  const parsed = sources.map((s) => parseFile(s.file, s.content, options));
  return analyzeParsedFiles(parsed, options);
}

export {
  RULES,
  SEVERITY_RANK,
  isValidRuleId,
  parseFile,
  parseCssContent,
  parseHtmlLikeContent,
  parseJsContent,
  extractVarCalls,
  analyzeParsedFiles,
  shouldFail,
  levenshtein,
  collectTargetFiles,
  DEFAULT_EXTENSIONS,
  DEFAULT_IGNORE_DIRS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_DEPTH,
  formatResult,
  formatText,
  formatJson,
  formatSarif,
  formatGithub,
  formatMarkdown,
};
