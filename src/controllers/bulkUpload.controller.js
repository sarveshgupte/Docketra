const crypto = require('crypto');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const Client = require('../models/Client.model');
const Category = require('../models/Category.model');
const User = require('../models/User.model');
const Team = require('../models/Team.model');
const BulkUploadJob = require('../models/BulkUploadJob.model');
const { generateNextClientId } = require('../services/clientIdGenerator');
const xIDGenerator = require('../services/xIDGenerator');
const { enqueueBulkUploadJob } = require('../queues/bulkUpload.queue');
const { eventBus } = require('../events/eventBus');
const { ensureLinkedQcWorkbasket } = require('../services/workbasketGuardrails.service');
const { logAuthEvent } = require('../services/audit.service');
const { BULK_UPLOAD_SCHEMA, validateRow: validateSchemaRow } = require('../constants/bulkUploadSchema');
const log = require('../utils/log');
require('../automations/bulkUpload.handlers');

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const ASYNC_ROW_THRESHOLD = 500;

const TYPE_CONFIG = {
  clients: {
    headers: [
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
    ],
    required: ['businessName', 'businessEmail', 'primaryContactNumber', 'businessAddress', 'city', 'state', 'pincode', 'contactPersonName', 'contactPersonEmail', 'contactPersonPhone'],
    duplicateKey: 'businessEmail',
    permission: 'CLIENT_MANAGE',
  },
  categories: {
    headers: ['category', 'subcategory', 'workbasket'],
    required: ['category', 'workbasket'],
    duplicateKey: 'category',
    permission: 'CATEGORY_MANAGE',
  },
  team: {
    headers: ['name', 'email', 'role', 'department', 'workbaskets', 'clients'],
    required: ['name', 'email', 'role', 'workbaskets'],
    duplicateKey: 'email',
    permission: 'USER_MANAGE',
  },
};

const getRequiredFields = (type) => (BULK_UPLOAD_SCHEMA[type]?.fields || [])
  .filter((field) => field.required)
  .map((field) => field.key);

const HEADER_ALIASES = {
  clients: {
    businessName: ['businessname', 'name', 'client_name'],
    businessEmail: ['businessemail', 'email', 'client_email'],
    contactPersonName: ['contactpersonname', 'contact_name'],
    contactPersonEmail: ['contactpersonemail', 'contact_email'],
    contactPersonPhone: ['contactpersonphone', 'contact_phone'],
    primaryContactNumber: ['primarycontactnumber', 'phone', 'mobile'],
    businessAddress: ['businessaddress', 'address', 'client_address'],
    city: ['city'],
    state: ['state'],
    pincode: ['pincode', 'pin', 'zip', 'zipcode'],
    PAN: ['pan', 'pan_number'],
    CIN: ['cin', 'cin_number'],
    TAN: ['tan', 'tan_number'],
    GST: ['gst', 'gst_number', 'gstin'],
  },
  categories: {
    category: ['category', 'name', 'category_name'],
    subcategory: ['subcategory', 'sub_category', 'sub category'],
    workbasket: ['workbasket', 'workbasket_name', 'work_basket'],
  },
  team: {
    name: ['name', 'full_name'],
    email: ['email', 'work_email'],
    role: ['role', 'user_role'],
    department: ['department', 'team_department'],
    workbaskets: ['workbaskets', 'workbasket', 'work_baskets', 'workbasket_names'],
    clients: ['clients', 'client_ids', 'clientids', 'client_emails'],
  },
};

const safeLogBulkMutation = async (req, { description, metadata = {} }) => {
  try {
    await logAuthEvent({
      actionType: 'AdminMutation',
      xID: req.user?.xID || req.user?.xid || 'UNKNOWN',
      performedBy: req.user?.xID || req.user?.xid || 'UNKNOWN',
      firmId: req.user?.firmId,
      userId: req.user?._id,
      description,
      req,
      metadata: {
        domain: 'BULK_UPLOAD',
        ...metadata,
      },
    });
  } catch (error) {
    log.error('[BULK_UPLOAD] Failed to write audit entry', error.message);
  }
};

const resolveDuplicateMode = (value) => {
  const normalized = String(value || '').toLowerCase();
  return ['skip', 'update', 'fail'].includes(normalized) ? normalized : 'skip';
};

const resolveEffectiveDuplicateMode = ({ type, duplicateMode, effectiveDuplicateMode }) => {
  const requestedMode = typeof effectiveDuplicateMode === 'undefined'
    ? resolveDuplicateMode(duplicateMode)
    : resolveDuplicateMode(effectiveDuplicateMode);

  if (type === 'categories' && requestedMode === 'update') {
    return 'skip';
  }

  return requestedMode;
};

const normalizeHeader = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const splitCsvLine = (line, delimiter) => {
  const cells = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === delimiter && !inQuotes) {
      cells.push(cell.trim());
      cell = '';
      continue;
    }

    cell += char;
  }

  cells.push(cell.trim());
  return cells;
};

const detectDelimiter = (headerLine) => {
  const commaCount = (headerLine.match(/,/g) || []).length;
  const semicolonCount = (headerLine.match(/;/g) || []).length;
  const tabCount = (headerLine.match(/\t/g) || []).length;

  if (tabCount > commaCount && tabCount > semicolonCount) return '\t';
  if (semicolonCount > commaCount) return ';';
  return ',';
};

