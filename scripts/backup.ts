/**
 * Manual backup:  npm run backup
 * Branches on DB_DRIVER (supabase -> SupabaseQuizDatabase, sqlite -> QuizDatabase).
 */
import { createBackup, defaultBackupDir, pruneBackups, type BackupDatabase } from '../server/backup.ts';
import { config } from '../server/config.ts';

async function openBackupDb(): Promise<BackupDatabase> {
  if (config.dbDriver === 'supabase') {
    const { SupabaseQuizDatabase } = await import('../server/supabaseDb.ts');
    return new SupabaseQuizDatabase();
  }
  const { QuizDatabase } = await import('../server/db.ts');
  return new QuizDatabase();
}

const db = await openBackupDb();
try {
  const dir = defaultBackupDir(db);
  const where = await createBackup(db, dir);
  const removed = pruneBackups(dir, config.backup.keep);
  console.log(`Backup written to ${where}`);
  if (removed > 0) console.log(`Pruned ${removed} old backup(s).`);
} finally {
  await Promise.resolve(db.close());
}
