import ExcelJS from 'exceljs';

export interface ParsedParticipantInput {
  rowNumber: number;
  specialId: string;
  receiptNumber: string;
  batchId: string;
}

export interface InvalidImportRow {
  rowNumber: number;
  specialId: string;
  errors: string[];
}

export interface ImportValidationResult {
  totalRows: number;
  validRows: ParsedParticipantInput[];
  invalidRows: InvalidImportRow[];
  duplicateInFile: Array<{ rowNumber: number; specialId: string; firstRowNumber: number }>;
  duplicateInDb: Array<{ rowNumber: number; specialId: string; name: string }>;
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ROWS = 5000;

export const TEMPLATE_HEADERS = [
  'Participant ID',
  'Receipt Number',
  'Batch',
] as const;

type FieldKey =
  | 'specialId'
  | 'receiptNumber'
  | 'batchId';

const HEADER_ALIASES: Record<FieldKey, string[]> = {
  specialId: [
    'participantid',
    'specialid',
    'id',
    'uniqueid',
    'candidateid',
    'studentid',
    'participantcode',
  ],
  receiptNumber: [
    'receiptnumber',
    'receiptno',
    'receipt',
    'receiptid',
    'paymentreceipt',
    'paymentreceiptno',
    'feereceipt',
    'feereceiptno',
    'transactionid',
  ],
  batchId: ['batch', 'batchid', 'batch_number', 'batchnumber', 'group'],
};

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function resolveField(header: string): FieldKey | null {
  const norm = normalizeHeader(header);
  if (!norm) return null;
  for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<[FieldKey, string[]]>) {
    if (aliases.includes(norm)) return key;
  }
  return null;
}

function cleanCell(value: unknown, maxLen: number): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('text' in obj && typeof obj.text === 'string') {
      return obj.text.trim().slice(0, maxLen);
    }
    if ('result' in obj && obj.result !== undefined && obj.result !== null) {
      return String(obj.result).trim().slice(0, maxLen);
    }
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : ''))
        .join('')
        .trim()
        .slice(0, maxLen);
    }
  }
  return String(value).trim().slice(0, maxLen);
}

/** RFC-4180 compliant CSV parser supporting BOM, CRLF/LF, and quoted fields. */
export function parseCsvRows(rawText: string): string[][] {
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

export async function parseUploadToMatrix(
  filename: string,
  buffer: Buffer
): Promise<string[][]> {
  if (buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > MAX_IMPORT_BYTES) {
    throw new Error('Uploaded file exceeds the 5 MB limit.');
  }

  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.csv')) {
    return parseCsvRows(buffer.toString('utf8'));
  }

  if (lowerName.endsWith('.xlsx')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new Error('The Excel workbook does not contain any worksheet.');
    }
    const matrix: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values: string[] = [];
      const maxCol = Math.max(row.cellCount, TEMPLATE_HEADERS.length);
      for (let c = 1; c <= maxCol; c += 1) {
        values.push(cleanCell(row.getCell(c).value, 200));
      }
      matrix.push(values);
    });
    return matrix;
  }

  throw new Error('Unsupported file format. Please upload an Excel (.xlsx) or CSV (.csv) file.');
}

