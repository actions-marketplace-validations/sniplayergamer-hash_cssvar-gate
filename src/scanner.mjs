import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_EXTENSIONS = new Set([
  '.css',
  '.scss',
  '.pcss',
  '.postcss',
  '.less',
  '.sss',
  '.html',
  '.htm',
  '.vue',
  '.svelte',
  '.astro',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
]);

export const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  'coverage',
  '.cache',
  'vendor',
  '.venv',
  'venv',
]);

/**
 * Recursively collect supported files from target paths with symlink-cycle protection.
 */
export function collectTargetFiles(targets, options = {}) {
  const extensions = options.extensions || DEFAULT_EXTENSIONS;
  const ignoreDirs = options.ignoreDirs || DEFAULT_IGNORE_DIRS;
  const cwd = options.cwd || process.cwd();

  const files = [];
  const visitedDirs = new Set();
  const seenFiles = new Set();

  function walk(absPath) {
    let stat;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      return;
    }

    let realPath;
    try {
      realPath = fs.realpathSync(absPath);
    } catch {
      return; // broken symlink
    }

    const targetStat = stat.isSymbolicLink() ? fs.statSync(realPath) : stat;

    if (targetStat.isDirectory()) {
      if (visitedDirs.has(realPath)) return; // prevent symlink loops
      visitedDirs.add(realPath);

      let entries;
      try {
        entries = fs.readdirSync(absPath, { withFileTypes: true });
      } catch {
        return;
      }

      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory() && ignoreDirs.has(entry.name)) continue;
        walk(path.join(absPath, entry.name));
      }
      return;
    }

    if (targetStat.isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      if (!extensions.has(ext)) return;
      if (seenFiles.has(realPath)) return;
      seenFiles.add(realPath);
      files.push({
        absPath,
        relPath: path.relative(cwd, absPath).split(path.sep).join('/') || path.basename(absPath),
      });
    }
  }

  for (const t of targets) {
    const abs = path.resolve(cwd, t);
    if (!fs.existsSync(abs)) {
      throw new Error(`Target path does not exist: ${t}`);
    }
    const st = fs.statSync(abs);
    if (st.isFile()) {
      const realPath = fs.realpathSync(abs);
      if (!seenFiles.has(realPath)) {
        seenFiles.add(realPath);
        files.push({
          absPath: abs,
          relPath: path.relative(cwd, abs).split(path.sep).join('/') || path.basename(abs),
        });
      }
    } else {
      walk(abs);
    }
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}
