import { buildCsv } from './csv.js';
import { validateEmail, validatePAN, validatePhone } from './validators.js';

/**
 * Exact column order accepted by DocketsHQ's backend bulk client uploader
 * (`src/constants/bulkUploadSchema.js` -> BULK_UPLOAD_SCHEMA.clients).
 */
export const DOCKETSHQ_CLIENT_COLUMNS = [
  'businessName',
  'businessEmail',
  'primaryContactNumber',
  'businessAddress',
  'PAN',
  'CIN',
  'TAN',
  'GST',
  'city',
  'state',
  'pincode',
  'contactPersonName',
  'contactPersonEmail',
  'contactPersonPhone',
];

export const MAPPABLE_FIELDS = [
  { key: 'businessName', label: 'Client / Entity Name', required: true, group: 'core' },
  { key: 'PAN', label: 'PAN', required: false, group: 'ids' },
  { key: 'CIN', label: 'CIN / LLPIN', required: false, group: 'ids' },
  { key: 'GST', label: 'GSTIN', required: false, group: 'ids' },
  { key: 'TAN', label: 'TAN', required: false, group: 'ids' },
  { key: 'businessEmail', label: 'Client Email', required: true, group: 'contact' },
  { key: 'primaryContactNumber', label: 'Primary Phone', required: true, group: 'contact' },
  { key: 'contactPersonName', label: 'Contact Person', required: false, group: 'contact' },
  { key: 'contactPersonEmail', label: 'Contact Email', required: false, group: 'contact' },
  { key: 'contactPersonPhone', label: 'Contact Phone', required: false, group: 'contact' },
  { key: 'businessAddress', label: 'Address', required: false, group: 'location' },
  { key: 'city', label: 'City', required: false, group: 'location' },
  { key: 'state', label: 'State', required: false, group: 'location' },
  { key: 'pincode', label: 'Pincode', required: false, group: 'location' },
  { key: 'dueDate', label: 'Due Date (audit only)', required: false, group: 'workflow' },
  { key: 'assignee', label: 'Owner / Article (audit only)', required: false, group: 'workflow' },
  { key: 'status', label: 'Filing Status (audit only)', required: false, group: 'workflow' },
];

const HEADER_ALIASES = {
  businessName: ['businessname', 'business name', 'client name', 'client', 'company name', 'company', 'entity', 'entity name', 'party name', 'party', 'name', 'legal name'],
  PAN: ['pan', 'pan no', 'pan number', 'panno', 'permanent account number'],
  CIN: ['cin', 'cin no', 'cin number', 'llpin', 'cin / llpin', 'cin/llpin', 'corporate identification number'],
  GST: ['gst', 'gstin', 'gst no', 'gst number', 'gstin no', 'gstin number'],
  TAN: ['tan', 'tan no', 'tan number'],
  businessEmail: ['businessemail', 'business email', 'client email', 'email', 'email id', 'mail', 'company email'],
  primaryContactNumber: ['primarycontactnumber', 'primary contact number', 'phone', 'mobile', 'mob', 'mobile no', 'contact no', 'contact number', 'phone number'],
  contactPersonName: ['contactpersonname', 'contact person', 'contact name', 'director', 'director name', 'spoc', 'authorized person', 'authorised person'],
  contactPersonEmail: ['contactpersonemail', 'contact email', 'spoc email', 'director email'],
  contactPersonPhone: ['contactpersonphone', 'contact phone', 'spoc phone', 'director phone', 'alt phone', 'secondary phone'],
  businessAddress: ['businessaddress', 'business address', 'address', 'registered address', 'regd address', 'office address'],
  city: ['city', 'town', 'location'],
  state: ['state', 'ut', 'state / ut'],
  pincode: ['pincode', 'pin', 'pin code', 'postal code', 'zip'],
  dueDate: ['duedate', 'due date', 'due dt', 'deadline', 'filing due', 'target date', 'stat date'],
  assignee: ['assignee', 'owner', 'assigned to', 'article', 'staff', 'executive', 'handler', 'manager', 'maker'],
  status: ['status', 'filing status', 'stage', 'state of filing', 'progress'],
};

