import os from "node:os";
import path from "node:path";

/**
 * Expands a leading `~` or `~/` / `~\` to the current user's home directory.
 */
export function expandHomePath(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Cross-platform POSIX path normalization, glob matching, glob-vs-glob intersection,
 * and RBAC containment helpers. Zero external dependencies.
 */

export function normalizePosixPath(input: string): string {
  let p = input.trim().replace(/\\/g, "/");
  p = p.replace(/\/+/g, "/");
  while (p.startsWith("./")) {
    p = p.slice(2);
  }
  p = p.replace(/^\/+/, "");
  if (p.length > 1 && p.endsWith("/")) {
    p = p.slice(0, -1);
  }
  return p;
}

export function normalizePaths(inputs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of inputs) {
    const norm = normalizePosixPath(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function hasGlobWildcard(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?");
}

function globToRegExp(pattern: string): RegExp {
  const pat = normalizePosixPath(pattern);
  let regex = "^";
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (ch === "*") {
      if (pat[i + 1] === "*") {
        if (pat[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex);
}

export function matchesGlob(filePath: string, pattern: string): boolean {
  const normFile = normalizePosixPath(filePath);
  const normPat = normalizePosixPath(pattern);
  if (!normPat) return false;
  if (normPat === "**") return true;
  return globToRegExp(normPat).test(normFile);
}

function segmentsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (a === "*" || b === "*") return true;

  const memo = new Map<number, boolean>();
  const lenA = a.length;
  const lenB = b.length;

  function dp(i: number, j: number): boolean {
    if (i === lenA && j === lenB) return true;
    const key = i * (lenB + 1) + j;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let res = false;
    const ca = i < lenA ? a[i] : "";
    const cb = j < lenB ? b[j] : "";

    if (ca === "*") {
      res = dp(i + 1, j) || (j < lenB && dp(i, j + 1));
    } else if (cb === "*") {
      res = dp(i, j + 1) || (i < lenA && dp(i + 1, j));
    } else if (i < lenA && j < lenB && (ca === "?" || cb === "?" || ca === cb)) {
      res = dp(i + 1, j + 1);
    }

    memo.set(key, res);
    return res;
  }

  return dp(0, 0);
}

export function globsOverlap(rawA: string, rawB: string): boolean {
  const a = normalizePosixPath(rawA);
  const b = normalizePosixPath(rawB);
  if (!a || !b) return false;
  if (a === b || a === "**" || b === "**") return true;

  if (!hasGlobWildcard(a) && !hasGlobWildcard(b)) {
    return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  }

  if (!hasGlobWildcard(a) && matchesGlob(a, b)) return true;
  if (!hasGlobWildcard(b) && matchesGlob(b, a)) return true;

  const segsA = a.split("/");
  const segsB = b.split("/");
  const memo = new Map<number, boolean>();

  function dp(i: number, j: number): boolean {
    if (i === segsA.length && j === segsB.length) return true;
    const key = i * (segsB.length + 1) + j;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let res = false;
    const sa = i < segsA.length ? segsA[i] : undefined;
    const sb = j < segsB.length ? segsB[j] : undefined;

    if (sa === "**") {
      res = dp(i + 1, j) || (j < segsB.length && dp(i, j + 1));
    } else if (sb === "**") {
      res = dp(i, j + 1) || (i < segsA.length && dp(i + 1, j));
    } else if (sa !== undefined && sb !== undefined && segmentsOverlap(sa, sb)) {
      res = dp(i + 1, j + 1);
    }

    memo.set(key, res);
    return res;
  }

  return dp(0, 0);
}

function segmentIsSubset(sub: string, sup: string): boolean {
  if (sup === "*" || sub === sup) return true;
  if (!hasGlobWildcard(sub)) {
    return globToRegExp(sup).test(sub);
  }
  if (sup.startsWith("*") && !sup.slice(1).includes("*") && !sup.slice(1).includes("?")) {
    return sub.endsWith(sup.slice(1));
  }
  if (sup.endsWith("*") && !sup.slice(0, -1).includes("*") && !sup.slice(0, -1).includes("?")) {
    return sub.startsWith(sup.slice(0, -1));
  }
  return false;
}

export function isPatternCoveredBy(scopePattern: string, allowedPattern: string): boolean {
  const scope = normalizePosixPath(scopePattern);
  const allowed = normalizePosixPath(allowedPattern);
  if (!scope || !allowed) return false;
  if (allowed === "**" || scope === allowed) return true;

  if (!hasGlobWildcard(scope)) {
    return matchesGlob(scope, allowed);
  }

  if (allowed.endsWith("/**")) {
    const prefix = allowed.slice(0, -3);
    if (scope === prefix || scope.startsWith(`${prefix}/`)) {
      return true;
    }
  }

  const sSegs = scope.split("/");
  const aSegs = allowed.split("/");
  if (sSegs.length === aSegs.length) {
    return sSegs.every((seg, idx) => segmentIsSubset(seg, aSegs[idx]));
  }
  return false;
}

export function isCoveredByAllowedPaths(targetPathOrGlob: string, allowedPaths: string[]): boolean {
  const norm = normalizePosixPath(targetPathOrGlob);
  return allowedPaths.some((allowed) => isPatternCoveredBy(norm, allowed));
}
