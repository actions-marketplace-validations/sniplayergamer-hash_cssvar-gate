# cssvar-gate

**Zero-dependency Node.js 18+ static analyzer, cyclic IACVT detector, theme-parity checker, and SARIF 2.1.0 CI gate for CSS Custom Properties (`--*` / `var()`).**

`cssvar-gate` scans CSS, SCSS, PostCSS, LESS, HTML, Vue, Svelte, Astro, and JS/TS/JSX/TSX files in a single linear-time pass to catch broken `var(--*)` references, silent circular dependencies (Invalid At Computed-Value Time), orphan dark-mode tokens, unused variables, and duplicate block declarations before they ship to production.

## Quick Start

Run directly from GitHub with Node.js 18+ (zero install, zero runtime dependencies):

```bash
npx github:sniplayergamer-hash/cssvar-gate ./src
```

Or scan a single stylesheet / pipe from stdin:

```bash
npx github:sniplayergamer-hash/cssvar-gate examples/demo.css
cat styles.css | npx github:sniplayergamer-hash/cssvar-gate -
```

Or clone locally:

```bash
git clone https://github.com/sniplayergamer-hash/cssvar-gate.git
cd cssvar-gate
node bin/cssvar-gate.mjs examples/demo.css
```

## Verified Example Output

Running `node bin/cssvar-gate.mjs examples/demo.css` produces:

```text
examples/demo.css:2:3 [WARNING] CV004: Unused CSS custom property '--brand-primary' (defined in ':root', never referenced).
examples/demo.css:3:3 [WARNING] CV004: Unused CSS custom property '--surface-bg' (defined in ':root', never referenced).
examples/demo.css:5:3 [WARNING] CV004: Unused CSS custom property '--unused-legacy-shadow' (defined in ':root', never referenced).
examples/demo.css:6:3 [ERROR] CV003: Cyclic CSS custom property dependency causes IACVT: --cycle-a -> --cycle-b -> --cycle-a
examples/demo.css:13:3 [WARNING] CV006: Theme-parity drift: '--dark-only-border' is defined in override theme 'class:dark' without a default definition in :root.
examples/demo.css:17:15 [ERROR] CV001: Undefined CSS custom property '--brand-primry' with no fallback. Did you mean '--brand-primary'?
examples/demo.css:21:12 [WARNING] CV002: Undefined CSS custom property '--missing-ring' (fallback will always be used).

Summary: 7 findings (2 errors, 5 warnings) across 1 files (7 definitions, 6 references).
```

## Rules (`CV001`–`CV008`)

| Rule | Severity | What It Catches |
| --- | --- | --- |
| `CV001` | `error` | Undefined `var(--name)` with no fallback (+ Levenshtein typo suggestion) |
| `CV002` | `warning` | Undefined `var(--name, fallback)` where the fallback is always used (+ typo suggestion) |
| `CV003` | `error` | Cyclic custom property dependency (`--a -> --b -> --a`) causing [MDN IACVT](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/var) |
| `CV004` | `warning` | Unused custom property defined in stylesheets but never referenced (`--no-unused` to disable) |
| `CV005` | `error` | Invalid `var()` syntax (empty `var()`, missing `--`, unclosed parenthesis); valid MDN empty fallbacks like `var(--a,)` are allowed |
| `CV006` | `warning` | Theme-parity drift: orphan token in `.dark`, `[data-theme="..."]`, or `@media (prefers-color-scheme: dark)` missing from `:root` or sibling themes (`--no-themes` to disable) |
| `CV007` | `warning` | Duplicate custom property declared twice inside the same selector block |
| `CV008` | `warning` | Structural safety cap exceeded (default 5 MiB file size or 64 nested blocks) |

## CLI Options & Output Formats

```text
-f, --format <fmt>        text | json | sarif | github | md (default: text)
    --fail-on <level>     error | warning | info | none (default: error)
    --ignore-rule <id>    Ignore rule ID(s), e.g. --ignore-rule CV004,CV006
    --ignore-prefix <p>   Ignore external prefixes, e.g. --ignore-prefix --tw-,--radix-
    --known-var <name>    Mark runtime-injected token as known, e.g. --known-var --cms-bg
    --no-unused           Disable CV004 unused token warnings
    --no-themes           Disable CV006 theme-parity drift checks
    --max-bytes <n>       Maximum file size in bytes (default: 5242880)
    --stdin-filename <f>  Virtual filename for stdin mode (default: stdin.css)
-o, --output <file>       Write formatted report to a file
    --list-rules          Print all built-in rules (CV001–CV008)
```

