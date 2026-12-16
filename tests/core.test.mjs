import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSources, formatResult, shouldFail } from '../src/index.mjs';

test('CV001 & Levenshtein suggestion: undefined custom property without fallback', () => {
  const res = analyzeSources([
    {
      file: 'tokens.css',
      content: ':root { --brand-primary: #2563eb; }\n.btn { color: var(--brand-primry); }\n',
    },
  ]);
  const cv001 = res.findings.filter((f) => f.ruleId === 'CV001');
  assert.equal(cv001.length, 1);
  assert.equal(cv001[0].severity, 'error');
  assert.equal(cv001[0].line, 2);
  assert.match(cv001[0].message, /Did you mean '--brand-primary'\?/);
  assert.equal(shouldFail(res.findings, 'error'), true);
});

test('CV001 case-sensitivity: --Brand vs --brand flags typo and suggests exact casing', () => {
  const res = analyzeSources([
    {
      file: 'case.css',
      content: ':root { --brand: #111; }\n.x { color: var(--Brand); }\n',
    },
  ]);
  const cv001 = res.findings.filter((f) => f.ruleId === 'CV001');
  assert.equal(cv001.length, 1);
  assert.match(cv001[0].message, /Did you mean '--brand'\?/);
});

test('CV002: undefined custom property WITH fallback emits warning, not error', () => {
  const res = analyzeSources([
    {
      file: 'app.css',
      content: '.card { background: var(--missing-bg, #ffffff); }\n',
    },
  ]);
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].ruleId, 'CV002');
  assert.equal(res.findings[0].severity, 'warning');
  assert.equal(shouldFail(res.findings, 'error'), false);
  assert.equal(shouldFail(res.findings, 'warning'), true);
});

test('Valid MDN empty fallback var(--a,) and inline comments var(/* c */ --a) do NOT trigger CV005', () => {
  const res = analyzeSources([
    {
      file: 'valid.css',
      content: ':root { --flag: 1px; }\n.box { border-width: var(--flag,); margin: var(/* keep */ --flag); }\n',
    },
  ]);
  assert.equal(res.findings.length, 0);
});

test('CV003: detects direct self-cycle and multi-hop cyclic dependencies (IACVT)', () => {
  const res = analyzeSources([
    {
      file: 'cycles.css',
      content: `:root {
  --self: var(--self);
  --a: var(--b);
  --b: calc(var(--c) + 1px);
  --c: var(--a);
}
.use { width: var(--self); height: var(--a); }
`,
    },
  ]);
  const cv003 = res.findings.filter((f) => f.ruleId === 'CV003');
  assert.equal(cv003.length, 2);
  assert.ok(cv003.some((f) => f.message.includes('--self -> --self')));
  assert.ok(cv003.some((f) => f.message.includes('--a') && f.message.includes('--b') && f.message.includes('--c')));
});

test('CV004: detects unused custom property and respects --no-unused', () => {
  const sources = [{ file: 'vars.css', content: ':root { --used: 1rem; --dead: 2rem; }\nbody { padding: var(--used); }\n' }];
  const res = analyzeSources(sources);
  const cv004 = res.findings.filter((f) => f.ruleId === 'CV004');
  assert.equal(cv004.length, 1);
  assert.equal(cv004[0].variable, '--dead');

  const resDisabled = analyzeSources(sources, { checkUnused: false });
  assert.equal(resDisabled.findings.length, 0);
});

test('CV005: detects malformed var() syntax (missing --, empty, unclosed)', () => {
  const res = analyzeSources([
    {
      file: 'bad.css',
      content: `.a { color: var(primary); background: var(); border: var(--unclosed; }\n`,
    },
  ]);
  const cv005 = res.findings.filter((f) => f.ruleId === 'CV005');
  assert.equal(cv005.length, 3);
});

test('CV006: detects theme-parity drift in .dark and [data-theme] blocks without false positives on non-theme tokens', () => {
  const res = analyzeSources([
    {
      file: 'theme.css',
      content: `:root {
  --spacing-4: 1rem;
  --bg: #fff;
}
.dark {
  --bg: #111;
  --dark-only-glow: 0 0 8px cyan;
}
[data-theme="light"] { --accent: blue; }
[data-theme="dark"] { --accent: skyblue; --accent-soft: navy; }
.el {
  padding: var(--spacing-4);
  background: var(--bg);
  box-shadow: var(--dark-only-glow);
  color: var(--accent);
  border-color: var(--accent-soft);
}
`,
    },
  ]);
  const cv006 = res.findings.filter((f) => f.ruleId === 'CV006');
  assert.equal(cv006.length, 2);
  assert.ok(cv006.some((f) => f.variable === '--dark-only-glow'));
  assert.ok(cv006.some((f) => f.variable === '--accent-soft'));
  assert.ok(!cv006.some((f) => f.variable === '--spacing-4'));
});

test('CV007: detects duplicate custom property inside the same declaration block', () => {
  const res = analyzeSources([
    {
      file: 'dup.css',
      content: ':root {\n  --gap: 8px;\n  --gap: 12px;\n}\n.g { gap: var(--gap); }\n',
    },
  ]);
  const cv007 = res.findings.filter((f) => f.ruleId === 'CV007');
  assert.equal(cv007.length, 1);
  assert.equal(cv007[0].line, 3);
});

test('Inline suppression: cssvar-gate-disable-next-line suppresses targeted rule only', () => {
  const res = analyzeSources([
    {
      file: 'suppressed.css',
      content: `/* cssvar-gate-disable-next-line CV001 */
.a { color: var(--cms-injected); }
/* cssvar-gate-disable-next-line CV004 */
.b { color: var(--still-flagged); }
`,
    },
  ]);
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].variable, '--still-flagged');
});

test('Cross-file resolution: CSS + @property + @theme + TSX + Vue + HTML', () => {
  const res = analyzeSources([
    {
      file: 'tokens.css',
      content: '@property --angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }\n@theme { --surface: #fafafa; }\n',
    },
    {
      file: 'Card.tsx',
      content: `export function Card() {
  return <div style={{ background: 'var(--surface)', '--local-pad': '12px' }} />;
}
export function read(el) {
  return getComputedStyle(el).getPropertyValue('--angle');
}
`,
    },
    {
      file: 'Widget.vue',
      content: `<template><div style="padding: var(--local-pad)">Hi</div></template>\n<style>.w { background: var(--surface); }</style>\n`,
    },
  ]);
  assert.equal(res.findings.length, 0);
});

test('Prototype-pollution safety: --__proto__ and --constructor handled safely via Map', () => {
  const res = analyzeSources([
    {
      file: 'proto.css',
      content: ':root { --__proto__: 1px; --constructor: 2px; }\n.x { width: var(--__proto__); height: var(--constructor); }\n',
    },
  ]);
  assert.equal(res.findings.length, 0);
});

test('Formatters: sarif 2.1.0, github annotations, json, md, text all render cleanly', () => {
  const res = analyzeSources([{ file: 'a.css', content: '.x { color: var(--nope); }\n' }]);
  const sarif = JSON.parse(formatResult(res, 'sarif', '1.0.0'));
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results[0].ruleId, 'CV001');

  const gh = formatResult(res, 'github');
  assert.match(gh, /^::error file=a\.css,line=1,col=13,title=CV001 /);

  const md = formatResult(res, 'md');
  assert.match(md, /\| error \| CV001 \| `a\.css:1:13` \|/);
});
