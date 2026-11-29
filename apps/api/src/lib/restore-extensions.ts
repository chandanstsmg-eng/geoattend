/**
 * Extensions a restore may leave out (audit: the restore check failed with `permission denied to create extension
 * "pg_stat_statements"` because managed hosts, Neon among them, preinstall monitoring extensions the verify login
 * may not create, and pg_restore --exit-on-error stopped there).
 *
 * Only extensions that hold no application data and that no application object depends on are skipped: query
 * statistics, buffer inspection and host-specific helpers. PostGIS (migration 001's optional `geog` column) and
 * anything not on this list are restored as before, so a missing essential extension still fails loudly.
 * RESTORE_SKIP_EXTENSIONS (comma-separated) adds names for an unusual host; every skip is logged.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

export const NON_ESSENTIAL_EXTENSIONS = ['pg_stat_statements', 'pg_buffercache', 'pg_stat_kcache', 'pg_wait_sampling', 'pg_qualstats', 'pg_prewarm', 'pg_repack', 'pg_hint_plan', 'neon', 'neon_utils'];

export function skippableExtensions(env: Record<string, string | undefined> = process.env) {
  const extra = (env.RESTORE_SKIP_EXTENSIONS ?? '').split(',').map((s) => s.trim()).filter((s) => /^[a-z0-9_]+$/.test(s));
  return new Set([...NON_ESSENTIAL_EXTENSIONS, ...extra]);
}

/**
 * Removes the skippable extensions (and their COMMENT entries) from a `pg_restore --list` table of contents.
 *   "2; 3079 16385 EXTENSION - pg_stat_statements"   "5038; 0 0 COMMENT - EXTENSION pg_stat_statements"
 */
export function filterRestoreList(list: string, skip: Set<string>) {
  const skipped = new Set<string>();
  const kept = list.split(/\r?\n/).filter((line) => {
    const m = /^\s*\d+;\s+\d+\s+\d+\s+(?:EXTENSION\s+-\s+|COMMENT\s+-\s+EXTENSION\s+)(\S+)/.exec(line);
    if (m && skip.has(m[1]!)) {
      skipped.add(m[1]!);
      return false;
    }
    return true;
  });
  return { list: kept.join('\n'), skipped: [...skipped].sort() };
}

/**
 * The pg_restore arguments that leave the skippable extensions out: `--use-list=<file>` written into `workDir`,
 * or nothing when the dump has none. Logs a note per skipped extension.
 */
export async function extensionSkipArgs(pgRestore: string, dumpPath: string, workDir: string, log: (line: string) => void = console.log): Promise<string[]> {
  const { stdout } = await promisify(execFile)(pgRestore, ['--list', dumpPath], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const { list, skipped } = filterRestoreList(stdout, skippableExtensions());
  if (!skipped.length) return [];
  for (const name of skipped) log(`  Note: extension ${name} is not restored (monitoring/host extension, no application data). Create it on the new server yourself if you want it.`);
  const file = path.join(workDir, `restore-list-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(file, list, { mode: 0o600 });
  return [`--use-list=${file}`];
}