const parseCsv = (content) => {
  const text = String(content || '').replace(/^\uFEFF/, '').trim();
  if (!text) return { headers: [], rows: [] };

  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const delimiter = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter);
  const rows = lines.slice(1).map((line, index) => ({ rowNumber: index + 2, values: splitCsvLine(line, delimiter) }));

  return { headers, rows };
};

const parseXlsx = async (buffer) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) return { headers: [], rows: [] };

  const matrix = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    const rowValues = [];
    const len = row.values ? row.values.length : 0;
    for (let i = 1; i < len; i += 1) {
      const cell = row.getCell(i);
      let val = cell.value;
      if (val && typeof val === 'object') {
        if (val.result !== undefined) {
          val = val.result;
        } else if (val.richText) {
          val = val.richText.map(t => t.text || '').join('');
        } else if (val.text) {
          val = val.text;
        }
      }
      rowValues.push(val === null || val === undefined ? '' : String(val).trim());
    }
    matrix.push(rowValues);
  });

  if (matrix.length === 0) return { headers: [], rows: [] };

  const headers = (matrix[0] || []).map((cell) => String(cell || '').trim());
  const rows = matrix.slice(1).map((row, index) => ({
    rowNumber: index + 2,
    values: headers.map((_, colIndex) => String(row?.[colIndex] || '').trim()),
  }));

  return { headers, rows };
};

const resolveInputData = async (body) => {
  const csvContent = String(body?.csvContent || '');
  if (csvContent.trim()) return { fileType: 'csv', sizeBytes: Buffer.byteLength(csvContent, 'utf8'), parsed: parseCsv(csvContent) };

  const base64 = String(body?.fileContentBase64 || '');
  if (!base64) return { fileType: null, sizeBytes: 0, parsed: { headers: [], rows: [] } };

  const fileBuffer = Buffer.from(base64, 'base64');
  const fileName = String(body?.fileName || '').toLowerCase();
  const fileType = fileName.endsWith('.xlsx') ? 'xlsx' : 'csv';

  if (fileType === 'xlsx') return { fileType, sizeBytes: fileBuffer.length, parsed: await parseXlsx(fileBuffer) };
  return { fileType: 'csv', sizeBytes: fileBuffer.length, parsed: parseCsv(fileBuffer.toString('utf8')) };
};

const mapHeaders = ({ type, receivedHeaders, cfg, manualMapping = {} }) => {
  const aliases = HEADER_ALIASES[type] || {};
  const normalizedReceived = receivedHeaders.map(normalizeHeader);
  const usedIndexes = new Set();
  const fieldIndexMap = {};

  Object.entries(manualMapping || {}).forEach(([sourceHeader, targetField]) => {
    if (!cfg.headers.includes(targetField)) return;
    const sourceIndex = receivedHeaders.findIndex((header) => header === sourceHeader);
    if (sourceIndex >= 0 && !usedIndexes.has(sourceIndex)) {
      usedIndexes.add(sourceIndex);
      fieldIndexMap[targetField] = sourceIndex;
    }
  });

  cfg.headers.forEach((field) => {
    if (typeof fieldIndexMap[field] === 'number') return;
    const normalizedCandidates = [field, ...(aliases[field] || [])].map(normalizeHeader);
    const index = normalizedReceived.findIndex((header, idx) => !usedIndexes.has(idx) && normalizedCandidates.includes(header));
    if (index >= 0) {
      usedIndexes.add(index);
      fieldIndexMap[field] = index;
    }
  });

  const requiredFields = getRequiredFields(type);
  const missingRequired = requiredFields.filter((field) => typeof fieldIndexMap[field] !== 'number');
  return { fieldIndexMap, missingRequired };
};

const buildRowObject = (fieldIndexMap, values) => Object.entries(fieldIndexMap).reduce((acc, [field, index]) => {
  acc[field] = String(values[index] || '').trim();
  return acc;
}, {});

const isEmptyRow = (rowObj) => Object.values(rowObj).every((value) => !String(value || '').trim());
const escapeRegExp = (value) => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalizeTeamRole = (role) => {
  const normalizedRole = String(role || '').trim().toLowerCase();
  if (normalizedRole === 'admin') return 'Admin';
  if (normalizedRole === 'user') return 'Employee';
  return null;
};

const parsePipeList = (value) => [...new Set(
  String(value || '')
    .split('|')
    .map((entry) => String(entry || '').trim())
    .filter(Boolean),
)];

