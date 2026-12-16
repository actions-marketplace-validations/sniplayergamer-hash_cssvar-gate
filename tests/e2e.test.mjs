import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeSources, scanProject } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'cssvar-gate.mjs');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd: options.cwd || ROOT,
    input: options.input,
    encoding: 'utf8',
    timeout: 10000,
  });
}

function makeTempDir(prefix = 'cssvar-gate-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('CLI: --version, --help, --list-rules exit 0', () => {
  const v = runCli(['--version']);
  assert.equal(v.status, 0);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);

  const h = runCli(['--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /Usage:/);

  const r = runCli(['--list-rules']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /CV001/);
  assert.match(r.stdout, /CV008/);
});

test('CLI: exit codes 0 / 1 / 2 and --fail-on / --ignore-prefix / --known-var / -o', () => {
  const failRes = runCli(['examples/demo.css']);
  assert.equal(failRes.status, 1);
  assert.match(failRes.stdout, /CV001/);
  assert.match(failRes.stdout, /CV003/);

  const noneRes = runCli(['--fail-on', 'none', 'examples/demo.css']);
  assert.equal(noneRes.status, 0);

  const badFmt = runCli(['--format', 'xml', 'examples/demo.css']);
  assert.equal(badFmt.status, 2);
  assert.match(badFmt.stderr, /Invalid --format/);

  const badRule = runCli(['--ignore-rule', 'CV999', 'examples/demo.css']);
  assert.equal(badRule.status, 2);
  assert.match(badRule.stderr, /Unknown rule ID/);

  const missingPath = runCli(['nonexistent-file-12345.css']);
  assert.equal(missingPath.status, 2);
  assert.match(missingPath.stderr, /does not exist/);

  // Output to SARIF file via -o
  const tmp = makeTempDir();
  try {
    const outFile = path.join(tmp, 'report.sarif');
    const sarifRes = runCli(['--format', 'sarif', '--fail-on', 'none', '-o', outFile, 'examples/demo.css']);
    assert.equal(sarifRes.status, 0);
    const sarif = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].results.length, 7);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI: stdin mode (-) with --stdin-filename and --ignore-prefix / --known-var', () => {
  const css = `.btn { color: var(--tw-ring-color); background: var(--cms-bg); border-color: var(--real-miss); }\n`;
  const res = runCli(
    [
      '--format',
      'json',
      '--stdin-filename',
      'virtual.css',
      '--ignore-prefix',
      '--tw-',
      '--known-var',
      '--cms-bg',
      '-',
    ],
    { input: css }
  );
  assert.equal(res.status, 1);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].file, 'virtual.css');
  assert.equal(parsed.findings[0].variable, '--real-miss');
});

test('Malformed & empty inputs: never crash or hang on broken CSS/HTML/binary', () => {
  const res = analyzeSources([
    { file: 'empty.css', content: '' },
    { file: 'spaces.css', content: '   \n\t\r\n  ' },
    { file: 'unclosed-comment.css', content: ':root { --a: 1px; } /* never closed' },
    { file: 'unclosed-string.css', content: '.x { content: "unclosed; color: var(--a); }' },
    { file: 'braces.css', content: '}}} {{{ :root { --ok: 1px; } .y { gap: var(--ok); } }}}' },
    { file: 'broken.html', content: '<html><style>.a { color: var(--ok); <!-- unclosed' },
    { file: 'binary.css', content: '\u0000\u0001\ufffd\u0000:root{--bin:1px;}.b{top:var(--bin);}' },
  ]);
  assert.ok(res && Array.isArray(res.findings));
  assert.equal(res.summary.filesScanned, 7);
});

test('Structural limits (CV008): file size cap and deep nesting cap', () => {
  const bigCss = ':root { ' + '--a: 1px; '.repeat(30) + '}';
  const sizeRes = analyzeSources([{ file: 'big.css', content: bigCss }], { maxBytes: 100 });
  assert.equal(sizeRes.findings.length, 1);
  assert.equal(sizeRes.findings[0].ruleId, 'CV008');

  const deepCss = '.a { '.repeat(80) + '--x: 1px; color: var(--x);' + ' }'.repeat(80);
  const depthRes = analyzeSources([{ file: 'deep.css', content: deepCss }], { maxDepth: 64 });
  assert.ok(depthRes.findings.some((f) => f.ruleId === 'CV008'));
});

