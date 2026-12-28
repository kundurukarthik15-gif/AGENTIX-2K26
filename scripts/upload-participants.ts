import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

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

const EXCEL_PATH = path.resolve(
  process.env.PARTICIPANT_EXCEL_PATH || 'c:/Users/DELL/Downloads/Login_Credentials.csv'
);

type FieldKey = string;

const HEADER_ALIASES: Record<FieldKey, string[]> = {};

function cleanCell(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, maxLen);
}

function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

interface ParsedRow {
  specialId: string;
  name: string;
  receiptNumber: string;
  registrationNumber: string;
  branch: string;
  year: string;
  classroom: string;
  batchId: string;
  pin: string;
}

async function parseCsvFile(): Promise<{ rows: ParsedRow[]; errors: Array<{ row: number; specialId: string; name: string; reasons: string[] }>; totalDataRows: number }> {
  console.log(`Reading CSV file: ${EXCEL_PATH}`);

  if (!fs.existsSync(EXCEL_PATH)) {
    console.error(`ERROR: File not found: ${EXCEL_PATH}`);
    process.exit(1);
  }

  const rawText = fs.readFileSync(EXCEL_PATH, 'utf8');
  const matrix = parseCsvRows(rawText);

  if (matrix.length === 0) {
    console.error('ERROR: The CSV file has no rows.');
    process.exit(1);
  }

  // Map header columns to field keys using simple index-based mapping
  // Expected headers: Participant ID, Receipt Number, Batch
  const headerRow = matrix[0];
  const colToField = new Map<number, string>();
  headerRow.forEach((rawHeader, idx) => {
    const norm = String(rawHeader || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm === 'participantid' || norm === 'specialid' || norm === 'id') colToField.set(idx, 'specialId');
    else if (norm === 'name' || norm === 'participantname') colToField.set(idx, 'name');
    else if (norm === 'receiptnumber' || norm === 'receipt' || norm === 'receiptno') colToField.set(idx, 'receiptNumber');
    else if (norm === 'registrationnumber' || norm === 'regno') colToField.set(idx, 'registrationNumber');
    else if (norm === 'branch') colToField.set(idx, 'branch');
    else if (norm === 'year') colToField.set(idx, 'year');
    else if (norm === 'classroom' || norm === 'section') colToField.set(idx, 'classroom');
    else if (norm === 'batch' || norm === 'batchid') colToField.set(idx, 'batchId');
    else if (norm === 'pin' || norm === 'accesspin') colToField.set(idx, 'pin');
  });

  if (!Array.from(colToField.values()).includes('specialId')) {
    console.error('ERROR: Missing required column "Participant ID".');
    console.log('Detected headers:', headerRow.map((h, i) => `${i}: "${h}"`).join(', '));
    process.exit(1);
  }

  const dataRows = matrix.slice(1);
  console.log(`Found ${dataRows.length} data row(s) in the CSV file.`);

  const validRows: ParsedRow[] = [];
  const errors: Array<{ row: number; specialId: string; name: string; reasons: string[] }> = [];
  const seenInFile = new Set<string>();

  for (let i = 0; i < dataRows.length; i += 1) {
    const rowValues = dataRows[i];
    const rowNumber = i + 2;
    if (rowValues.every((cell) => !String(cell ?? '').trim())) continue;

    const getField = (key: string): string => {
      for (const [colIdx, field] of colToField.entries()) {
        if (field === key) return String(rowValues[colIdx] || '').trim();
      }
      return '';
    };

    const hasNameColumn = Array.from(colToField.values()).includes('name');
    const specialId = getField('specialId').toUpperCase().replace(/\s+/g, '-').slice(0, 40);
    const name = hasNameColumn ? getField('name').slice(0, 100) : specialId;
    const receiptNumber = getField('receiptNumber').toUpperCase().trim().slice(0, 60);
    const registrationNumber = getField('registrationNumber').slice(0, 50);
    const branch = getField('branch').slice(0, 60);
    const year = getField('year').slice(0, 24);
    const classroom = getField('classroom').slice(0, 50);
    const rawBatch = getField('batchId');
    // Map batch values: "1" -> "batch_1", "2" -> "batch_2", or direct values
    let batchId = rawBatch.toLowerCase().replace(/\s+/g, '_').slice(0, 20);
    if (batchId === '1') batchId = 'batch_1';
    else if (batchId === '2') batchId = 'batch_2';
    else if (!batchId || batchId === 'batch') batchId = 'batch_1';
    if (!batchId) batchId = 'batch_1';
    const pin = '';

    const reasons: string[] = [];

    if (!specialId) reasons.push('Participant ID is required.');
    else if (!/^[A-Z0-9_-]{3,40}$/.test(specialId)) reasons.push('Participant ID must be 3–40 letters, numbers, hyphens, or underscores.');
    else if (specialId === 'ADMIN') reasons.push('This Participant ID is reserved for system administration.');
    else if (seenInFile.has(specialId)) reasons.push('Duplicate Participant ID in file.');

    if (reasons.length > 0) {
      errors.push({ row: rowNumber, specialId, name, reasons });
      continue;
    }

    seenInFile.add(specialId);
    validRows.push({ specialId, name, receiptNumber, registrationNumber, branch, year, classroom, batchId, pin });
  }

  return { rows: validRows, errors, totalDataRows: dataRows.length };
}