const fetchExistingLookup = async ({ type, firmId }) => {
  if (type === 'clients') {
    const existing = await Client.find({ firmId, status: { $ne: 'deleted' } }).select('businessEmail').lean();
    return new Set(existing.map((entry) => String(entry.businessEmail || '').trim().toLowerCase()).filter(Boolean));
  }
  if (type === 'categories') {
    const [existing, teams, qcTeams] = await Promise.all([
      Category.find({ firmId, isDeleted: { $ne: true } })
        .select('name isActive workbasketId qcWorkbasketId subcategories.name subcategories.workbasketId subcategories.qcWorkbasketId')
        .lean(),
      Team.find({ firmId, isActive: true, type: 'PRIMARY' }).select('_id name').lean(),
      Team.find({ firmId, type: 'QC', parentWorkbasketId: { $ne: null } }).select('_id isActive parentWorkbasketId').lean(),
    ]);
    const categorySet = new Set();
    const categoryStateMap = new Map();
    const categorySubcategorySet = new Set();
    const workbasketByName = new Map();
    const workbasketById = new Map();
    const qcWorkbasketByPrimaryId = new Map();
    const inactiveQcPrimaryIds = new Set();

    qcTeams.forEach((qc) => {
      const parentId = String(qc.parentWorkbasketId || '');
      if (!parentId) return;
      if (qc.isActive === false) {
        inactiveQcPrimaryIds.add(parentId);
      } else {
        qcWorkbasketByPrimaryId.set(parentId, String(qc._id));
      }
    });

    existing.forEach((entry) => {
      const categoryKey = String(entry.name || '').trim().toLowerCase();
      if (!categoryKey) return;
      categorySet.add(categoryKey);
      categoryStateMap.set(categoryKey, Boolean(entry.isActive));

      (entry.subcategories || []).forEach((subcategory) => {
        const subcategoryKey = String(subcategory?.name || '').trim().toLowerCase();
        if (!subcategoryKey) return;
        categorySubcategorySet.add(`${categoryKey}::${subcategoryKey}`);
      });
    });

    teams.forEach((team) => {
      const nameKey = String(team.name || '').trim().toLowerCase();
      if (nameKey) workbasketByName.set(nameKey, String(team._id));
      workbasketById.set(String(team._id), String(team._id));
    });

    return {
      categorySet,
      categoryStateMap,
      categorySubcategorySet,
      workbasketByName,
      workbasketById,
      qcWorkbasketByPrimaryId,
      inactiveQcPrimaryIds,
    };
  }
  if (type === 'team') {
    const [existingUsers, teams, clients] = await Promise.all([
      User.find({ firmId, status: { $ne: 'deleted' } }).select('email').lean(),
      Team.find({ firmId, isActive: true, type: 'PRIMARY' }).select('_id name').lean(),
      Client.find({ firmId, status: { $ne: 'deleted' }, isActive: true }).select('_id clientId businessEmail').lean(),
    ]);

    const userEmailSet = new Set(existingUsers.map((entry) => String(entry.email || '').trim().toLowerCase()).filter(Boolean));
    const workbasketByName = new Map();
    const workbasketById = new Map();
    teams.forEach((team) => {
      const id = String(team._id);
      const key = String(team.name || '').trim().toLowerCase();
      if (key) workbasketByName.set(key, id);
      workbasketById.set(id, id);
    });
    const clientByClientId = new Map();
    const clientByEmail = new Map();
    clients.forEach((client) => {
      const id = String(client._id);
      const clientIdKey = String(client.clientId || '').trim().toLowerCase();
      const emailKey = String(client.businessEmail || '').trim().toLowerCase();
      if (clientIdKey) clientByClientId.set(clientIdKey, id);
      if (emailKey) clientByEmail.set(emailKey, id);
    });

    return {
      userEmailSet,
      workbasketByName,
      workbasketById,
      clientByClientId,
      clientByEmail,
    };
  }
  const existing = await User.find({ firmId, status: { $ne: 'deleted' } }).select('email').lean();
  return new Set(existing.map((entry) => String(entry.email || '').trim().toLowerCase()).filter(Boolean));
};

