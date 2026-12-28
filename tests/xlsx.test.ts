import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { buildTemplateXlsxBuffer, parseUploadToMatrix, validateParticipantMatrix } from '../server/participantImport.ts';

describe('Excel participant import', () => {
  it('generates the template and parses it back', async () => {
    const buf = await buildTemplateXlsxBuffer();
    const matrix = await parseUploadToMatrix('template.xlsx', buf);
    assert.equal(matrix[0][0], 'Participant ID');
  });

  it('validates an uploaded workbook: good rows, bad rows and duplicates', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Participants');
    ws.addRow(['Participant ID', 'Participant Name', 'Receipt Number', 'Registration Number', 'Branch', 'Year', 'Classroom', 'Access PIN']);
    ws.addRow(['XL-001', 'Asha Rao', 'RCPT-1', '21A91', 'CSE', '3', 'A', '']);
    ws.addRow(['XL-002', 'Ben Kumar', 'RCPT-2', '21A92', 'CSE', '3', 'A', '4321']);
    ws.addRow(['XL-001', 'Duplicate In File', 'RCPT-3', '', '', '', '', '']);
    ws.addRow(['', 'No Id', 'RCPT-4', '', '', '', '', '']);
    ws.addRow(['EXISTING-1', 'Already There', 'RCPT-5', '', '', '', '', '']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const matrix = await parseUploadToMatrix('people.xlsx', buf);
    const v = validateParticipantMatrix(matrix, new Set(['EXISTING-1']), 'ADMIN');
    assert.equal(v.totalRows, 5);
    assert.equal(v.validRows.length, 2);
    assert.ok(v.invalidRows.length >= 1);
    assert.equal(v.duplicateInDb.length, 1);
    assert.ok(v.duplicateInFile.length >= 1);
  });

  it('rejects non-spreadsheet uploads', async () => {
    await assert.rejects(() => parseUploadToMatrix('evil.exe', Buffer.from('MZ')));
  });
});