const CIN_REGEX = /^[UL][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/;
const LLPIN_REGEX = /^[A-Z]{3}-?[0-9]{4}$/;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const TAN_REGEX = /^[A-Z]{4}[0-9]{5}[A-Z]$/;
const PINCODE_REGEX = /^[1-9][0-9]{5}$/;

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export const SAMPLE_MESSY_TRACKER = `Party Name,PAN No,CIN / LLPIN,GSTIN,Email ID,Mobile,Contact Person,City,State,Pin,Due Dt,Assigned To,Status
Acme Tech  Pvt Ltd,AABCA1234F,U72900MH2019PTC123456,27AABCA1234F1Z5,accounts@acmetech.in,+91 98200-11223,Rohan Mehta,Mumbai,Maharashtra,400001,29/10/2026,Priya,Pending
Zenith Logistics Pvt. Ltd.,,U63090DL2020PTC234567,07AAACZ9876K1Z2,ops@zenithlog.in,98111 22334,Neha Kapoor,New Delhi,Delhi,110001,30-Oct-2026,,In Progress
acme tech pvt ltd,aabca1234f,u72900mh2019ptc123456,27AABCA1234F1Z5,accounts@acmetech.in,9820011223,Rohan Mehta,Mumbai,Maharashtra,400001,2026-10-29,Priya,Pending
Bright Foods LLP,AABFB5566G,AAZ-4521,24AABCB5566G1Z9,finance@brightfoods.in,9898012345,Amit Shah,Ahmedabad,Gujarat,380009,15/11/26,Rahul,Docs Awaited
Kaveri Exports Pvt Ltd,BADPAN123,U51909KA2018PTC998877,,info@kaveriexports.co.in,98450-123,Suresh Rao,Bengaluru,Karnataka,56000,30/09/2026,,Overdue
Shakti Pharma Pvt Ltd,AACCS7788L,U24230TS2017PTC445566,36AACCS7788L1Z3,not-an-email,919949011223,Divya Nair,Hyderabad,Telangana,500081,31-13-2026,Karan,Pending
Vayu Renewable Energy,,U40108GJ2022PTC667788,24AAACV4433M1Z1,cs@vayuenergy.in,9825098250,Kunal Joshi,Surat,Gujarat,395007,2026.11.29,Priya,In Review
Orion Textiles Pvt Ltd,AAACO3322P,U17100TN2015PTC334455,33AAACO3322P1Z8,accounts@oriontextiles.in,9444012345,Meena Iyer,Chennai,Tamil Nadu,600001,29-Nov-2026,Rahul,Filed`;

export const DEFAULT_CLEAN_OPTIONS = {
  trimWhitespace: true,
  normalizeIds: true,
  derivePanFromGstin: true,
  normalizePhones: true,
  normalizeDates: true,
  deduplicateRows: true,
};

const normalizeHeader = (header) => String(header || '')
  .trim()
  .toLowerCase()
  .replace(/[_-]+/g, ' ')
  .replace(/\s+/g, ' ');

const collapseSpaces = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

const normalizeIdValue = (value) => String(value ?? '').toUpperCase().replace(/[\s]+/g, '');

const normalizePhoneValue = (value) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  return digits;
};

const isValidDateParts = (y, m, d) => {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

const formatIso = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export const parseIndianDate = (raw) => {
  const text = collapseSpaces(raw);
  if (!text) return { iso: '', valid: true, changed: false };

  // YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD
  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (isoMatch) {
    const [, y, m, d] = isoMatch.map(Number);
    if (!isValidDateParts(y, m, d)) return { iso: text, valid: false, changed: false };
    const iso = formatIso(y, m, d);
    return { iso, valid: true, changed: iso !== text };
  }

  // DD/MM/YYYY or DD-MM-YY or DD.MM.YYYY (Indian day-first convention)
  const dmyMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(text);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += 2000;
    if (!isValidDateParts(y, m, d)) return { iso: text, valid: false, changed: false };
    const iso = formatIso(y, m, d);
    return { iso, valid: true, changed: iso !== text };
  }

  // DD-MMM-YYYY or DD MMM YYYY
  const textMatch = /^(\d{1,2})[-\s/]([A-Za-z]+)[-\s/](\d{2,4})$/.exec(text);
  if (textMatch) {
    const d = Number(textMatch[1]);
    const m = MONTH_MAP[textMatch[2].toLowerCase()];
    let y = Number(textMatch[3]);
    if (y < 100) y += 2000;
    if (!m || !isValidDateParts(y, m, d)) return { iso: text, valid: false, changed: false };
    const iso = formatIso(y, m, d);
    return { iso, valid: true, changed: iso !== text };
  }

  return { iso: text, valid: false, changed: false };
};