const validateRows = async ({ type, parsedRows, fieldIndexMap, firmId, duplicateMode = 'skip' }) => {
  const cfg = TYPE_CONFIG[type];
  const valid = [];
  const invalid = [];
  const skipped = [];
  const seen = new Set();
  const existingLookup = await fetchExistingLookup({ type, firmId });

  parsedRows.forEach(({ rowNumber, values }) => {
    const row = buildRowObject(fieldIndexMap, values);
    if (isEmptyRow(row)) return;

    const schemaErrors = validateSchemaRow(row, type);
    if (schemaErrors.length > 0) {
      invalid.push({ row: rowNumber, error: schemaErrors.join(', ') });
      return;
    }
    if (type === 'team') {
      const normalizedRole = normalizeTeamRole(row.role);
      if (!normalizedRole) {
        invalid.push({ row: rowNumber, error: 'Invalid role. Allowed: Admin, User' });
        return;
      }
      row.role = normalizedRole;
    }

    if (type === 'categories') {
      const categoryKey = String(row.category || '').trim().toLowerCase();
      const subcategoryKey = String(row.subcategory || '').trim().toLowerCase();
      const workbasketRaw = String(row.workbasket || '').trim();
      const workbasketKey = workbasketRaw.toLowerCase();
      const pairKey = `${categoryKey}::${subcategoryKey}`;
      const categoryExists = existingLookup.categorySet.has(categoryKey);
      const subcategoryExists = subcategoryKey ? existingLookup.categorySubcategorySet.has(pairKey) : false;
      const categoryIsActive = existingLookup.categoryStateMap.get(categoryKey);
      const mappedWorkbasketId = existingLookup.workbasketById.get(workbasketRaw)
        || existingLookup.workbasketByName.get(workbasketKey);

      if (!mappedWorkbasketId) {
        invalid.push({ row: rowNumber, error: `Workbasket "${workbasketRaw}" does not exist or is inactive` });
        return;
      }
      if (existingLookup.inactiveQcPrimaryIds?.has(mappedWorkbasketId)) {
        invalid.push({ row: rowNumber, error: `Linked QC workbasket for "${workbasketRaw}" is inactive` });
        return;
      }
      const mappedQcWorkbasketId = existingLookup.qcWorkbasketByPrimaryId?.get(mappedWorkbasketId) || null;

      if (seen.has(pairKey)) {
        invalid.push({ row: rowNumber, error: 'Duplicate category/subcategory row in file' });
        return;
      }

      if (categoryExists && categoryIsActive === false) {
        invalid.push({
          row: rowNumber,
          error: 'Category already exists but is inactive. Activate it from Category Management.',
        });
        return;
      }

      if ((categoryExists && !subcategoryKey) || subcategoryExists) {
        if (duplicateMode === 'fail') {
          invalid.push({ row: rowNumber, error: 'Category/subcategory already exists' });
          return;
        }
        if (duplicateMode === 'skip') {
          skipped.push({ row: rowNumber, reason: 'Skipped existing category/subcategory' });
          return;
        }
      }

      seen.add(pairKey);
      valid.push({
        rowNumber,
        data: {
          category: String(row.category || '').trim(),
          subcategory: String(row.subcategory || '').trim(),
          workbasketId: mappedWorkbasketId,
          qcWorkbasketId: mappedQcWorkbasketId,
          workbasket: workbasketRaw,
        },
        dedupeKey: categoryKey,
        action: categoryExists ? 'add_subcategory' : 'create_category',
      });
      return;
    }

    if (type === 'team') {
      const workbasketValues = parsePipeList(row.workbaskets);
      const mappedTeamIds = workbasketValues.map((entry) => {
        const normalized = entry.toLowerCase();
        return existingLookup.workbasketById.get(entry) || existingLookup.workbasketByName.get(normalized) || null;
      });
      if (mappedTeamIds.length === 0 || mappedTeamIds.some((entry) => !entry)) {
        invalid.push({
          row: rowNumber,
          error: `Invalid workbaskets. Use active workbasket names or ids separated by "|".`,
        });
        return;
      }

      const clientValues = parsePipeList(row.clients);
      const mappedClientIds = clientValues.map((entry) => {
        const normalized = entry.toLowerCase();
        return existingLookup.clientByClientId.get(normalized) || existingLookup.clientByEmail.get(normalized) || null;
      });
      if (mappedClientIds.some((entry) => !entry)) {
        invalid.push({
          row: rowNumber,
          error: 'One or more clients are invalid. Use active clientId or businessEmail values separated by "|".',
        });
        return;
      }

      row.teamIds = mappedTeamIds;
      row.restrictedClientIds = mappedClientIds;
    }

    const dedupeField = cfg.duplicateKey;
    const dedupeKey = String(row[dedupeField] || '').trim().toLowerCase();
    if (!dedupeKey) {
      invalid.push({ row: rowNumber, error: `Missing dedupe field: ${dedupeField}` });
      return;
    }

    if (seen.has(dedupeKey)) {
      invalid.push({ row: rowNumber, error: `Duplicate row in file (${dedupeField})` });
      return;
    }

    const exists = type === 'team'
      ? existingLookup.userEmailSet.has(dedupeKey)
      : existingLookup.has(dedupeKey);
    if (exists && duplicateMode === 'fail') {
      invalid.push({ row: rowNumber, error: `Already exists (${dedupeField})` });
      return;
    }
    if (exists && duplicateMode === 'skip') {
      skipped.push({ row: rowNumber, reason: `Skipped existing (${dedupeField})` });
      return;
    }

    seen.add(dedupeKey);
    valid.push({ rowNumber, data: row, dedupeKey, action: exists ? 'update' : 'create' });
  });

  return { valid, invalid, skipped };
};

const ensureTypeAndPermission = (req, res) => {
  const type = String(req.params.type || '').trim().toLowerCase();
  const cfg = TYPE_CONFIG[type];

  if (!cfg) {
    res.status(400).json({ success: false, message: 'Invalid bulk upload type' });
    return null;
  }

  if (!Array.isArray(req.firmPermissions) || !req.firmPermissions.includes(cfg.permission)) {
    res.status(403).json({ success: false, message: 'Insufficient firm permissions' });
    return null;
  }

  return { type, cfg };
};

