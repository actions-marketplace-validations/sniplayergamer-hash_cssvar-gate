import { RULES, SEVERITY_RANK } from './rules.mjs';

/**
 * Bounded Levenshtein distance for typo suggestions (fast early exit).
 */
export function levenshtein(a, b, maxDist = 3) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;

  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function suggestClosest(name, knownNames) {
  let best = null;
  let bestDist = 3; // threshold: distance <= 2
  const maxAllowed = Math.min(2, Math.max(1, Math.floor((name.length - 2) / 3)));

  let checked = 0;
  for (const candidate of knownNames) {
    if (++checked > 1500) break;
    const d = levenshtein(name, candidate, maxAllowed);
    if (d <= maxAllowed && d < bestDist) {
      bestDist = d;
      best = candidate;
      if (d === 1) break;
    }
  }
  return best;
}

function matchesPrefix(name, prefixes) {
  for (const p of prefixes) {
    if (p && name.startsWith(p)) return true;
  }
  return false;
}

/**
 * Analyze parsed file results across a project and emit CV001-CV008 findings.
 */
export function analyzeParsedFiles(parsedFiles, options = {}) {
  const ignoreRules = new Set((options.ignoreRules || []).map((r) => r.toUpperCase()));
  const ignorePrefixes = options.ignorePrefixes || [];
  const knownVars = new Set(options.knownVars || []);
  const checkUnused = options.checkUnused !== false;
  const checkThemes = options.checkThemes !== false;

  const suppressionsByFile = new Map();
  for (const pf of parsedFiles) {
    if (pf.suppressions && pf.suppressions.size > 0) {
      suppressionsByFile.set(pf.file, pf.suppressions);
    }
  }

  function isSuppressed(file, line, ruleId) {
    const fileMap = suppressionsByFile.get(file);
    if (!fileMap) return false;
    const entry = fileMap.get(line);
    if (!entry) return false;
    if (entry === '*') return true;
    return entry instanceof Set && entry.has(ruleId);
  }

  const findings = [];
  const emit = (ruleId, file, line, column, message, extra = {}) => {
    if (ignoreRules.has(ruleId)) return;
    if (isSuppressed(file, line, ruleId)) return;
    const rule = RULES[ruleId];
    findings.push({
      ruleId,
      severity: rule.severity,
      title: rule.title,
      file,
      line,
      column,
      message,
      ...extra,
    });
  };

  // All Map/Set structures — completely immune to prototype pollution (--__proto__, --constructor)
  const defsByName = new Map();
  const usagesByName = new Map();
  const blockPropSeen = new Map(); // blockId -> Map<propName, firstDef>
  const depGraph = new Map(); // propName -> Set<depPropName>

  const rootTokens = new Set();
  const explicitThemes = new Map(); // themeKey -> Map<propName, def>
  const overrideThemes = new Map(); // themeKey -> Map<propName, def>

  for (const pf of parsedFiles) {
    // CV008: Structural warnings
    for (const w of pf.structuralWarnings || []) {
      emit('CV008', w.file, w.line, w.column, w.message);
    }

    // CV005: Invalid var() syntax
    for (const err of pf.syntaxErrors || []) {
      emit('CV005', err.file, err.line, err.column, `${err.reason}: ${err.raw}`);
    }

    // Collect definitions & check CV007 (duplicate in same block)
    for (const def of pf.definitions || []) {
      if (!defsByName.has(def.name)) {
        defsByName.set(def.name, []);
      }
      defsByName.get(def.name).push(def);

      // Dependency edges for CV003
      if (def.deps && def.deps.length > 0) {
        if (!depGraph.has(def.name)) depGraph.set(def.name, new Set());
        const set = depGraph.get(def.name);
        for (const dep of def.deps) {
          set.add(dep);
        }
      }

      // CV007: Duplicate in same CSS block
      if (def.source === 'css') {
        if (!blockPropSeen.has(def.blockId)) {
          blockPropSeen.set(def.blockId, new Map());
        }
        const seen = blockPropSeen.get(def.blockId);
        if (seen.has(def.name)) {
          const prev = seen.get(def.name);
          emit(
            'CV007',
            def.file,
            def.line,
            def.column,
            `Duplicate custom property '${def.name}' in block '${def.selector}' (first declared at line ${prev.line}).`,
            { variable: def.name }
          );
        } else {
          seen.set(def.name, def);
        }
      }

      // Theme tracking for CV006
      if (def.isRoot || def.themeKind === 'root') {
        rootTokens.add(def.name);
      }
      if (def.themeKind === 'explicit' && def.themeKey) {
        if (!explicitThemes.has(def.themeKey)) explicitThemes.set(def.themeKey, new Map());
        if (!explicitThemes.get(def.themeKey).has(def.name)) {
          explicitThemes.get(def.themeKey).set(def.name, def);
        }
      } else if (def.themeKind === 'override' && def.themeKey) {
        if (!overrideThemes.has(def.themeKey)) overrideThemes.set(def.themeKey, new Map());
        if (!overrideThemes.get(def.themeKey).has(def.name)) {
          overrideThemes.get(def.themeKey).set(def.name, def);
        }
      }
    }

    // Collect usages
    for (const u of pf.usages || []) {
      if (!usagesByName.has(u.name)) {
        usagesByName.set(u.name, []);
      }
      usagesByName.get(u.name).push(u);
    }
  }

  const allDefinedNames = Array.from(defsByName.keys());

  // CV001 & CV002: Undefined var() references
  for (const [name, list] of usagesByName.entries()) {
    if (defsByName.has(name) || knownVars.has(name) || matchesPrefix(name, ignorePrefixes)) {
      continue;
    }
    const suggestion = suggestClosest(name, allDefinedNames);
    const hint = suggestion ? ` Did you mean '${suggestion}'?` : '';

    for (const u of list) {
      if (u.hasFallback) {
        emit(
          'CV002',
          u.file,
          u.line,
          u.column,
          `Undefined CSS custom property '${name}' (fallback will always be used).${hint}`,
          { variable: name, suggestion: suggestion || undefined }
        );
      } else {
        emit(
          'CV001',
          u.file,
          u.line,
          u.column,
          `Undefined CSS custom property '${name}' with no fallback.${hint}`,
          { variable: name, suggestion: suggestion || undefined }
        );
      }
    }
  }

  // CV003: Cyclic dependencies (iterative explicit-stack DFS, immune to call-stack overflow)
  const color = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = done
  const reportedCycles = new Set();

  for (const startNode of depGraph.keys()) {
    if (color.has(startNode)) continue;

    const pathStack = [startNode];
    const posInStack = new Map([[startNode, 0]]);
    const iterStack = [{ node: startNode, neighbors: Array.from(depGraph.get(startNode) || []), idx: 0 }];
    color.set(startNode, 1);

    while (iterStack.length > 0) {
      const frame = iterStack[iterStack.length - 1];
      if (frame.idx >= frame.neighbors.length) {
        iterStack.pop();
        pathStack.pop();
        posInStack.delete(frame.node);
        color.set(frame.node, 2);
        continue;
      }

      const next = frame.neighbors[frame.idx++];
      const state = color.get(next) || 0;

      if (state === 1) {
        const idx = posInStack.get(next);
        if (idx !== undefined) {
          const cycleNodes = pathStack.slice(idx);
          let minIdx = 0;
          for (let k = 1; k < cycleNodes.length; k++) {
            if (cycleNodes[k] < cycleNodes[minIdx]) minIdx = k;
          }
          const canonical = [...cycleNodes.slice(minIdx), ...cycleNodes.slice(0, minIdx)].join('->');
          if (!reportedCycles.has(canonical)) {
            reportedCycles.add(canonical);
            const anchorName = cycleNodes[minIdx];
            const anchorDef = (defsByName.get(anchorName) || [])[0];
            const displayCycle =
              cycleNodes.length > 10
                ? [...cycleNodes.slice(0, 5), '...', cycleNodes[cycleNodes.length - 1], next]
                : [...cycleNodes, next];
            const chain = displayCycle.join(' -> ');
            if (anchorDef) {
              emit(
                'CV003',
                anchorDef.file,
                anchorDef.line,
                anchorDef.column,
                `Cyclic CSS custom property dependency causes IACVT: ${chain}`,
                { variable: anchorName, cycle: displayCycle }
              );
            }
          }
        }
      } else if (state === 0 && depGraph.has(next)) {
        color.set(next, 1);
        posInStack.set(next, pathStack.length);
        pathStack.push(next);
        iterStack.push({ node: next, neighbors: Array.from(depGraph.get(next) || []), idx: 0 });
      }
    }
  }

  // CV004: Unused custom properties
  if (checkUnused) {
    for (const [name, defs] of defsByName.entries()) {
      if (usagesByName.has(name) || matchesPrefix(name, ignorePrefixes)) {
        continue;
      }
      const first = defs[0];
      emit(
        'CV004',
        first.file,
        first.line,
        first.column,
        `Unused CSS custom property '${name}' (defined in '${first.selector}', never referenced).`,
        { variable: name }
      );
    }
  }

  // CV006: Theme-parity drift
  if (checkThemes) {
    if (explicitThemes.size >= 2) {
      const themeKeys = Array.from(explicitThemes.keys()).sort();
      const unionTokens = new Map();
      for (const tk of themeKeys) {
        for (const [prop, def] of explicitThemes.get(tk).entries()) {
          if (!unionTokens.has(prop)) unionTokens.set(prop, { themeKey: tk, def });
        }
      }
      for (const [prop, sample] of unionTokens.entries()) {
        if (matchesPrefix(prop, ignorePrefixes)) continue;
        const missingIn = themeKeys.filter((tk) => !explicitThemes.get(tk).has(prop) && !rootTokens.has(prop));
        if (missingIn.length > 0) {
          emit(
            'CV006',
            sample.def.file,
            sample.def.line,
            sample.def.column,
            `Theme-parity drift: '${prop}' is defined in '${sample.themeKey}' but missing in ${missingIn.join(', ')} (and not in :root).`,
            { variable: prop, missingThemes: missingIn }
          );
        }
      }
    }

    if (rootTokens.size > 0 && overrideThemes.size > 0) {
      for (const [tk, propMap] of overrideThemes.entries()) {
        for (const [prop, def] of propMap.entries()) {
          if (matchesPrefix(prop, ignorePrefixes)) continue;
          if (!rootTokens.has(prop)) {
            emit(
              'CV006',
              def.file,
              def.line,
              def.column,
              `Theme-parity drift: '${prop}' is defined in override theme '${tk}' without a default definition in :root.`,
              { variable: prop, theme: tk }
            );
          }
        }
      }
    }
  }

  findings.sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    return a.ruleId.localeCompare(b.ruleId);
  });

  const summary = {
    filesScanned: parsedFiles.length,
    uniqueDefinitions: defsByName.size,
    uniqueUsages: usagesByName.size,
    totalFindings: findings.length,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  return { findings, summary };
}

export function shouldFail(findings, failOn = 'error') {
  if (failOn === 'none') return false;
  const threshold = Object.prototype.hasOwnProperty.call(SEVERITY_RANK, failOn)
    ? SEVERITY_RANK[failOn]
    : SEVERITY_RANK.error;
  return findings.some((f) => {
    const rank = Object.prototype.hasOwnProperty.call(SEVERITY_RANK, f.severity)
      ? SEVERITY_RANK[f.severity]
      : 0;
    return rank >= threshold;
  });
}