export const validateCinOrLlpin = (value) => {
  if (!value) return true;
  return CIN_REGEX.test(value) || LLPIN_REGEX.test(value);
};

export const validateGstin = (value) => !value || GSTIN_REGEX.test(value);
export const validateTan = (value) => !value || TAN_REGEX.test(value);
export const validatePincode = (value) => !value || PINCODE_REGEX.test(value);

/**
 * Lightweight RFC-4180 style delimiter parser supporting CSV and Excel clipboard TSV.
 * ponytail: handles quoted commas/newlines; add SheetJS only if native .xlsx binary parsing becomes essential.
 */
export const parseTabularText = (input) => {
  const cleanText = String(input || '').replace(/^\uFEFF/, '');
  if (!cleanText.trim()) return { headers: [], rows: [], delimiter: ',' };

  const firstLine = cleanText.split(/\r?\n/)[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const delimiter = tabCount > commaCount ? '\t' : ',';

  const matrix = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (ch === delimiter && !inQuotes) {
      row.push(cell);
      cell = '';
      continue;
    }

    if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== '')) matrix.push(row);
      row = [];
      cell = '';
      continue;
    }

    cell += ch;
  }

  row.push(cell);
  if (row.some((value) => value.trim() !== '')) matrix.push(row);

  if (matrix.length === 0) return { headers: [], rows: [], delimiter };

  const headers = matrix[0].map((h, idx) => collapseSpaces(h) || `Column ${idx + 1}`);
  const rows = matrix.slice(1).map((values) => {
    const record = {};
    headers.forEach((header, idx) => {
      record[header] = values[idx] ?? '';
    });
    return record;
  });

  return { headers, rows, delimiter };
};

export const autoMapHeaders = (headers = []) => {
  const mapping = {};
  const usedHeaders = new Set();

  for (const field of MAPPABLE_FIELDS) {
    const aliases = HEADER_ALIASES[field.key] || [];
    const exactMatch = headers.find((header) => {
      if (usedHeaders.has(header)) return false;
      return aliases.includes(normalizeHeader(header));
    });
    if (exactMatch) {
      mapping[field.key] = exactMatch;
      usedHeaders.add(exactMatch);
      continue;
    }

    const partialMatch = headers.find((header) => {
      if (usedHeaders.has(header)) return false;
      const norm = normalizeHeader(header);
      return aliases.some((alias) => alias.length >= 4 && norm.includes(alias));
    });
    if (partialMatch) {
      mapping[field.key] = partialMatch;
      usedHeaders.add(partialMatch);
    } else {
      mapping[field.key] = '';
    }
  }

  return mapping;
};

const nameFingerprint = (value) => String(value || '')
  .toLowerCase()
  .replace(/\b(private|pvt|limited|ltd|llp|opc|india|co|company)\b/g, ' ')
  .replace(/[^a-z0-9]/g, '');

const buildIssue = (code, severity, field, message) => ({ code, severity, field, message });