const processBulkRows = async ({ type, rows, user, duplicateMode, jobId = null }) => {
  const updateProgress = async (patch) => {
    if (!jobId) return;
    await BulkUploadJob.findByIdAndUpdate(jobId, patch);
  };

  await updateProgress({ status: 'processing' });

  let successCount = 0;
  let failureCount = 0;
  const results = [];
  const createdClients = [];
  const createdUsers = [];
  const categoryCache = new Map();
  const clientBulkOps = [];
  const teamBulkOps = [];
  const BATCH_SIZE = 500;
  let nextClientNumericSeq = null;

  if (type === 'categories' && rows.length > 0) {
    const categoryNames = [...new Set(rows.map(r => String(r.data && r.data.category ? r.data.category : '').trim()).filter(Boolean))];
    if (categoryNames.length > 0) {
      const existingCategories = await Category.find({
        firmId: user.firmId,
        isDeleted: { $ne: true },
        name: { $in: categoryNames.map(name => new RegExp(`^${escapeRegExp(name)}$`, 'i')) },
      });
      for (const cat of existingCategories) {
        categoryCache.set(String(cat.name).toLowerCase(), cat);
      }
    }
  }

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];

    try {
      if (type === 'categories') {
        const categoryName = String(row.data.category || '').trim();
        const subcategoryName = String(row.data.subcategory || '').trim();
        const categoryKey = categoryName.toLowerCase();
        let resolvedQcWorkbasketId = row.data.qcWorkbasketId || null;

        if (row.data.workbasketId && !resolvedQcWorkbasketId) {
          const ensuredQc = await ensureLinkedQcWorkbasket({
            firmId: user.firmId,
            primaryWorkbasket: {
              _id: row.data.workbasketId,
              name: row.data.workbasket || 'Workbasket',
              isActive: true,
            },
          });
          resolvedQcWorkbasketId = ensuredQc?._id ? String(ensuredQc._id) : null;
        }

        let categoryDoc = categoryCache.get(categoryKey);
        if (!categoryDoc) {
          categoryDoc = {
            _id: new mongoose.Types.ObjectId(),
            firmId: user.firmId,
            name: categoryName,
            workbasketId: row.data.workbasketId || null,
            qcWorkbasketId: resolvedQcWorkbasketId || null,
            isActive: true,
            subcategories: [],
            isNew: true,
          };
          categoryCache.set(categoryKey, categoryDoc);
        } else if (!categoryDoc.workbasketId && row.data.workbasketId) {
          categoryDoc.workbasketId = row.data.workbasketId;
          categoryDoc.qcWorkbasketId = resolvedQcWorkbasketId || null;
          if (!subcategoryName) await categoryDoc.save();
        }

        if (subcategoryName) {
          const existingSubcategory = (categoryDoc.subcategories || [])
            .find((entry) => String(entry.name || '').trim().toLowerCase() === subcategoryName.toLowerCase());

          if (!existingSubcategory) {
            categoryDoc.subcategories.push({
              id: new mongoose.Types.ObjectId().toString(),
              name: subcategoryName,
              workbasketId: row.data.workbasketId || null,
              qcWorkbasketId: resolvedQcWorkbasketId || null,
              isActive: true,
            });
            categoryDoc.isModified = true;
          }
        }
      }

      if (type === 'clients') {
        if (row.action === 'update') {
          clientBulkOps.push({
            meta: { rowNumber: row.rowNumber, action: row.action },
            op: {
              updateOne: {
                filter: { firmId: user.firmId, businessEmail: row.dedupeKey, status: { $ne: 'deleted' } },
                update: {
                  $set: {
                    ...row.data,
                    businessAddress: row.data.businessAddress || 'N/A',
                    primaryContactNumber: row.data.primaryContactNumber || 'N/A',
                    businessEmail: row.data.businessEmail.trim().toLowerCase(),
                    updatedAt: new Date(),
                  },
                },
              }
            }
          });
        } else {
          let clientId;
          if (nextClientNumericSeq === null) {
            clientId = await generateNextClientId(user.firmId);
            nextClientNumericSeq = parseInt(clientId.slice(1), 10);
          } else {
            nextClientNumericSeq += 1;
            clientId = `C${String(nextClientNumericSeq).padStart(6, '0')}`;
          }
          clientBulkOps.push({
            meta: { rowNumber: row.rowNumber, action: row.action, clientId, email: row.data.businessEmail.trim().toLowerCase() },
            op: {
              insertOne: {
                document: {
                  ...row.data,
                  clientId,
                  firmId: user.firmId,
                  createdByXid: user.xID,
                  createdBy: user.email,
                  businessAddress: row.data.businessAddress || 'N/A',
                  primaryContactNumber: row.data.primaryContactNumber || 'N/A',
                  businessEmail: row.data.businessEmail.trim().toLowerCase(),
                  isSystemClient: false,
                  isActive: true,
                  status: 'ACTIVE',
                  previousBusinessNames: [],
                  createdAt: new Date(),
                  updatedAt: new Date(),
                }
              }
            }
          });
        }
      }

      if (type === 'team') {
        if (row.action === 'update') {
          teamBulkOps.push({
            meta: { rowNumber: row.rowNumber, action: row.action },
            op: {
              updateOne: {
                filter: { firmId: user.firmId, email: row.dedupeKey, status: { $ne: 'deleted' } },
                update: {
                  $set: {
                    name: row.data.name.trim(),
                    role: row.data.role,
                    department: String(row.data.department || '').trim() || undefined,
                    teamIds: row.data.teamIds || [],
                    teamId: Array.isArray(row.data.teamIds) && row.data.teamIds.length > 0 ? row.data.teamIds[0] : null,
                    restrictedClientIds: row.data.restrictedClientIds || [],
                    updatedAt: new Date(),
                  },
                },
              }
            }
          });
        } else {
          const xID = await xIDGenerator.generateNextXID(user.firmId);
          const newUserId = new mongoose.Types.ObjectId();
          teamBulkOps.push({
            meta: { rowNumber: row.rowNumber, action: row.action, _id: newUserId, xID, email: row.data.email.trim().toLowerCase() },
            op: {
              insertOne: {
                document: {
                  _id: newUserId,
                  id: crypto.randomUUID(),
                  xID,
                  xid: xID,
                  name: row.data.name.trim(),
                  email: row.data.email.trim().toLowerCase(),
                  role: row.data.role,
                  department: String(row.data.department || '').trim() || undefined,
                  teamIds: row.data.teamIds || [],
                  teamId: Array.isArray(row.data.teamIds) && row.data.teamIds.length > 0 ? row.data.teamIds[0] : null,
                  firmId: user.firmId,
                  defaultClientId: user.defaultClientId || null,
                  restrictedClientIds: row.data.restrictedClientIds || [],
                  allowedCategories: [],
                  isActive: false,
                  status: 'invited',
                  mustSetPassword: true,
                  passwordSet: false,
                  inviteSentAt: null,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                }
              }
            }
          });
        }
      }

      if (type === 'categories') {
        successCount += 1;
        results.push({ row: row.rowNumber, status: row.action });
      }
    } catch (error) {
      failureCount += 1;
      results.push({ row: row.rowNumber, status: 'failed', error: error.message });
    }

    if (type === 'clients' && clientBulkOps.length >= BATCH_SIZE) {
      try {
        const ops = clientBulkOps.map(item => item.op);
        const res = await Client.collection.bulkWrite(ops, { ordered: false });
        // Since we map strictly 1:1, we will approximate success/failures.
        // In ordered: false, if there are errors, an exception is thrown with writeErrors.
        // Mongoose 6+ and Mongo driver 4+ return detailed results on success
        successCount += (res.insertedCount || 0) + (res.modifiedCount || 0) + (res.upsertedCount || 0);
        clientBulkOps.forEach(item => {
           results.push({ row: item.meta.rowNumber, status: item.meta.action });
           if (item.meta.action === 'create') {
              createdClients.push({ clientId: item.meta.clientId, businessEmail: item.meta.email });
           }
        });
        clientBulkOps.length = 0;
      } catch (error) {
        log.error('[BULK_UPLOAD] Batch bulkWrite failed for clients', error);
        if (error.writeErrors) {
          failureCount += error.writeErrors.length;
          const successfulOps = clientBulkOps.length - error.writeErrors.length;
          successCount += successfulOps > 0 ? successfulOps : 0;
          // Approximate pushing results
          clientBulkOps.forEach((item, i) => {
             // simplified handling for batch errors to avoid mapping exact indexes which is complex
             if (i < successfulOps) {
                 results.push({ row: item.meta.rowNumber, status: item.meta.action });
             } else {
                 results.push({ row: item.meta.rowNumber, status: 'failed', error: 'Bulk write error' });
             }
          });
        } else {
          failureCount += clientBulkOps.length;
          clientBulkOps.forEach(item => results.push({ row: item.meta.rowNumber, status: 'failed', error: error.message }));
        }
        clientBulkOps.length = 0;
      }
    }

    if (type === 'team' && teamBulkOps.length >= BATCH_SIZE) {
      try {
        const ops = teamBulkOps.map(item => item.op);
        const res = await User.collection.bulkWrite(ops, { ordered: false });
        successCount += (res.insertedCount || 0) + (res.modifiedCount || 0) + (res.upsertedCount || 0);
        teamBulkOps.forEach(item => {
           results.push({ row: item.meta.rowNumber, status: item.meta.action });
           if (item.meta.action === 'create') {
              createdUsers.push({ _id: item.meta._id, xID: item.meta.xID, email: item.meta.email });
           }
        });
        teamBulkOps.length = 0;
      } catch (error) {
        log.error('[BULK_UPLOAD] Batch bulkWrite failed for team', error);
        if (error.writeErrors) {
          failureCount += error.writeErrors.length;
          const successfulOps = teamBulkOps.length - error.writeErrors.length;
          successCount += successfulOps > 0 ? successfulOps : 0;
          teamBulkOps.forEach((item, i) => {
             if (i < successfulOps) {
                 results.push({ row: item.meta.rowNumber, status: item.meta.action });
             } else {
                 results.push({ row: item.meta.rowNumber, status: 'failed', error: 'Bulk write error' });
             }
          });
        } else {
          failureCount += teamBulkOps.length;
          teamBulkOps.forEach(item => results.push({ row: item.meta.rowNumber, status: 'failed', error: error.message }));
        }
        teamBulkOps.length = 0;
      }
    }

    if (type === 'categories' || (index + 1) % BATCH_SIZE === 0) {
      await updateProgress({
        processed: index + 1,
        successCount,
        failureCount,
        results: results.slice(-200),
      });
    }
  }

  if (type === 'categories' && categoryCache.size > 0) {
    const categoryBulkOps = [];
    for (const categoryDoc of categoryCache.values()) {
      if (categoryDoc.isNew) {
        categoryBulkOps.push({
          insertOne: {
            document: {
              _id: categoryDoc._id,
              firmId: categoryDoc.firmId,
              name: categoryDoc.name,
              isActive: categoryDoc.isActive,
              subcategories: categoryDoc.subcategories,
            }
          }
        });
      } else if (categoryDoc.isModified) {
        categoryBulkOps.push({
          updateOne: {
            filter: { _id: categoryDoc._id },
            update: { $set: { subcategories: categoryDoc.subcategories } }
          }
        });
      }
    }
    if (categoryBulkOps.length > 0) {
      try {
        await Category.bulkWrite(categoryBulkOps, { ordered: false });
      } catch (error) {
        log.error('[BULK_UPLOAD] Final bulkWrite failed for categories', error);
      }
    }
  }

  if (type === 'clients' && clientBulkOps.length > 0) {
    try {
      const ops = clientBulkOps.map(item => item.op);
      const res = await Client.collection.bulkWrite(ops, { ordered: false });
      successCount += (res.insertedCount || 0) + (res.modifiedCount || 0) + (res.upsertedCount || 0);
      clientBulkOps.forEach(item => {
         results.push({ row: item.meta.rowNumber, status: item.meta.action });
         if (item.meta.action === 'create') {
            createdClients.push({ clientId: item.meta.clientId, businessEmail: item.meta.email });
         }
      });
    } catch (error) {
      log.error('[BULK_UPLOAD] Final bulkWrite failed for clients', error);
      if (error.writeErrors) {
        failureCount += error.writeErrors.length;
        const successfulOps = clientBulkOps.length - error.writeErrors.length;
        successCount += successfulOps > 0 ? successfulOps : 0;
        clientBulkOps.forEach((item, i) => {
           if (i < successfulOps) {
               results.push({ row: item.meta.rowNumber, status: item.meta.action });
           } else {
               results.push({ row: item.meta.rowNumber, status: 'failed', error: 'Bulk write error' });
           }
        });
      } else {
        failureCount += clientBulkOps.length;
        clientBulkOps.forEach(item => results.push({ row: item.meta.rowNumber, status: 'failed', error: error.message }));
      }
    }
  }

  if (type === 'team' && teamBulkOps.length > 0) {
    try {
      const ops = teamBulkOps.map(item => item.op);
      const res = await User.collection.bulkWrite(ops, { ordered: false });
      successCount += (res.insertedCount || 0) + (res.modifiedCount || 0) + (res.upsertedCount || 0);
      teamBulkOps.forEach(item => {
         results.push({ row: item.meta.rowNumber, status: item.meta.action });
         if (item.meta.action === 'create') {
            createdUsers.push({ _id: item.meta._id, xID: item.meta.xID, email: item.meta.email });
         }
      });
    } catch (error) {
      log.error('[BULK_UPLOAD] Final bulkWrite failed for team', error);
      if (error.writeErrors) {
        failureCount += error.writeErrors.length;
        const successfulOps = teamBulkOps.length - error.writeErrors.length;
        successCount += successfulOps > 0 ? successfulOps : 0;
        teamBulkOps.forEach((item, i) => {
           if (i < successfulOps) {
               results.push({ row: item.meta.rowNumber, status: item.meta.action });
           } else {
               results.push({ row: item.meta.rowNumber, status: 'failed', error: 'Bulk write error' });
           }
        });
      } else {
        failureCount += teamBulkOps.length;
        teamBulkOps.forEach(item => results.push({ row: item.meta.rowNumber, status: 'failed', error: error.message }));
      }
    }
  }

  if (jobId) {
    await updateProgress({
      status: failureCount > 0 && successCount === 0 ? 'failed' : 'completed',
      processed: rows.length,
      successCount,
      failureCount,
      duplicateMode,
      results: results.slice(-500),
    });
  }

  setImmediate(() => {
    try {
      eventBus.emit('bulkUpload.completed', {
        type,
        successCount,
        failureCount,
        user,
        createdClients,
        createdUsers,
      });
    } catch (error) {
      log.error('[BULK_UPLOAD] Failed to emit completion event', {
        type,
        firmId: user?.firmId,
        error: error.message,
      });
    }
  });

  return { successCount, failureCount, results };
};

