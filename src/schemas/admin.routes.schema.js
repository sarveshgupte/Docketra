const { z, nonEmptyString, objectIdString, xidString, clientIdString, queryBoolean } = require('./common');

const objectIdOrString = z.union([objectIdString, nonEmptyString]);
const deadlineRuleSchema = z.object({
  mode: z.enum(['NONE', 'TAT_DAYS', 'FIXED_DAY_NEXT_MONTH', 'MANUAL_DATE_REQUIRED', 'EVENT_DATE_OFFSET']).optional(),
  tatDays: z.coerce.number().min(0).optional(),
  fixedDayOfMonth: z.coerce.number().int().min(1).max(31).optional(),
  eventOffsetDays: z.coerce.number().optional(),
  label: z.string().trim().optional(),
  note: z.string().trim().optional(),
  allowManualOverride: z.boolean().optional(),
}).optional();
const checklistTemplateItemSchema = z.object({
  id: nonEmptyString,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  required: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
  defaultAssigneeXID: z.string().trim().min(1).max(120).optional(),
  dueOffsetDays: z.coerce.number().int().min(0).optional(),
}).strict();


const sopLinkSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200),
  url: z.string().trim().max(2048).regex(/^https?:\/\//i, 'URL must start with http:// or https://'),
  description: z.string().trim().max(1000).optional(),
  type: z.enum(['portal', 'reference', 'template', 'internal', 'other']).optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
}).strict();

const sopFileSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(255),
  size: z.coerce.number().int().min(0),
  storageProvider: z.string().trim().min(1).max(64),
  storageFileId: z.string().trim().max(512).nullable().optional(),
  objectKey: z.string().trim().max(1024).nullable().optional(),
  webViewLink: z.string().trim().max(2048).nullable().optional(),
  uploadedAt: z.coerce.date().optional(),
  uploadedByXID: z.string().trim().max(120).nullable().optional(),
  uploadedByName: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(1000).optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
}).strict();

const subcategorySopSchema = z.object({
  title: z.string().max(200).optional(),
  body: z.string().max(10000).optional(),
  format: z.enum(['plain_text', 'markdown']).optional(),
  lastUpdatedByXID: z.string().trim().optional(),
  links: z.array(sopLinkSchema).max(25).optional(),
  files: z.array(sopFileSchema).max(50).optional(),
}).strict().optional();

const passthroughQuery = z.object({}).passthrough();
const passthroughBody = z.object({}).passthrough();
const cmsIntakeSettingsBody = z.object({
  autoCreateClient: z.boolean(),
  autoCreateDocket: z.boolean(),
  intakeApiEnabled: z.boolean(),
  defaultCategoryId: objectIdString.nullable().optional(),
  defaultSubcategoryId: z.string().trim().min(1).max(120).nullable().optional(),
  defaultWorkbasketId: objectIdString.nullable().optional(),
  defaultPriority: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable().optional(),
  defaultAssignee: xidString.nullable().optional(),
}).strict();

const firmSettingsBody = z.object({
  firm: z.object({
    practiceType: z.string().trim().min(1).max(120).optional(),
    slaDefaultDays: z.coerce.number().int().min(1).max(365).optional(),
    slaWorkingDays: z.array(z.coerce.number().int().min(1).max(7)).min(1).max(7).optional(),
    slaHolidayDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(500).optional(),
    slaWorkingDateOverrides: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(500).optional(),
    calendarReminderLeadDays: z.coerce.number().int().min(0).max(30).optional(),
    escalationInactivityThresholdHours: z.coerce.number().int().min(1).max(24 * 365).optional(),
    workloadThreshold: z.coerce.number().int().min(1).max(1000).optional(),
    enablePerformanceView: z.boolean().optional(),
    enableEscalationView: z.boolean().optional(),
    enableBulkActions: z.boolean().optional(),
    brandLogoUrl: z.string().trim().max(2048).optional(),
    strictFirmOwnedStorage: z.boolean().optional(),
    restrictTraineeDownloads: z.boolean().optional(),
    traineeLaptopShield: z.boolean().optional(),
    weeklyAuditDigestEnabled: z.boolean().optional(),
    precedentBriefsEnabled: z.boolean().optional(),
    aiVerificationEnabled: z.boolean().optional(),
    eodDigestEnabled: z.boolean().optional(),
    eodDigestTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    skipWeekends: z.boolean().optional(),
    mcaGateway: z.object({
      provider: z.enum(['sandbox', 'surepass', 'karza', 'signzy']).optional(),
      apiKey: z.string().trim().max(500).optional(),
      apiUrl: z.string().trim().max(1000).optional(),
      cacheTtlDays: z.coerce.number().int().min(1).max(365).optional(),
    }).strict().optional(),
  }).strict().optional(),
  work: z.object({
    assignmentStrategy: z.enum(['manual', 'balanced']).optional(),
    statusWorkflowMode: z.enum(['flexible', 'strict']).optional(),
    autoAssignmentEnabled: z.boolean().optional(),
    highPrioritySlaDays: z.coerce.number().int().min(1).max(365).optional(),
    dueSoonWarningDays: z.coerce.number().int().min(1).max(365).optional(),
  }).strict().optional(),
}).strict();