export function validateParticipantMatrix(
  matrix: string[][],
  existingIds: Set<string>,
  reservedAdminId: string
): ImportValidationResult {
  if (matrix.length === 0) {
    throw new Error('The uploaded file has no rows.');
  }

  const headerRow = matrix[0];
  const colToField = new Map<number, FieldKey>();
  headerRow.forEach((rawHeader, idx) => {
    const field = resolveField(String(rawHeader || ''));
    if (field && !Array.from(colToField.values()).includes(field)) {
      colToField.set(idx, field);
    }
  });

  if (!Array.from(colToField.values()).includes('specialId')) {
    throw new Error(
      'Missing required column "Participant ID". Download the template to see the expected column headers.'
    );
  }

  const dataRows = matrix.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(`Import exceeds maximum of ${MAX_IMPORT_ROWS} rows per upload.`);
  }

  const validRows: ParsedParticipantInput[] = [];
  const invalidRows: InvalidImportRow[] = [];
  const duplicateInFile: Array<{ rowNumber: number; specialId: string; firstRowNumber: number }> = [];
  const duplicateInDb: Array<{ rowNumber: number; specialId: string; name: string }> = [];
  const seenInFile = new Map<string, number>();

  let totalRows = 0;

  for (let i = 0; i < dataRows.length; i += 1) {
    const rowValues = dataRows[i];
    const rowNumber = i + 2; // 1-indexed spreadsheet row (row 1 is header)
    if (rowValues.every((cell) => !String(cell ?? '').trim())) {
      continue; // skip completely blank rows
    }
    totalRows += 1;

    const record: Record<FieldKey, string> = {
      specialId: '',
      receiptNumber: '',
      batchId: 'batch_1',
    };

    for (const [colIdx, field] of colToField.entries()) {
      record[field] = cleanCell(rowValues[colIdx], 200);
    }

    const specialId = record.specialId.toUpperCase().replace(/\s+/g, '-').slice(0, 40);
    const receiptNumber = record.receiptNumber.toUpperCase().trim().slice(0, 60);
    const batchId = (record.batchId || 'batch_1').trim().toLowerCase().replace(/\s+/g, '_').slice(0, 20) || 'batch_1';

    const errors: string[] = [];

    if (!specialId) {
      errors.push('Participant ID is required.');
    } else if (!/^[A-Z0-9_-]{3,40}$/.test(specialId)) {
      errors.push('Participant ID must be 3–40 letters, numbers, hyphens, or underscores.');
    } else if (specialId === reservedAdminId.toUpperCase()) {
      errors.push('This Participant ID is reserved for system administration.');
    }

    if (errors.length > 0) {
      invalidRows.push({ rowNumber, specialId, errors });
      continue;
    }

    const firstRow = seenInFile.get(specialId);
    if (firstRow !== undefined) {
      duplicateInFile.push({ rowNumber, specialId, firstRowNumber: firstRow });
      invalidRows.push({
        rowNumber,
        specialId,
        errors: [`Duplicate Participant ID in file (already seen on row ${firstRow}).`],
      });
      continue;
    }
    seenInFile.set(specialId, rowNumber);

    if (existingIds.has(specialId)) {
      duplicateInDb.push({ rowNumber, specialId, name: specialId });
      continue;
    }

    validRows.push({
      rowNumber,
      specialId,
      receiptNumber,
      batchId,
    });
  }

  return {
    totalRows,
    validRows,
    invalidRows,
    duplicateInFile,
    duplicateInDb,
  };
}

export async function buildTemplateXlsxBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'AGENTIX 2K26 Examination Platform';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Participants');
  sheet.columns = [
    { header: 'Participant ID', key: 'specialId', width: 20 },
    { header: 'Receipt Number', key: 'receiptNumber', width: 22 },
    { header: 'Batch', key: 'batchId', width: 10 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 24;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  const guide = workbook.addWorksheet('Instructions');
  guide.columns = [
    { header: 'Column', key: 'col', width: 24 },
    { header: 'Required', key: 'req', width: 12 },
    { header: 'Format & Notes', key: 'notes', width: 64 },
  ];
  guide.getRow(1).font = { bold: true };
  guide.addRows([
    {
      col: 'Participant ID',
      req: 'Yes',
      notes: 'Unique ID (3–40 letters, numbers, hyphens, or underscores). Stored in uppercase. Duplicates are rejected.',
    },
    {
      col: 'Receipt Number',
      req: 'Recommended',
      notes: 'Official payment / registration receipt number verified together with Participant ID at login (up to 60 characters).',
    },
    {
      col: 'Batch',
      req: 'Recommended',
      notes: 'Competition batch assignment, e.g. batch_1 or batch_2. Defaults to batch_1 if omitted.',
    },
  ]);

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export function buildTemplateCsv(): string {
  return `${TEMPLATE_HEADERS.join(',')}\n`;
}