const previewBulkUpload = async (req, res) => {
  const resolved = ensureTypeAndPermission(req, res);
  if (!resolved) return;

  const { type, cfg } = resolved;
  const duplicateMode = resolveDuplicateMode(req.body?.duplicateMode);
  const effectiveDuplicateMode = resolveEffectiveDuplicateMode({ type, duplicateMode });

  const { sizeBytes, fileType, parsed } = await resolveInputData(req.body || {});

  if (!fileType) {
    return res.status(400).json({ success: false, message: 'CSV/XLSX content is required' });
  }

  if (sizeBytes > MAX_FILE_SIZE_BYTES) {
    return res.status(400).json({ success: false, message: 'File exceeds 5MB limit' });
  }

  const { headers, rows } = parsed;

  if (!headers.length) {
    return res.status(400).json({ success: false, message: 'Missing file headers' });
  }

  const { fieldIndexMap, missingRequired } = mapHeaders({
    type,
    receivedHeaders: headers,
    cfg,
    manualMapping: req.body?.headerMapping || {},
  });
  if (missingRequired.length) {
    return res.status(400).json({
      success: false,
      error: 'Missing required fields',
      missing: missingRequired,
      received: headers,
    });
  }

  const { valid, invalid, skipped } = await validateRows({
    type,
    parsedRows: rows,
    fieldIndexMap,
    firmId: req.user.firmId,
    duplicateMode: effectiveDuplicateMode,
  });

  return res.json({
    success: true,
    data: {
      type,
      fileType,
      headers: cfg.headers,
      receivedHeaders: headers,
      fieldIndexMap,
      valid,
      invalid,
      skipped,
      summary: {
        totalRows: rows.length,
        validRows: valid.length,
        invalidRows: invalid.length,
        skippedRows: skipped.length,
      },
    },
  });
};