export const analyzeAndCleanTracker = (rawRows = [], mapping = {}, options = DEFAULT_CLEAN_OPTIONS) => {
  const seenNames = new Map();
  const seenIds = new Map();
  const rows = [];

  let penalty = 0;
  let fixedCount = 0;
  let derivedPanCount = 0;
  let duplicateCount = 0;
  let mismatchCount = 0;
  let invalidIdCount = 0;
  let invalidContactCount = 0;
  let invalidDateCount = 0;
  let ownerlessCount = 0;

  const hasAssigneeMapping = Boolean(mapping.assignee);
  const hasDueDateMapping = Boolean(mapping.dueDate);

  rawRows.forEach((sourceRow, index) => {
    const cleaned = {};
    const fixes = [];
    const issues = [];

    const readField = (key) => {
      const col = mapping[key];
      return col ? String(sourceRow[col] ?? '') : '';
    };

    for (const field of MAPPABLE_FIELDS) {
      const raw = readField(field.key);
      let next = raw;

      if (options.trimWhitespace) {
        const trimmed = collapseSpaces(next);
        if (trimmed !== next) {
          next = trimmed;
          if (field.key === 'businessName') fixes.push('Trimmed spacing');
        }
      }

      if (options.normalizeIds && ['PAN', 'CIN', 'GST', 'TAN'].includes(field.key) && next) {
        const normalized = field.key === 'CIN'
          ? normalizeIdValue(next).replace(/^([A-Z]{3})(\d{4})$/, '$1-$2')
          : normalizeIdValue(next).replace(/-/g, '');
        if (normalized !== next) {
          next = normalized;
          fixes.push(`Uppercased ${field.key}`);
        }
      }

      if (options.normalizePhones && ['primaryContactNumber', 'contactPersonPhone'].includes(field.key) && next) {
        const phone = normalizePhoneValue(next);
        if (phone !== next) {
          next = phone;
          fixes.push(`Cleaned ${field.key === 'primaryContactNumber' ? 'phone' : 'contact phone'}`);
        }
      }

      if (field.key === 'dueDate' && next) {
        const parsed = parseIndianDate(next);
        if (!parsed.valid) {
          issues.push(buildIssue('invalid_date', 'error', 'dueDate', `Invalid due date "${next}" — use DD/MM/YYYY or YYYY-MM-DD`));
          invalidDateCount += 1;
        } else if (options.normalizeDates && parsed.changed) {
          next = parsed.iso;
          fixes.push('Standardized date to YYYY-MM-DD');
        }
      }

      cleaned[field.key] = next;
    }

    // Derive missing PAN directly from a valid 15-char GSTIN (chars 3–12)
    if (options.derivePanFromGstin && !cleaned.PAN && validateGstin(cleaned.GST) && cleaned.GST.length === 15) {
      const derived = cleaned.GST.slice(2, 12);
      if (validatePAN(derived)) {
        cleaned.PAN = derived;
        derivedPanCount += 1;
        fixes.push(`Derived PAN ${derived} from GSTIN`);
      }
    }

    // Fallbacks for DocketsHQ bulk client schema compatibility (keep explicit notice)
    if (!cleaned.businessName) {
      issues.push(buildIssue('missing_name', 'error', 'businessName', 'Missing client / entity name'));
    }

    if (cleaned.PAN && !validatePAN(cleaned.PAN)) {
      issues.push(buildIssue('invalid_pan', 'error', 'PAN', `Invalid PAN format "${cleaned.PAN}"`));
      invalidIdCount += 1;
    }
    if (cleaned.CIN && !validateCinOrLlpin(cleaned.CIN)) {
      issues.push(buildIssue('invalid_cin', 'error', 'CIN', `Invalid CIN / LLPIN "${cleaned.CIN}"`));
      invalidIdCount += 1;
    }
    if (cleaned.GST && !validateGstin(cleaned.GST)) {
      issues.push(buildIssue('invalid_gst', 'error', 'GST', `Invalid GSTIN format "${cleaned.GST}"`));
      invalidIdCount += 1;
    }
    if (cleaned.TAN && !validateTan(cleaned.TAN)) {
      issues.push(buildIssue('invalid_tan', 'error', 'TAN', `Invalid TAN format "${cleaned.TAN}"`));
      invalidIdCount += 1;
    }

    // High-value Indian CA/CS catch: PAN embedded inside GSTIN (chars 3..12) vs PAN column
    if (cleaned.PAN && cleaned.GST && validatePAN(cleaned.PAN) && validateGstin(cleaned.GST)) {
      const gstPan = cleaned.GST.slice(2, 12);
      if (gstPan !== cleaned.PAN) {
        issues.push(
          buildIssue(
            'gst_pan_mismatch',
            'error',
            'GST',
            `PAN mismatch: PAN column is ${cleaned.PAN}, GSTIN embeds ${gstPan}`,
          ),
        );
        mismatchCount += 1;
      }
    }

    if (!cleaned.businessEmail) {
      issues.push(buildIssue('missing_email', 'warning', 'businessEmail', 'Missing client email (required on DocketsHQ import)'));
      invalidContactCount += 1;
    } else if (!validateEmail(cleaned.businessEmail)) {
      issues.push(buildIssue('invalid_email', 'error', 'businessEmail', `Invalid email "${cleaned.businessEmail}"`));
      invalidContactCount += 1;
    }

    if (cleaned.contactPersonEmail && !validateEmail(cleaned.contactPersonEmail)) {
      issues.push(buildIssue('invalid_contact_email', 'error', 'contactPersonEmail', `Invalid contact email "${cleaned.contactPersonEmail}"`));
      invalidContactCount += 1;
    }

    if (!cleaned.primaryContactNumber) {
      issues.push(buildIssue('missing_phone', 'warning', 'primaryContactNumber', 'Missing primary phone'));
      invalidContactCount += 1;
    } else if (!validatePhone(cleaned.primaryContactNumber)) {
      issues.push(buildIssue('invalid_phone', 'error', 'primaryContactNumber', `Phone should be 10 digits ("${cleaned.primaryContactNumber}")`));
      invalidContactCount += 1;
    }

    if (cleaned.contactPersonPhone && !validatePhone(cleaned.contactPersonPhone)) {
      issues.push(buildIssue('invalid_contact_phone', 'error', 'contactPersonPhone', `Contact phone should be 10 digits ("${cleaned.contactPersonPhone}")`));
      invalidContactCount += 1;
    }

    if (cleaned.pincode && !validatePincode(cleaned.pincode)) {
      issues.push(buildIssue('invalid_pincode', 'error', 'pincode', `Invalid 6-digit pincode "${cleaned.pincode}"`));
    }

    if (!cleaned.PAN && !cleaned.CIN) {
      issues.push(buildIssue('missing_id', 'warning', 'PAN', 'Missing both PAN and CIN/LLPIN'));
    }

    if (hasAssigneeMapping && !cleaned.assignee) {
      issues.push(buildIssue('ownerless', 'warning', 'assignee', 'No owner / article assigned'));
      ownerlessCount += 1;
    }

    // Duplicate detection by normalized name or valid PAN/CIN
    let duplicateOf = null;
    const fp = nameFingerprint(cleaned.businessName);
    if (fp && seenNames.has(fp)) {
      duplicateOf = seenNames.get(fp);
    } else if (cleaned.PAN && validatePAN(cleaned.PAN) && seenIds.has(`PAN:${cleaned.PAN}`)) {
      duplicateOf = seenIds.get(`PAN:${cleaned.PAN}`);
    } else if (cleaned.CIN && validateCinOrLlpin(cleaned.CIN) && seenIds.has(`CIN:${cleaned.CIN}`)) {
      duplicateOf = seenIds.get(`CIN:${cleaned.CIN}`);
    }

    const isDuplicate = duplicateOf !== null;
    if (isDuplicate) {
      duplicateCount += 1;
      issues.push(buildIssue('duplicate', 'error', 'businessName', `Duplicate of row #${duplicateOf}`));
    } else {
      if (fp) seenNames.set(fp, index + 1);
      if (cleaned.PAN && validatePAN(cleaned.PAN)) seenIds.set(`PAN:${cleaned.PAN}`, index + 1);
      if (cleaned.CIN && validateCinOrLlpin(cleaned.CIN)) seenIds.set(`CIN:${cleaned.CIN}`, index + 1);
    }

    fixedCount += fixes.length;
    const hasError = issues.some((issue) => issue.severity === 'error');
    const hasWarning = issues.some((issue) => issue.severity === 'warning');
    const status = isDuplicate ? 'duplicate' : (hasError ? 'error' : (hasWarning ? 'warning' : 'ready'));

    penalty += issues.reduce((acc, issue) => acc + (issue.severity === 'error' ? 12 : 5), 0);

    rows.push({
      rowNumber: index + 1,
      cleaned,
      fixes,
      issues,
      isDuplicate,
      duplicateOf,
      status,
      excludedFromExport: isDuplicate && options.deduplicateRows,
    });
  });

  const totalRows = rows.length;
  const maxPenalty = Math.max(totalRows * 16, 1);
  const healthScore = totalRows === 0 ? 0 : Math.max(0, Math.min(100, Math.round(100 - (penalty / maxPenalty) * 100)));
  const readyCount = rows.filter((r) => r.status === 'ready').length;
  const attentionCount = rows.filter((r) => r.status === 'error' || r.status === 'warning' || r.status === 'duplicate').length;
  const exportableRows = rows.filter((r) => !r.excludedFromExport);

  return {
    rows,
    exportableRows,
    summary: {
      totalRows,
      readyCount,
      attentionCount,
      duplicateCount,
      mismatchCount,
      invalidIdCount,
      invalidContactCount,
      invalidDateCount,
      ownerlessCount,
      fixedCount,
      derivedPanCount,
      hasAssigneeMapping,
      hasDueDateMapping,
      healthScore,
    },
  };
};

