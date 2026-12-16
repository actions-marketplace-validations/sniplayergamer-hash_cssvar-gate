export const RULES = Object.freeze({
  CV001: Object.freeze({
    id: 'CV001',
    severity: 'error',
    title: 'Undefined CSS custom property (no fallback)',
    description:
      'References a CSS custom property via var(--name) that is never defined in scanned files and provides no fallback value, causing the declaration to become invalid at computed-value time (IACVT).',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/var',
  }),
  CV002: Object.freeze({
    id: 'CV002',
    severity: 'warning',
    title: 'Undefined CSS custom property (with fallback)',
    description:
      'References a CSS custom property via var(--name, fallback) that is never defined in scanned files. The fallback will always be used, which often indicates a typo or deleted design token.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/var',
  }),
  CV003: Object.freeze({
    id: 'CV003',
    severity: 'error',
    title: 'Cyclic CSS custom property dependency (IACVT)',
    description:
      'A custom property depends on itself directly or through a chain of var() calls. Per the CSS Custom Properties specification, cyclic variables become invalid at computed-value time.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/var',
  }),
  CV004: Object.freeze({
    id: 'CV004',
    severity: 'warning',
    title: 'Unused CSS custom property',
    description:
      'A CSS custom property is defined in stylesheets but never referenced by var() or getPropertyValue() in any scanned file.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Using_CSS_custom_properties',
  }),
  CV005: Object.freeze({
    id: 'CV005',
    severity: 'error',
    title: 'Invalid var() syntax',
    description:
      'Malformed var() expression such as empty var(), missing -- prefix, unclosed parenthesis, or illegal custom property identifier.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/var',
  }),
  CV006: Object.freeze({
    id: 'CV006',
    severity: 'warning',
    title: 'Theme-parity token drift',
    description:
      'A custom property is defined in one theme block (e.g. .dark or [data-theme="dark"]) without a matching definition in the default root or sibling theme blocks.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Using_CSS_custom_properties',
  }),
  CV007: Object.freeze({
    id: 'CV007',
    severity: 'warning',
    title: 'Duplicate custom property in same declaration block',
    description:
      'The same CSS custom property is declared more than once inside the same selector block, silently shadowing the earlier value.',
    helpUri: 'https://developer.mozilla.org/en-US/docs/Web/CSS/Using_CSS_custom_properties',
  }),
  CV008: Object.freeze({
    id: 'CV008',
    severity: 'warning',
    title: 'Structural limit exceeded',
    description:
      'File exceeds the configured byte size or block nesting depth limit; analysis was safely bounded to prevent resource exhaustion.',
    helpUri: 'https://github.com/sniplayergamer-hash/cssvar-gate',
  }),
});

export const SEVERITY_RANK = Object.freeze({
  info: 1,
  warning: 2,
  error: 3,
});

export function isValidRuleId(id) {
  return Object.prototype.hasOwnProperty.call(RULES, id);
}
