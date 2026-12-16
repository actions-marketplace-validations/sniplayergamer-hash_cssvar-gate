#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  scanProject,
  analyzeSources,
  formatResult,
  shouldFail,
  RULES,
  isValidRuleId,
} from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

const VALID_FORMATS = new Set(['text', 'json', 'sarif', 'github', 'md', 'markdown']);
const VALID_FAIL_ON = new Set(['error', 'warning', 'info', 'none']);

function printHelp() {
  const text = `cssvar-gate v${pkg.version} — Static CSS Custom Properties (--* / var()) Graph & CI Gate

Usage:
  cssvar-gate [options] <path...>
  cssvar-gate [options] -               (read CSS from stdin)

Options:
  -f, --format <fmt>        Output format: text | json | sarif | github | md (default: text)
      --fail-on <level>     Exit 1 threshold: error | warning | info | none (default: error)
      --ignore-rule <id>    Ignore a rule ID (repeatable or comma-separated, e.g. CV004)
      --ignore-prefix <p>   Ignore custom properties starting with prefix (repeatable, e.g. --tw-)
      --known-var <name>    Treat custom property as externally defined (repeatable, e.g. --theme-bg)
      --no-unused           Disable CV004 unused custom property checks
      --no-themes           Disable CV006 theme-parity drift checks
      --max-bytes <n>       Maximum file size in bytes (default: 5242880)
      --stdin-filename <f>  Virtual filename for stdin mode (default: stdin.css)
  -o, --output <file>       Write formatted report to a file instead of stdout
      --list-rules          Print all built-in rules (CV001-CV008) and exit
  -v, --version             Print version and exit
  -h, --help                Show this help message

Exit codes:
  0  Passed (no findings at or above --fail-on threshold)
  1  Failed (findings matched --fail-on threshold)
  2  CLI usage or runtime error
`;
  process.stdout.write(text);
}

function listRules() {
  for (const r of Object.values(RULES)) {
    process.stdout.write(`${r.id} [${r.severity.toUpperCase()}] ${r.title}\n  ${r.description}\n`);
  }
}

function splitCsv(val) {
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    targets: [],
    format: 'text',
    failOn: 'error',
    ignoreRules: [],
    ignorePrefixes: [],
    knownVars: [],
    checkUnused: true,
    checkThemes: true,
    maxBytes: undefined,
    stdinFilename: 'stdin.css',
    output: null,
    help: false,
    version: false,
    listRules: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '--list-rules') {
      opts.listRules = true;
    } else if (arg === '--no-unused') {
      opts.checkUnused = false;
    } else if (arg === '--no-themes') {
      opts.checkThemes = false;
    } else if (arg === '-f' || arg === '--format') {
      opts.format = argv[++i];
      if (!opts.format || !VALID_FORMATS.has(opts.format)) {
        throw new Error(`Invalid --format '${opts.format || ''}'. Expected: text, json, sarif, github, md.`);
      }
    } else if (arg === '--fail-on') {
      opts.failOn = argv[++i];
      if (!opts.failOn || !VALID_FAIL_ON.has(opts.failOn)) {
        throw new Error(`Invalid --fail-on '${opts.failOn || ''}'. Expected: error, warning, info, none.`);
      }
    } else if (arg === '--ignore-rule') {
      const val = argv[++i];
      if (!val) throw new Error('--ignore-rule requires a value');
      for (const r of splitCsv(val)) {
        const up = r.toUpperCase();
        if (!isValidRuleId(up)) throw new Error(`Unknown rule ID: ${r}`);
        opts.ignoreRules.push(up);
      }
    } else if (arg === '--ignore-prefix') {
      const val = argv[++i];
      if (!val) throw new Error('--ignore-prefix requires a value');
      opts.ignorePrefixes.push(...splitCsv(val));
    } else if (arg === '--known-var') {
      const val = argv[++i];
      if (!val) throw new Error('--known-var requires a value');
      opts.knownVars.push(...splitCsv(val));
    } else if (arg === '--max-bytes') {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val <= 0) throw new Error('--max-bytes must be a positive integer');
      opts.maxBytes = Math.floor(val);
    } else if (arg === '--stdin-filename') {
      const val = argv[++i];
      if (!val) throw new Error('--stdin-filename requires a value');
      opts.stdinFilename = val;
    } else if (arg === '-o' || arg === '--output') {
      const val = argv[++i];
      if (!val) throw new Error('--output requires a file path');
      opts.output = val;
    } else if (arg === '--') {
      opts.targets.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.targets.push(arg);
    }
  }

  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`cssvar-gate error: ${err.message}\n`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    process.stdout.write(`${pkg.version}\n`);
    process.exit(0);
  }
  if (opts.listRules) {
    listRules();
    process.exit(0);
  }

  if (opts.targets.length === 0) {
    opts.targets.push('.');
  }

  try {
    let result;
    if (opts.targets.length === 1 && opts.targets[0] === '-') {
      const content = await readStdin();
      result = analyzeSources([{ file: opts.stdinFilename, content }], opts);
    } else {
      result = scanProject(opts.targets, opts);
    }

    const formatted = formatResult(result, opts.format, pkg.version);
    if (opts.output) {
      fs.writeFileSync(opts.output, formatted, 'utf8');
    } else {
      process.stdout.write(formatted);
    }

    process.exit(shouldFail(result.findings, opts.failOn) ? 1 : 0);
  } catch (err) {
    process.stderr.write(`cssvar-gate error: ${err.message}\n`);
    process.exit(2);
  }
}

main();
