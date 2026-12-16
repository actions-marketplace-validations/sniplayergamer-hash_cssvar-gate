import { RULES } from './rules.mjs';

function escapeGithubProp(str) {
  return String(str)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C');
}

function escapeGithubData(str) {
  return String(str)
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function stripControlChars(str) {
  // Strip ANSI escape sequences and C0 control chars except tab/LF/CR
  return String(str)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function escapeMarkdownCell(str) {
  return stripControlChars(str)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`');
}

export function formatText(result) {
  const { findings, summary } = result;
  const lines = [];

  if (findings.length === 0) {
    lines.push(
      `cssvar-gate: PASS (${summary.filesScanned} files, ${summary.uniqueDefinitions} custom properties, ${summary.uniqueUsages} references, 0 findings)`
    );
    return lines.join('\n') + '\n';
  }

  for (const f of findings) {
    lines.push(`${f.file}:${f.line}:${f.column} [${f.severity.toUpperCase()}] ${f.ruleId}: ${f.message}`);
  }

  lines.push('');
  lines.push(
    `Summary: ${summary.totalFindings} findings (${summary.errors} errors, ${summary.warnings} warnings) across ${summary.filesScanned} files (${summary.uniqueDefinitions} definitions, ${summary.uniqueUsages} references).`
  );
  return lines.join('\n') + '\n';
}

export function formatJson(result) {
  return JSON.stringify(result, null, 2) + '\n';
}

export function formatSarif(result, version = '1.0.0') {
  const sarifLevel = Object.assign(Object.create(null), {
    error: 'error',
    warning: 'warning',
    info: 'note',
  });

  const rules = Object.values(RULES).map((r) => ({
    id: r.id,
    name: r.title.replace(/[^A-Za-z0-9]/g, ''),
    shortDescription: { text: r.title },
    fullDescription: { text: r.description },
    helpUri: r.helpUri,
    defaultConfiguration: {
      level: sarifLevel[r.severity] || 'warning',
    },
  }));

  const results = result.findings.map((f) => ({
    ruleId: f.ruleId,
    level: sarifLevel[f.severity] || 'warning',
    message: { text: f.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri: f.file,
          },
          region: {
            startLine: Math.max(1, f.line || 1),
            startColumn: Math.max(1, f.column || 1),
          },
        },
      },
    ],
  }));

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'cssvar-gate',
            version,
            informationUri: 'https://github.com/sniplayergamer-hash/cssvar-gate',
            rules,
          },
        },
        results,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2) + '\n';
}

export function formatGithub(result) {
  const lines = [];
  for (const f of result.findings) {
    const cmd = f.severity === 'error' ? 'error' : f.severity === 'warning' ? 'warning' : 'notice';
    const file = escapeGithubProp(f.file);
    const title = escapeGithubProp(`${f.ruleId} ${f.title}`);
    const msg = escapeGithubData(f.message);
    lines.push(`::${cmd} file=${file},line=${f.line},col=${f.column},title=${title}::${msg}`);
  }
  return lines.length > 0 ? lines.join('\n') + '\n' : '';
}

export function formatMarkdown(result) {
  const { findings, summary } = result;
  const lines = [
    '## cssvar-gate Audit Report',
    '',
    `- **Files scanned:** ${summary.filesScanned}`,
    `- **Unique custom properties:** ${summary.uniqueDefinitions}`,
    `- **Unique references:** ${summary.uniqueUsages}`,
    `- **Findings:** ${summary.totalFindings} (${summary.errors} errors, ${summary.warnings} warnings)`,
    '',
  ];

  if (findings.length === 0) {
    lines.push('No CSS custom property issues detected.');
    return lines.join('\n') + '\n';
  }

  lines.push('| Severity | Rule | Location | Message |');
  lines.push('| --- | --- | --- | --- |');
  for (const f of findings) {
    const loc = escapeMarkdownCell(`${f.file}:${f.line}:${f.column}`);
    const msg = escapeMarkdownCell(f.message);
    lines.push(`| ${f.severity} | ${f.ruleId} | \`${loc}\` | ${msg} |`);
  }
  return lines.join('\n') + '\n';
}

export function formatResult(result, format = 'text', version = '1.0.0') {
  switch (format) {
    case 'text':
      return formatText(result);
    case 'json':
      return formatJson(result);
    case 'sarif':
      return formatSarif(result, version);
    case 'github':
      return formatGithub(result);
    case 'md':
    case 'markdown':
      return formatMarkdown(result);
    default:
      throw new Error(`Unsupported output format: ${format}`);
  }
}
