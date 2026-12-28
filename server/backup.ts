import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { QuizDatabase } from './db.ts';
import type { SupabaseQuizDatabase } from './supabaseDb.ts';
import { getQuestionBanksDir } from './questionBank.ts';
import { log } from './logger.ts';

export type BackupDatabase = QuizDatabase | SupabaseQuizDatabase;

function isSupabaseDriver(db: BackupDatabase): boolean {
  return db.dbPath.startsWith('supabase://');
}

export function defaultBackupDir(db: BackupDatabase): string {
  const custom = process.env.BACKUP_DIR?.trim();
  if (custom) return path.resolve(process.cwd(), custom);
  if (isSupabaseDriver(db)) {
    return path.resolve(process.cwd(), 'data', 'backups');
  }
  return path.join(path.dirname(db.dbPath), 'backups');
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function sanitizedPgEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.PGPASSWORD;
  return env;
}

/**
 * Writes a complete, restorable snapshot:
 *   SQLite:   <dir>/<timestamp>/agentix.sqlite          (online copy)
 *   Supabase: <dir>/<timestamp>/agentix.sql (pg_dump) OR backup-meta.json
 *   Both:     <dir>/<timestamp>/question-banks/*.json   (answer keys)
 */
export async function createBackup(db: BackupDatabase, dir: string): Promise<string> {
  const target = path.join(dir, `backup-${stamp()}`);
  await fs.promises.mkdir(target, { recursive: true });

  if (isSupabaseDriver(db)) {
    const databaseUrl = process.env.DATABASE_URL?.trim() || '';
    const dumpPath = path.join(target, 'agentix.sql');
    const metaPath = path.join(target, 'backup-meta.json');
    let dumped = false;

    if (databaseUrl) {
      try {
        execFileSync('pg_dump', [databaseUrl, '-f', dumpPath], {
          env: sanitizedPgEnv(),
          stdio: 'pipe',
        });
        dumped = true;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = rawMsg
          .replace(databaseUrl, '[REDACTED_DATABASE_URL]')
          .replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_DATABASE_URL]');
        log.warn('pg_dump unavailable or failed, writing backup metadata JSON only', { error: safeMsg });
      }
    } else {
      log.warn('DATABASE_URL not set; writing Supabase backup metadata JSON only (set DATABASE_URL for pg_dump)');
    }

    if (!dumped) {
      const meta = {
        backedUpAt: new Date().toISOString(),
        source: 'supabase',
        dumpCreated: false,
        note: 'Set DATABASE_URL with pg_dump installed, or use Supabase platform backups for full database dumps.',
      };
      await fs.promises.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');
    }
  } else {
    await Promise.resolve((db as QuizDatabase).backupTo(path.join(target, 'agentix.sqlite')));
  }

  const banksDir = getQuestionBanksDir();
  const banksTarget = path.join(target, 'question-banks');
  await fs.promises.mkdir(banksTarget, { recursive: true });
  if (fs.existsSync(banksDir)) {
    const entries = await fs.promises.readdir(banksDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
        await fs.promises.copyFile(path.join(banksDir, entry.name), path.join(banksTarget, entry.name));
      }
    }
  }
  return target;
}

/** Keep only the newest `keep` automatic backups (directories named backup-*). */
export function pruneBackups(dir: string, keep: number): number {
  if (!fs.existsSync(dir)) return 0;
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith('backup-'))
    .map((e) => e.name)
    .sort(); // ISO timestamps sort chronologically
  const excess = entries.slice(0, Math.max(0, entries.length - keep));
  for (const name of excess) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  return excess.length;
}

export function startBackupScheduler(
  db: BackupDatabase,
  opts: { dir: string; intervalHours: number; keep: number }
): () => void {
  const run = async () => {
    try {
      const where = await createBackup(db, opts.dir);
      const removed = pruneBackups(opts.dir, opts.keep);
      log.info('backup complete', { path: where, prunedOld: removed });
    } catch (err) {
      log.error('backup failed', err);
    }
  };
  const timer = setInterval(() => void run(), opts.intervalHours * 60 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  // Also take one snapshot shortly after boot so a fresh deployment is protected immediately.
  const first = setTimeout(() => void run(), 15_000);
  if (typeof first.unref === 'function') first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