const adminStorageUpdateBody = z.object({
  mode: z.enum(['docketra_managed', 'firm_connected']).optional(),
  provider: z.enum(['google_drive', 'onedrive']).nullable().optional(),
  google: z.object({
    rootFolderId: z.string().trim().min(1).max(512).optional(),
    driveId: z.string().trim().min(1).max(512).optional(),
    connectedEmail: z.string().trim().email().optional(),
  }).strict().optional(),
  onedrive: z.object({
    rootFolderId: z.string().trim().min(1).max(512).optional(),
    driveId: z.string().trim().min(1).max(512).optional(),
    connectedEmail: z.string().trim().email().optional(),
  }).strict().optional(),
}).strict();

module.exports = {
  'GET /stats': { query: passthroughQuery },

  'GET /clients': { query: passthroughQuery },
  'POST /clients': { body: passthroughBody },
  'PUT /clients/:clientId': {
    params: z.object({ clientId: clientIdString }),
    body: passthroughBody,
  },
  'PATCH /clients/:clientId/status': {
    params: z.object({ clientId: clientIdString }),
    body: z.object({
      isActive: z.boolean(),
      verificationToken: nonEmptyString,
    }).strict(),
  },
  'POST /clients/:clientId/change-name': {
    params: z.object({ clientId: clientIdString }),
    body: z.object({ legalName: nonEmptyString }).strict(),
  },
  'PUT /clients/:clientId/fact-sheet': {
    params: z.object({ clientId: clientIdString }),
    body: passthroughBody,
  },
  'POST /clients/:clientId/fact-sheet/files': {
    params: z.object({ clientId: clientIdString }),
    body: passthroughBody,
  },
  'DELETE /clients/:clientId/fact-sheet/files/:fileId': {
    params: z.object({ clientId: clientIdString, fileId: nonEmptyString }),
  },

  'GET /categories': {
    query: z.object({ activeOnly: queryBoolean.optional() }).passthrough(),
  },
  'POST /categories': {
    body: z.object({ name: nonEmptyString, workbasketId: objectIdString.optional(), qcWorkbasketId: objectIdString.optional(), defaultSlaDays: z.coerce.number().int().min(0).max(365).optional(), qcPercent: z.coerce.number().int().min(0).max(100).optional(), requiresRelatedEmployeeUser: z.boolean().optional() }).strict(),
  },
  'PUT /categories/:id': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({ name: nonEmptyString.optional(), workbasketId: objectIdString.optional(), qcWorkbasketId: objectIdString.optional(), defaultSlaDays: z.coerce.number().int().min(0).max(365).optional(), qcPercent: z.coerce.number().int().min(0).max(100).optional(), requiresRelatedEmployeeUser: z.boolean().optional() }).strict(),
  },
  'PATCH /categories/:id/status': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({ isActive: z.boolean() }).strict(),
  },
  'POST /categories/:id/subcategories': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({ name: nonEmptyString, workbasketId: objectIdString, qcWorkbasketId: objectIdString.optional(), defaultSlaDays: z.coerce.number().int().min(0).max(365).optional(), qcPercent: z.coerce.number().int().min(0).max(100).optional(), requiresRelatedEmployeeUser: z.boolean().optional(), deadlineRule: deadlineRuleSchema, checklistTemplate: z.array(checklistTemplateItemSchema).optional(), sop: subcategorySopSchema }).strict(),
  },
  'PUT /categories/:id/subcategories/:subcategoryId': {
    params: z.object({ id: objectIdOrString, subcategoryId: nonEmptyString }),
    body: z.object({ name: nonEmptyString.optional(), workbasketId: objectIdString.optional(), qcWorkbasketId: objectIdString.optional(), defaultSlaDays: z.coerce.number().int().min(0).max(365).optional(), qcPercent: z.coerce.number().int().min(0).max(100).optional(), requiresRelatedEmployeeUser: z.boolean().optional(), deadlineRule: deadlineRuleSchema, checklistTemplate: z.array(checklistTemplateItemSchema).optional(), sop: subcategorySopSchema }).strict(),
  },
  'POST /categories/:id/subcategories/:subcategoryId/sop/files/upload-intent': {
    params: z.object({ id: objectIdOrString, subcategoryId: nonEmptyString }),
    body: z.object({
      fileName: nonEmptyString,
      mimeType: nonEmptyString,
      size: z.coerce.number().int().positive(),
    }).strict(),
  },
  'POST /categories/:id/subcategories/:subcategoryId/sop/files/finalize': {
    params: z.object({ id: objectIdOrString, subcategoryId: nonEmptyString }),
    body: z.object({
      uploadId: nonEmptyString.optional(),
      fileName: nonEmptyString,
      mimeType: nonEmptyString,
      size: z.coerce.number().int().positive(),
      checksum: z.string().trim().optional(),
      completion: z.object({
        providerFileId: z.string().trim().optional(),
        objectKey: z.string().trim().optional(),
      }).optional(),
    }).strict(),
  },
  'DELETE /categories/:id/subcategories/:subcategoryId/sop/files/:fileId': {
    params: z.object({ id: objectIdOrString, subcategoryId: nonEmptyString, fileId: nonEmptyString }),
  },
  'PATCH /categories/:id/subcategories/:subcategoryId/status': {
    params: z.object({ id: objectIdOrString, subcategoryId: nonEmptyString }),
    body: z.object({ isActive: z.boolean() }).strict(),
  },

  'GET /hierarchy': { query: passthroughQuery },
  'GET /audit-logs': {
    query: z.object({
      userId: objectIdOrString.optional(),
      actor: objectIdOrString.optional(),
      action: nonEmptyString.optional(),
      actionType: nonEmptyString.optional(),
      module: nonEmptyString.optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      targetEntity: nonEmptyString.optional(),
      severity: nonEmptyString.optional(),
      page: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
    }).passthrough(),
  },
  'GET /users': { query: passthroughQuery },
  'POST /users': { body: z.object({ name: nonEmptyString, email: z.string().trim().email(), role: z.enum(['ADMIN','MANAGER','USER']), teamIds: z.array(objectIdOrString).min(1), department: z.string().trim().max(120).optional(), assignQcWorkbaskets: z.boolean().optional(), qcSamplingRate: z.coerce.number().int().min(0).max(100).nullable().optional() }).strict() },
  'PUT /users/:xID/activate': {
    params: z.object({ xID: xidString }),
    body: z.object({}).strict(),
  },
  'PUT /users/:xID/deactivate': {
    params: z.object({ xID: xidString }),
    body: z.object({}).strict(),
  },
  'POST /users/:xID/resend-invite': {
    params: z.object({ xID: xidString }),
    body: z.object({}).strict(),
  },
  'POST /users/:xID/reset-password': {
    params: z.object({ xID: xidString }),
    body: z.object({}).strict(),
  },
  'PATCH /users/:xID/restrict-clients': {
    params: z.object({ xID: xidString }),
    body: z.union([
      z.object({
        accessMode: z.literal('ALL'),
      }).strict(),
      z.object({
        accessMode: z.literal('SELECTED'),
        clientIds: z.array(clientIdString).min(1),
      }).strict(),
    ]),
  },
  'PATCH /users/:xID/workbaskets': {
    params: z.object({ xID: xidString }),
    body: z.object({ teamIds: z.array(objectIdOrString).min(1), assignQcWorkbaskets: z.boolean().optional() }).strict(),
  },
  'PATCH /users/:xID/qc-sampling-rate': {
    params: z.object({ xID: xidString }),
    body: z.object({ qcSamplingRate: z.coerce.number().int().min(0).max(100).nullable().optional() }).strict(),
  },
  'POST /users/:xID/trainee-shield/otp': {
    params: z.object({ xID: xidString }),
    body: z.object({}).passthrough(),
  },
  'PATCH /users/:xID/trainee-shield': {
    params: z.object({ xID: xidString }),
    body: z.object({
      enabled: z.boolean().nullable().optional(),
      otp: z.string().trim().min(6).max(8).optional(),
      verificationToken: z.string().trim().optional(),
    }).strict(),
  },
  'PATCH /users/:id/hierarchy': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({
      adminId: objectIdOrString.nullish(),
      managerId: objectIdOrString.nullish(),
    }).strict(),
  },
  'GET /audit-logs/weekly-csv': {
    query: z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    }).passthrough(),
  },
  'POST /audit-logs/send-weekly-digest': {
    body: z.object({}).passthrough(),
  },
  'GET /firm-settings': { query: passthroughQuery },
  'GET /firm-settings/activity': { query: passthroughQuery },
  'GET /settings/audit': {
    query: z.object({
      key: z.string().trim().optional(),
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }).passthrough(),
  },
  'PUT /firm-settings': { body: firmSettingsBody },
  'GET /cms-intake-settings': { query: passthroughQuery },
  'PUT /cms-intake-settings': { body: cmsIntakeSettingsBody },
  'POST /cms-intake-settings/intake-api-key/regenerate': { body: z.object({}).strict() },
  'GET /workbaskets': { query: passthroughQuery },
  'POST /work-settings/default-routing': { body: z.object({}).strict() },
  'POST /workbaskets': {
    body: z.object({
      name: nonEmptyString.max(80, 'Workbasket name must be 80 characters or fewer'),
      managerId: objectIdString.nullish(),
    }).strict(),
  },
  'PUT /workbaskets/:workbasketId': {
    params: z.object({ workbasketId: objectIdOrString }),
    body: z.object({ name: nonEmptyString.max(80, 'Workbasket name must be 80 characters or fewer') }).strict(),
  },
  'PATCH /workbaskets/:workbasketId/status': {
    params: z.object({ workbasketId: objectIdOrString }),
    body: z.object({ isActive: z.boolean() }).strict(),
  },
  'POST /workbaskets/:workbasketId/qc-members': {
    params: z.object({ workbasketId: objectIdOrString }),
    body: z.object({ userId: objectIdOrString }).strict(),
  },
  'GET /workbaskets/:workbasketId/capacity': {
    params: z.object({ workbasketId: objectIdOrString }),
    query: passthroughQuery,
  },
  'GET /workbaskets/:workbasketId/dockets': {
    params: z.object({ workbasketId: objectIdOrString }),
    query: z.object({
      category: nonEmptyString.optional(),
      priority: nonEmptyString.optional(),
      status: nonEmptyString.optional(),
      assignedToXID: nonEmptyString.optional(),
    }).passthrough(),
  },
  'POST /workbaskets/reassign': {
    body: z.object({
      caseIds: z.array(nonEmptyString).min(1),
      assignedToXID: xidString,
    }).strict(),
  },
  'POST /users/:id/restore': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({}).strict(),
  },

  'GET /system-diagnostics': { query: passthroughQuery },

  'GET /cases/open': { query: passthroughQuery },
  'GET /cases/pending': { query: passthroughQuery },
  'GET /cases/filed': { query: passthroughQuery },
  'GET /cases/resolved': { query: passthroughQuery },
  'POST /cases/:id/restore': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({}).strict(),
  },

  'GET /storage': { query: passthroughQuery },
  'PUT /storage': { body: adminStorageUpdateBody },
  'POST /storage/disconnect': { body: z.object({}).strict() },

  'POST /clients/:id/restore': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({}).strict(),
  },
  'POST /tasks/:id/restore': {
    params: z.object({ id: objectIdOrString }),
    body: z.object({}).strict(),
  },
  'GET /retention-preview': { query: passthroughQuery },
  'GET /firm-plan': { query: passthroughQuery },
  'POST /upgrade-plan': {
    body: z.object({
      plan: z.enum(['starter', 'growth', 'professional']),
    }).strict(),
  },
  'POST /setup-complete': {
    body: z.object({
      name: z.string().trim().max(120).optional(),
      practiceType: z.string().trim().max(120).optional(),
    }).strict(),
  },
};