Exit codes: `0` (passed), `1` (findings matched `--fail-on`), `2` (usage or I/O error).

### Inline Suppressions

Suppress a specific rule on the next line (or same line) in CSS, JS/TS, or HTML/Vue/Svelte comments:

```css
/* cssvar-gate-disable-next-line CV001 */
.banner { color: var(--cms-runtime-color); }
```

## GitHub Action Usage

`cssvar-gate` ships as a zero-install composite GitHub Action with native `github` annotations and `sarif` (2.1.0) output for GitHub Code Scanning:

```yaml
- uses: sniplayergamer-hash/cssvar-gate@main
  with:
    path: src
    format: sarif
    fail-on: error
    ignore-prefixes: '--tw-,--radix-'
    output: cssvar-gate.sarif
```

## Programmatic ESM API

```js
import { scanProject, analyzeSources, formatResult } from './src/index.mjs';

const result = scanProject(['./src'], {
  ignorePrefixes: ['--tw-'],
  checkUnused: true,
});

console.log(formatResult(result, 'json'));
```

## Comparison with Existing Tools

| Capability | `cssvar-gate` | [stylelint-value-no-unknown-custom-properties](https://github.com/csstools/stylelint-value-no-unknown-custom-properties) | [postcss-custom-properties](https://github.com/postcss/postcss-custom-properties) |
| --- | --- | --- | --- |
| Primary purpose | Cross-file static audit & CI gate | Stylelint rule for unknown variables | Build-time CSS fallback transform |
| Runtime dependencies | **0** (Node.js 18+ stdlib only) | Requires Stylelint >= 16 + PostCSS | Requires PostCSS |
| Multi-framework scan (`.tsx`, `.vue` `:style`, `.svelte`, `.astro`, JS `setProperty`) | Yes | CSS stylesheets only (manual `importFrom`) | CSS only (`:root` / `html`) |
| Cyclic IACVT dependency graph (`CV003`) | Yes (cross-file, iterative DFS) | No | No |
| Theme-parity drift (`.dark`, `[data-theme]`, `prefers-color-scheme`) | Yes (`CV006`) | No | No |
| Levenshtein typo suggestions | Yes | No | No |
| SARIF 2.1.0 + GitHub Action built in | Yes | No | No |

## Security & Robustness

- **Linear-time O(n) scanning**: Hand-written state-machine tokenizers for CSS, HTML/Vue/Svelte/Astro, and JS/TS — zero catastrophic-backtracking regexes (100 KB `@media` stress payload completes in ~22 ms).
- **Stack-overflow & recursion guards**: Iterative explicit-stack DFS for `CV003` (handles 12,000-node cyclic chains without call-stack overflow), bounded `var()` nesting (`MAX_VAR_DEPTH = 32`), and configurable file-size/block-depth limits (`CV008`).
- **Prototype-pollution immunity**: All internal symbol tables use `Map`, `Set`, and `Object.create(null)` so tokens like `--__proto__`, `--constructor`, or `--toString` are handled safely.
- **Safe directory traversal & output escaping**: Symlink-loop protection via `fs.realpathSync`, percent-escaped GitHub Actions workflow commands, ANSI-stripped Markdown cells, and `env:`-bound Action inputs.

## When to Use — and When NOT to Use

**Use `cssvar-gate` when:**
- You maintain a design system, multi-theme app (light/dark/high-contrast), or multi-framework frontend (React/Vue/Svelte/Astro) and want a zero-dependency CI gate for broken tokens, circular `var()` chains, or theme drift.
- You want SARIF 2.1.0 results in GitHub Code Scanning without adding Stylelint/PostCSS to your dependency tree.

**Do NOT use `cssvar-gate` when:**
- You need a full general-purpose CSS linter (property ordering, selector specificity, vendor prefixes) — use Stylelint for that.
- Most of your CSS custom properties are generated dynamically at runtime from external databases or computed JS expressions (`--step-${i}`) — static analysis cannot see runtime-only tokens unless you pass `--ignore-prefix` or `--known-var`.

## License

MIT — see [LICENSE](LICENSE).