const confirmBulkUpload = async (req, res) => {
  const resolved = ensureTypeAndPermission(req, res);
  if (!resolved) return;

  const { type } = resolved;
  const duplicateMode = resolveDuplicateMode(req.body?.duplicateMode);
  const effectiveDuplicateMode = resolveEffectiveDuplicateMode({
    type,
    duplicateMode,
    effectiveDuplicateMode: req.body?.effectiveDuplicateMode,
  });
  let rows = Array.isArray(req.body?.rows) ? req.body.rows : [];

  if (req.body?.sourcePayload && typeof req.body.sourcePayload === 'object') {
    const { sizeBytes, fileType, parsed } = await resolveInputData(req.body.sourcePayload);
    if (!fileType) {
      return res.status(400).json({ success: false, message: 'CSV/XLSX content is required' });
    }
    if (sizeBytes > MAX_FILE_SIZE_BYTES) {
      return res.status(400).json({ success: false, message: 'File exceeds 5MB limit' });
    }
    const { headers, rows: parsedRows } = parsed;
    const { fieldIndexMap, missingRequired } = mapHeaders({
      type,
      receivedHeaders: headers,
      cfg: TYPE_CONFIG[type],
      manualMapping: req.body?.sourcePayload?.headerMapping || {},
    });
    if (missingRequired.length) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields',
        missing: missingRequired,
      });
    }
    const validated = await validateRows({
      type,
      parsedRows,
      fieldIndexMap,
      firmId: req.user.firmId,
      duplicateMode: effectiveDuplicateMode,
    });
    if (validated.invalid.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Bulk upload validation failed. Fix all invalid rows before importing.',
        errors: validated.invalid.slice(0, 100),
      });
    }
    rows = validated.valid;
  }

  const invalidCount = Number(req.body?.validationSummary?.invalidRows || 0);
  if (invalidCount > 0) {
    return res.status(400).json({
      success: false,
      message: 'Bulk upload validation failed. Fix all invalid rows before importing.',
    });
  }

  if (!rows.length) {
    return res.status(400).json({ success: false, message: 'No valid rows provided for import' });
  }

  const shouldAsync = Boolean(req.body?.async) || rows.length >= ASYNC_ROW_THRESHOLD;

  if (!shouldAsync) {
    const { successCount, results } = await processBulkRows({
      type,
      rows,
      user: req.user,
      duplicateMode: effectiveDuplicateMode,
    });
    await safeLogBulkMutation(req, {
      description: `Bulk upload completed (${type}) with ${successCount}/${rows.length} successful row(s)`,
      metadata: {
        action: 'BULK_UPLOAD_COMPLETED_SYNC',
        type,
        duplicateMode: effectiveDuplicateMode,
        totalRows: rows.length,
        successCount,
        failureCount: results.filter((entry) => entry.status === 'failed').length,
      },
    });
    return res.status(201).json({
      success: true,
      data: {
        inserted: successCount,
        invalid: results.filter((entry) => entry.status === 'failed'),
      },
      message: successCount < rows.length
        ? 'Bulk import completed with partial success'
        : 'Bulk import completed successfully',
    });
  }

  const job = await BulkUploadJob.create({
    type,
    status: 'pending',
    total: rows.length,
    processed: 0,
    successCount: 0,
    failureCount: 0,
    duplicateMode: effectiveDuplicateMode,
    results: [],
    createdBy: {
      userId: req.user._id,
      firmId: req.user.firmId,
      email: req.user.email,
      xID: req.user.xID,
    },
  });

  const enqueueResult = await enqueueBulkUploadJob({
    type,
    rows,
    user: {
      firmId: req.user.firmId,
      email: req.user.email,
      xID: req.user.xID,
      defaultClientId: req.user.defaultClientId,
    },
    duplicateMode: effectiveDuplicateMode,
    jobId: job._id,
  });

  if (!enqueueResult?.queued) {
    await BulkUploadJob.findByIdAndUpdate(job._id, {
      status: 'failed',
      errorMessage: enqueueResult?.error?.message || 'Queue unavailable: REDIS_URL is not configured',
    });

    return res.status(503).json({
      success: false,
      message: 'Failed to enqueue bulk import job',
    });
  }

  await safeLogBulkMutation(req, {
    description: `Bulk upload queued (${type}) with ${rows.length} row(s)`,
    metadata: {
      action: 'BULK_UPLOAD_QUEUED',
      type,
      duplicateMode: effectiveDuplicateMode,
      totalRows: rows.length,
      jobId: job._id?.toString(),
    },
  });

  return res.status(202).json({
    success: true,
    data: {
      jobId: job._id,
      status: 'processing',
    },
    message: 'Bulk import started',
  });
};

const getBulkUploadJobStatus = async (req, res) => {
  const { jobId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(jobId)) {
    return res.status(400).json({ success: false, message: 'Invalid job id' });
  }

  const job = await BulkUploadJob.findOne({
    _id: jobId,
    'createdBy.firmId': req.user.firmId,
  }).lean();

  if (!job) {
    return res.status(404).json({ success: false, message: 'Job not found' });
  }

  const progress = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;
  return res.json({
    success: true,
    data: {
      status: job.status,
      progress,
      success: job.successCount,
      failed: job.failureCount,
      total: job.total,
      processed: job.processed,
      results: job.results || [],
    },
  });
};

module.exports = {
  previewBulkUpload,
  confirmBulkUpload,
  getBulkUploadJobStatus,
  TYPE_CONFIG,
  processBulkRows,
};
