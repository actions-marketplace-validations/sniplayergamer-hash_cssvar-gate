import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSources } from '../src/index.mjs';

test('Responsive @media overrides and CSS nesting do NOT trigger false CV007', () => {
  const res = analyzeSources([
    {
      file: 'responsive.css',
      content: `:root {
  --pad: 12px;
}
@media (min-width: 768px) {
  :root {
    --pad: 24px;
  }
}
.card {
  --card-bg: #fff;
  &:hover {
    --card-bg: #f1f5f9;
  }
  padding: var(--pad);
  background: var(--card-bg);
}
`,
    },
  ]);
  assert.equal(res.findings.length, 0);
});

test('Duplicate custom property after nested block in SAME parent block DOES trigger CV007', () => {
  const res = analyzeSources([
    {
      file: 'nested-dup.css',
      content: `.card {
  --card-bg: #fff;
  &:hover {
    --card-bg: #f1f5f9;
  }
  --card-bg: #e2e8f0;
  background: var(--card-bg);
}
`,
    },
  ]);
  const cv007 = res.findings.filter((f) => f.ruleId === 'CV007');
  assert.equal(cv007.length, 1);
  assert.equal(cv007[0].line, 6);
});

test('data: URI with semicolons and colons inside url() does not break declarations', () => {
  const res = analyzeSources([
    {
      file: 'datauri.css',
      content: `:root {
  --icon: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>");
  --tint: #0ea5e9;
}
.icon {
  background-image: var(--icon);
  color: var(--tint);
}
`,
    },
  ]);
  assert.equal(res.findings.length, 0);
});

test('Vue :style and v-bind:style JS expressions resolve custom properties', () => {
  const res = analyzeSources([
    {
      file: 'tokens.css',
      content: ':root { --vue-brand: #10b981; }\n',
    },
    {
      file: 'Badge.vue',
      content: `<template>
  <span :style="{ color: 'var(--vue-brand)', '--vue-size': '14px' }">OK</span>
  <span v-bind:style="{ fontSize: 'var(--vue-size)', borderColor: 'var(--vue-missing)' }">Check</span>
</template>
`,
    },
  ]);
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].ruleId, 'CV001');
  assert.equal(res.findings[0].variable, '--vue-missing');
});

test('Cross-file cyclic custom property dependency (CV003) detected across separate CSS files', () => {
  const res = analyzeSources([
    { file: 'a.css', content: ':root { --alpha: var(--beta); }\n.a { color: var(--alpha); }\n' },
    { file: 'b.css', content: ':root { --beta: var(--alpha); }\n' },
  ]);
  const cv003 = res.findings.filter((f) => f.ruleId === 'CV003');
  assert.equal(cv003.length, 1);
  assert.match(cv003[0].message, /--alpha.*--beta.*--alpha/);
});

test('@media (prefers-color-scheme: dark) theme-parity drift (CV006) respects --no-themes', () => {
  const sources = [
    {
      file: 'media-theme.css',
      content: `:root { --bg: #fff; }
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #000;
    --dark-media-only: #222;
  }
}
body { background: var(--bg); border-color: var(--dark-media-only); }
`,
    },
  ];
  const res = analyzeSources(sources);
  const cv006 = res.findings.filter((f) => f.ruleId === 'CV006');
  assert.equal(cv006.length, 1);
  assert.equal(cv006[0].variable, '--dark-media-only');

  const noThemes = analyzeSources(sources, { checkThemes: false });
  assert.equal(noThemes.findings.length, 0);
});

test('JS setProperty defines custom property used by CSS without false CV001', () => {
  const res = analyzeSources([
    { file: 'init.ts', content: `document.documentElement.style.setProperty('--runtime-accent', '#f97316');\n` },
    { file: 'app.css', content: `.tag { color: var(--runtime-accent); }\n` },
  ]);
  assert.equal(res.findings.length, 0);
});

test('CSS escaped custom property identifier (--col\\:1) parses cleanly', () => {
  const res = analyzeSources([
    { file: 'escaped.css', content: ':root { --col\\:1: 100px; }\n.grid { width: var(--col\\:1); }\n' },
  ]);
  assert.equal(res.findings.length, 0);
});
