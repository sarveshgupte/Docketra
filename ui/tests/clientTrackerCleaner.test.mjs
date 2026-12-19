import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCKETSHQ_CLIENT_COLUMNS,
  SAMPLE_MESSY_TRACKER,
  DEFAULT_CLEAN_OPTIONS,
  parseTabularText,
  autoMapHeaders,
  parseIndianDate,
  analyzeAndCleanTracker,
  buildDocketshqImportCsv,
  buildIssuesReportCsv,
  buildWhatsAppFollowUpMessage,
} from '../src/utils/clientTrackerCleaner.js';

test('parseTabularText handles quoted CSV and Excel TSV clipboard text', () => {
  const csv = 'Name,Address\n"Acme, Pvt Ltd","12, MG Road"\nZenith,Delhi';
  const parsedCsv = parseTabularText(csv);
  assert.equal(parsedCsv.delimiter, ',');
  assert.equal(parsedCsv.rows.length, 2);
  assert.equal(parsedCsv.rows[0].Name, 'Acme, Pvt Ltd');
  assert.equal(parsedCsv.rows[0].Address, '12, MG Road');

  const tsv = 'Party Name\tPAN No\nBeta Co\tAABCB1234F';
  const parsedTsv = parseTabularText(tsv);
  assert.equal(parsedTsv.delimiter, '\t');
  assert.equal(parsedTsv.rows[0]['Party Name'], 'Beta Co');
});

test('parseIndianDate normalizes DD/MM/YYYY, DD-MMM-YYYY, YYYY.MM.DD and rejects invalid dates', () => {
  assert.equal(parseIndianDate('29/10/2026').iso, '2026-10-29');
  assert.equal(parseIndianDate('15/11/26').iso, '2026-11-15');
  assert.equal(parseIndianDate('30-Oct-2026').iso, '2026-10-30');
  assert.equal(parseIndianDate('2026.11.29').iso, '2026-11-29');
  assert.equal(parseIndianDate('31-13-2026').valid, false);
});

test('analyzeAndCleanTracker catches duplicates, GSTIN-PAN mismatch, invalid dates, derives PAN, and exports schema CSV', () => {
  const parsed = parseTabularText(SAMPLE_MESSY_TRACKER);
  const mapping = autoMapHeaders(parsed.headers);

  assert.equal(mapping.businessName, 'Party Name');
  assert.equal(mapping.PAN, 'PAN No');
  assert.equal(mapping.CIN, 'CIN / LLPIN');
  assert.equal(mapping.GST, 'GSTIN');
  assert.equal(mapping.businessEmail, 'Email ID');
  assert.equal(mapping.primaryContactNumber, 'Mobile');
  assert.equal(mapping.dueDate, 'Due Dt');
  assert.equal(mapping.assignee, 'Assigned To');

  const result = analyzeAndCleanTracker(parsed.rows, mapping, DEFAULT_CLEAN_OPTIONS);
  assert.equal(result.summary.totalRows, 8);
  assert.equal(result.summary.duplicateCount, 1);
  assert.equal(result.summary.mismatchCount, 1);
  assert.equal(result.summary.derivedPanCount, 2);
  assert.equal(result.summary.invalidDateCount, 1);
  assert.equal(result.summary.ownerlessCount, 2);
  assert.equal(result.exportableRows.length, 7);

  // Check derived PAN on Zenith Logistics
  const zenith = result.rows.find((r) => r.cleaned.businessName.startsWith('Zenith'));
  assert.equal(zenith.cleaned.PAN, 'AAACZ9876K');

  // Check GSTIN-PAN mismatch on Bright Foods
  const bright = result.rows.find((r) => r.cleaned.businessName.startsWith('Bright'));
  assert.ok(bright.issues.some((i) => i.code === 'gst_pan_mismatch'));

  // Check exported CSV header matches DocketsHQ BULK_UPLOAD_SCHEMA.clients
  const importCsv = buildDocketshqImportCsv(result.exportableRows);
  const firstLine = importCsv.split('\n')[0].replaceAll('"', '');
  assert.equal(firstLine, DOCKETSHQ_CLIENT_COLUMNS.join(','));

  const issuesCsv = buildIssuesReportCsv(result.rows);
  assert.ok(issuesCsv.includes('PAN mismatch'));

  const waMessage = buildWhatsAppFollowUpMessage(result.rows, result.summary);
  assert.ok(waMessage.includes('*Client Tracker Cleanup List*'));
  assert.ok(waMessage.includes('*Bright Foods LLP*'));
});