export const buildDocketshqImportCsv = (exportableRows = []) => {
  const header = DOCKETSHQ_CLIENT_COLUMNS;
  const body = exportableRows.map(({ cleaned }) => [
    cleaned.businessName || '',
    cleaned.businessEmail || '',
    cleaned.primaryContactNumber || '',
    cleaned.businessAddress || '',
    cleaned.PAN || '',
    cleaned.CIN || '',
    cleaned.TAN || '',
    cleaned.GST || '',
    cleaned.city || '',
    cleaned.state || '',
    cleaned.pincode || '',
    cleaned.contactPersonName || cleaned.businessName || '',
    cleaned.contactPersonEmail || cleaned.businessEmail || '',
    cleaned.contactPersonPhone || cleaned.primaryContactNumber || '',
  ]);
  return buildCsv([header, ...body]);
};

export const buildIssuesReportCsv = (rows = []) => {
  const flagged = rows.filter((row) => row.issues.length > 0);
  const header = ['Row', 'Client Name', 'Status', 'PAN', 'CIN / LLPIN', 'GSTIN', 'Issues Found', 'Auto-Fixes Applied'];
  const body = flagged.map((row) => [
    row.rowNumber,
    row.cleaned.businessName || '(Unnamed)',
    row.status,
    row.cleaned.PAN,
    row.cleaned.CIN,
    row.cleaned.GST,
    row.issues.map((i) => i.message).join(' | '),
    row.fixes.join(' | '),
  ]);
  return buildCsv([header, ...body]);
};

export const buildWhatsAppFollowUpMessage = (rows = [], summary = {}) => {
  const flagged = rows.filter((row) => row.issues.length > 0).slice(0, 12);
  if (!flagged.length) {
    return `*Client Tracker Audit — All Clear*\n\n${summary.totalRows || 0} client rows passed DocketsHQ import checks with 0 issues.`;
  }

  const lines = [
    `*Client Tracker Cleanup List* (Health: ${summary.healthScore ?? 0}/100)`,
    `Flagged ${flagged.length} of ${summary.attentionCount || flagged.length} rows needing updates before filing:`,
    '',
  ];

  flagged.forEach((row) => {
    const label = row.cleaned.businessName || `Row #${row.rowNumber}`;
    const topIssues = row.issues.slice(0, 2).map((i) => i.message).join('; ');
    lines.push(`• *${label}*: ${topIssues}`);
  });

  if ((summary.attentionCount || 0) > flagged.length) {
    lines.push(`…and ${(summary.attentionCount || 0) - flagged.length} more rows in the Issues Report CSV.`);
  }

  lines.push('', 'Please reply with the corrected PAN/GST/contact details so we can close this tracker.');
  return lines.join('\n');
};