async function main() {
  const { rows, errors } = await parseCsvFile();

  // Report validation errors
  if (errors.length > 0) {
    console.log(`\nValidation errors (${errors.length} row(s) skipped):`);
    for (const err of errors.slice(0, 20)) {
      console.log(`  Row ${err.row} (${err.specialId}): ${err.reasons.join(', ')}`);
    }
    if (errors.length > 20) console.log(`  ... and ${errors.length - 20} more`);
  }

  if (rows.length === 0) {
    console.log('\nNo valid rows to import.');
    process.exit(0);
  }

  // Fetch existing special IDs to detect duplicates in DB
  const { data: existing } = await sb.from('participants').select('special_id');
  const existingIds = new Set((existing || []).map((r) => String(r.special_id).toUpperCase()));

  const newRows = rows.filter((r) => !existingIds.has(r.specialId));
  const dupCount = rows.length - newRows.length;

  if (dupCount > 0) {
    console.log(`\nSkipping ${dupCount} participant(s) already in Supabase.`);
  }

  if (newRows.length === 0) {
    console.log('No new participants to insert.');
    process.exit(0);
  }

  console.log(`\nPreparing to insert ${newRows.length} new participant(s) into Supabase...`);

  const BATCH_SIZE = 50;
  let inserted = 0;

  for (let i = 0; i < newRows.length; i += BATCH_SIZE) {
    const batch = newRows.slice(i, i + BATCH_SIZE);
    const dbRows = batch.map((r) => {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = crypto.scryptSync(r.pin, salt, 64).toString('hex');
      const pinHash = r.pin ? `${salt}:${derived}` : null;
      const now = new Date().toISOString();
      return {
        id: `stu_${crypto.randomBytes(6).toString('hex')}`,
        special_id: r.specialId,
        name: r.name,
        registration_number: r.registrationNumber,
        receipt_number: r.receiptNumber,
        branch: r.branch,
        year: r.year,
        classroom: r.classroom,
        section: r.classroom || r.branch,
        batch_id: r.batchId,
        active: true,
        pin_hash: pinHash,
        created_at: now,
        updated_at: now,
      };
    });

    const { error } = await sb.from('participants').insert(dbRows);
    if (error) {
      console.error(`ERROR inserting batch at index ${i}:`, error.message);
      process.exit(1);
    }
    inserted += dbRows.length;
    console.log(`  Inserted ${inserted}/${newRows.length} participants...`);
  }

  console.log(`\nDone! Successfully imported ${inserted} participant(s) into Supabase.`);
  console.log(`Skipped ${errors.length + dupCount} row(s) (validation errors + duplicates).`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});