test('Large codebase performance: 2,000 definitions + 4,000 var() usages finishes in < 500ms', () => {
  const defs = [];
  const uses = [];
  for (let i = 0; i < 2000; i++) {
    defs.push(`  --token-${i}: ${i}px;`);
    uses.push(`.c-${i} { width: var(--token-${i}); height: var(--token-${i}); }`);
  }
  const largeCss = `:root {\n${defs.join('\n')}\n}\n${uses.join('\n')}\n`;
  const t0 = performance.now();
  const res = analyzeSources([{ file: 'large.css', content: largeCss }]);
  const elapsed = performance.now() - t0;

  assert.equal(res.findings.length, 0);
  assert.equal(res.summary.uniqueDefinitions, 2000);
  assert.equal(res.summary.uniqueUsages, 2000);
  assert.ok(elapsed < 500, `Expected < 500ms, got ${elapsed.toFixed(1)}ms`);
});

test('Turkish & Unicode custom properties and file paths work end-to-end', () => {
  const tmp = makeTempDir('cssvar-tr-');
  try {
    const subDir = path.join(tmp, 'örnek-tema');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(subDir, 'stiller.css'),
      `:root {
  --ana-renk-ışık: #0ea5e9;
  --gölge-çerçeve: 0 2px 6px rgba(0, 0, 0, 0.2);
  --색상-기본: #111111;
}
.kutu {
  color: var(--ana-renk-ısık);
  box-shadow: var(--gölge-çerçeve);
  background: var(--색상-기본);
}
`,
      'utf8'
    );

    const res = runCli(['--format', 'json', subDir], { cwd: tmp });
    assert.equal(res.status, 1);
    const parsed = JSON.parse(res.stdout);
    const cv001 = parsed.findings.filter((f) => f.ruleId === 'CV001');
    assert.equal(cv001.length, 1);
    assert.equal(cv001[0].variable, '--ana-renk-ısık');
    assert.match(cv001[0].message, /Did you mean '--ana-renk-ışık'\?/);
    assert.ok(cv001[0].file.includes('örnek-tema/stiller.css'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Framework edge cases: SCSS // comments vs url(https://...), Svelte, Astro, dynamic JS templates, nested var()', () => {
  const res = analyzeSources([
    {
      file: 'styles.scss',
      content: `:root {
  --bg-img: url(https://example.com/bg.png);
  --defined-c: #333;
}
// var(--commented-out-scss) should be ignored
.hero {
  background-image: var(--bg-img);
  color: var(--miss-a, var(--miss-b, var(--defined-c)));
}
`,
    },
    {
      file: 'Widget.svelte',
      content: `<script lang="ts">
  const shade = 500;
  const dyn = \`var(--step-\${shade})\`;
  const bad = \`var(--static-missing)\`;
</script>
<div style="--inline-gap: 8px; gap: var(--inline-gap)"></div>
<style lang="scss">
  // var(--ignored-in-svelte-scss)
  .w { color: var(--defined-c); }
</style>
`,
    },
    {
      file: 'Page.astro',
      content: `---
const title = "Hello";
---
<main style="color: var(--defined-c)">{title}</main>
<style>
  main { background-image: var(--bg-img); }
</style>
`,
    },
  ]);

  const ruleIds = res.findings.map((f) => `${f.ruleId}:${f.variable}`);
  assert.ok(!ruleIds.includes('CV001:--commented-out-scss'));
  assert.ok(!ruleIds.includes('CV001:--ignored-in-svelte-scss'));
  assert.ok(!res.findings.some((f) => f.ruleId === 'CV005'), 'Dynamic template var(--step-${shade}) must not trigger CV005');
  assert.ok(ruleIds.includes('CV001:--static-missing'));
  assert.ok(ruleIds.includes('CV002:--miss-a'));
  assert.ok(ruleIds.includes('CV002:--miss-b'));
  assert.equal(res.findings.length, 3);
});

test('Project directory scanner skips node_modules and .git by default', () => {
  const tmp = makeTempDir('cssvar-scan-');
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'app.css'), ':root { --ok: 1px; }\n.a { top: var(--ok); }\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'node_modules', 'pkg', 'bad.css'), '.x { color: var(--vendor-missing); }\n', 'utf8');

    const res = scanProject([tmp], { cwd: tmp });
    assert.equal(res.summary.filesScanned, 1);
    assert.equal(res.findings.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
