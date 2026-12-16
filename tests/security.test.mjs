import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeSources, scanProject, formatResult, shouldFail } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('Security / ReDoS: 100 KB @media repetition bomb parses in < 100ms', () => {
  const payload = '@media '.repeat(14000) + ' { --a: 1px; }\n.x { color: var(--a); }\n';
  const t0 = performance.now();
  const res = analyzeSources([{ file: 'redos.css', content: payload }]);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 100, `ReDoS guard failed: took ${elapsed.toFixed(1)}ms`);
  assert.ok(Array.isArray(res.findings));
});

test('Security / Recursion DoS: 500 nested var() fallbacks complete in < 50ms without stack overflow', () => {
  const nested = 'var(--a, '.repeat(500) + '#fff' + ')'.repeat(500);
  const css = `:root { --a: 1px; }\n.x { color: ${nested}; }\n`;
  const t0 = performance.now();
  const res = analyzeSources([{ file: 'nested-var.css', content: css }]);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 50, `Nested var() took ${elapsed.toFixed(1)}ms`);
  assert.equal(res.findings.length, 0);
});

test('Security / Stack Overflow DoS: 12,000-node cyclic dependency chain handled iteratively', () => {
  const lines = [':root {'];
  const n = 12000;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    lines.push(`  --v${i}: var(--v${next});`);
  }
  lines.push('}');
  const t0 = performance.now();
  const res = analyzeSources([{ file: 'long-cycle.css', content: lines.join('\n') }], {
    checkUnused: false,
  });
  const elapsed = performance.now() - t0;
  const cv003 = res.findings.filter((f) => f.ruleId === 'CV003');
  assert.equal(cv003.length, 1);
  assert.ok(elapsed < 1500, `12k cycle took ${elapsed.toFixed(1)}ms`);
});

test('Security / Symlink loop protection: circular directory symlinks terminate cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cssvar-sym-'));
  try {
    const dirA = path.join(tmp, 'a');
    const dirB = path.join(tmp, 'b');
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    fs.writeFileSync(path.join(dirA, 'ok.css'), ':root { --x: 1px; }\n.a { top: var(--x); }\n', 'utf8');
    fs.symlinkSync(dirB, path.join(dirA, 'to-b'), 'dir');
    fs.symlinkSync(dirA, path.join(dirB, 'to-a'), 'dir');

    const res = scanProject([tmp], { cwd: tmp });
    assert.equal(res.summary.filesScanned, 1);
    assert.equal(res.findings.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Security / Output injection: GitHub annotations and Markdown table escape newlines, colons, pipes, ANSI', () => {
  const maliciousFile = 'src/evil\n::error::pwned,a:b|c`d.css';
  const res = analyzeSources([{ file: maliciousFile, content: '.x { color: var(--miss); }\n' }]);

  const gh = formatResult(res, 'github');
  const ghLines = gh.trim().split('\n');
  assert.equal(ghLines.length, 1, 'GitHub annotation must not split into forged lines');
  assert.ok(ghLines[0].includes('%0A'), 'Newline must be percent-encoded in GitHub annotation');
  assert.ok(!ghLines[0].includes('\n::error::pwned'));

  const md = formatResult(res, 'md');
  assert.ok(md.includes('\\|'), 'Pipe must be escaped in Markdown cell');
  assert.ok(md.includes('\\`'), 'Backtick must be escaped in Markdown cell');
});

test('Security / Prototype pollution: Object.prototype keys in shouldFail and CSS custom properties', () => {
  const res = analyzeSources([
    {
      file: 'pp.css',
      content:
        ':root { --__proto__: 1px; --constructor: 2px; --toString: 3px; --hasOwnProperty: 4px; }\n' +
        '.a { a: var(--__proto__); b: var(--constructor); c: var(--toString); d: var(--hasOwnProperty); }\n',
    },
  ]);
  assert.equal(res.findings.length, 0);
  // Ensure shouldFail does not treat 'toString' as a valid severity rank
  assert.equal(shouldFail([{ severity: 'warning' }], 'toString'), false);
  assert.equal(shouldFail([{ severity: 'error' }], 'toString'), true);
});

test('Security & Marketplace Compliance: action.yml description < 125 chars, valid branding, safe env inputs', () => {
  const yml = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
  const descMatch = /^description:\s*'([^']+)'/m.exec(yml);
  assert.ok(descMatch, 'action.yml must have a single-quoted description');
  assert.ok(
    descMatch[1].length <= 120,
    `action.yml description must be <= 120 chars (got ${descMatch[1].length})`
  );
  assert.match(yml, /^branding:\s*\n\s+icon:\s*'[^']+'\s*\n\s+color:\s*'[^']+'/m);

  // Verify no direct ${{ inputs.* }} interpolation inside run: block
  const runIdx = yml.indexOf('run: |');
  assert.ok(runIdx !== -1);
  const runBlock = yml.slice(runIdx);
  assert.ok(!runBlock.includes('${{ inputs.'), 'action.yml run block must pass inputs via env:, never direct ${{ inputs.* }}');
});
