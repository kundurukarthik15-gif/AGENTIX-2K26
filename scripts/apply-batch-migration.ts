import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(process.cwd(), '.env'), quiet: true });

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env');
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  console.log('Adding batch_id column to participants table...');

  // Add the batch_id column
  const { error: alterError } = await sb.rpc('exec_sql', {
    sql: `ALTER TABLE participants ADD COLUMN IF NOT EXISTS batch_id TEXT NOT NULL DEFAULT 'batch_1';`
  });

  if (alterError) {
    // rpc exec_sql might not be enabled, try direct approach
    console.log('rpc exec_sql not available, trying direct column add via insert...');
    
    // Try adding column by inserting a row with batch_id - this won't work if column doesn't exist
    // Let's just try a direct SQL query via supabase
    const { error: queryError } = await sb.from('participants').select('batch_id').limit(1);
    
    if (queryError && queryError.message.includes('batch_id')) {
      console.error('batch_id column does not exist in participants table.');
      console.error('\nPlease run this SQL in your Supabase SQL Editor:');
      console.error('---');
      console.error(`ALTER TABLE participants ADD COLUMN IF NOT EXISTS batch_id TEXT NOT NULL DEFAULT 'batch_1';`);
      console.error(`CREATE INDEX IF NOT EXISTS idx_participants_batch_id ON participants(batch_id);`);
      console.error(`UPDATE participants SET batch_id = 'batch_1' WHERE batch_id IS NULL;`);
      console.error('---');
      process.exit(1);
    }
    
    console.log('batch_id column already exists or query succeeded.');
    return;
  }

  // Create index
  await sb.rpc('exec_sql', {
    sql: `CREATE INDEX IF NOT EXISTS idx_participants_batch_id ON participants(batch_id);`
  });

  // Backfill
  await sb.rpc('exec_sql', {
    sql: `UPDATE participants SET batch_id = 'batch_1' WHERE batch_id IS NULL;`
  });

  console.log('Done! batch_id column added to participants table.');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});