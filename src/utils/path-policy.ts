import { realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Path allow-list for every tool argument that names a file to read or write.
 *
 * Allowed roots come from ILLUSTRATOR_MCP_ALLOWED_DIRS (colon-separated absolute paths, `~` expanded).
 * When it is unset, the defaults are ~/Documents, ~/Desktop, ~/Downloads and ~/Pictures.
 *
 * A path is canonicalised before the check (path.resolve removes `..`; realpath of the path, or of
 * its nearest existing parent for a new file, removes symlinks) and the canonical path is what the
 * caller must hand to Illustrator, so a `..` or a symlink cannot point outside a root after the check.
 *
 * The server's own temp-file transport (params/script/result files in os.tmpdir()) does not go
 * through this policy and is deliberately NOT an allowed root.
 */

export const ALLOWED_DIRS_ENV = 'ILLUSTRATOR_MCP_ALLOWED_DIRS';

const DEFAULT_HOME_DIRS = ['Documents', 'Desktop', 'Downloads', 'Pictures'];

export interface PathPolicyOptions {
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

function expandTilde(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/** realpath (canonical case on macOS) or null when the path does not exist / cannot be read */
function tryRealpath(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * Canonical form of an absolute path: realpath of the longest existing prefix, plus the
 * remaining (not yet existing) segments. Returns null if nothing on the way up resolves.
 */
export function canonicalizePath(absPath: string): string | null {
  let current = path.resolve(absPath);
  const rest: string[] = [];
  for (;;) {
    const real = tryRealpath(current);
    if (real !== null) return rest.length ? path.join(real, ...rest.reverse()) : real;
    const parent = path.dirname(current);
    if (parent === current) return null;
    rest.push(path.basename(current));
    current = parent;
  }
}

/** The allowed roots, canonicalised. An empty list means nothing is allowed (fail closed). */
export function getAllowedRoots(options: PathPolicyOptions = {}): string[] {
  const env = options.env ?? process.env;
  const home = options.homedir ?? os.homedir();
  const raw = env[ALLOWED_DIRS_ENV];
  const entries =
    raw !== undefined && raw.trim() !== ''
      ? raw.split(':').map((s) => s.trim()).filter(Boolean)
      : DEFAULT_HOME_DIRS.map((d) => path.join(home, d));

  const roots: string[] = [];
  for (const entry of entries) {
    const expanded = expandTilde(entry, home);
    // Relative entries would depend on the server's working directory: ignore them
    if (!path.isAbsolute(expanded)) continue;
    const canonical = canonicalizePath(expanded) ?? path.resolve(expanded);
    if (!roots.includes(canonical)) roots.push(canonical);
  }
  return roots;
}

function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export type PathPolicyResult = { path: string; error?: undefined } | { error: string; path?: undefined };

/**
 * Check a user-supplied file path against the allow-list.
 * On success returns the canonical path, which the caller must use instead of the input.
 */
export function checkAllowedPath(inputPath: string, paramName: string, options: PathPolicyOptions = {}): PathPolicyResult {
  if (typeof inputPath !== 'string' || inputPath === '') {
    return { error: `${paramName} must be a non-empty absolute path` };
  }
  if (inputPath.includes('\0')) {
    return { error: `${paramName} contains a NUL character` };
  }
  if (!path.isAbsolute(inputPath)) {
    return { error: `${paramName} must be an absolute path: ${inputPath}` };
  }
  const roots = getAllowedRoots(options);
  const canonical = canonicalizePath(inputPath);
  if (canonical !== null && roots.some((root) => isInside(canonical, root))) {
    return { path: canonical };
  }
  const rootList = roots.length ? roots.join(', ') : '(none)';
  return {
    error:
      `${paramName} is outside the folders this server may access: ${inputPath}. ` +
      `Allowed folders: ${rootList}. ` +
      `Use a path inside one of them, or ask the user to set ${ALLOWED_DIRS_ENV} ` +
      '(colon-separated absolute paths) in the MCP server config to allow another folder.',
  };
}
