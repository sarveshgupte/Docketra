const express = require('express');
const { createSecureUpload, enforceUploadSecurity } = require('../middleware/uploadProtection.middleware');
const { applyRouteValidation } = require('../middleware/requestValidation.middleware');
const routeSchemas = require('../schemas/docketFileStorage.routes.schema');
const { authorizeFirmPermission } = require('../middleware/permission.middleware');
const { requireCaseAccess } = require('../middleware/authorization.middleware');
const { requireStorageConnected } = require('../middleware/requireStorageConnected');
const { restrictTraineeDownload } = require('../middleware/downloadShield.middleware');
const { attachmentLimiter, fileUploadLimiter } = require('../middleware/rateLimiters');
const { uploadDocketFile, listDocketAttachments, getDocketFile } = require('../controllers/docketFileStorage.controller');

const router = applyRouteValidation(express.Router(), routeSchemas);
const upload = createSecureUpload({ memory: true });

router.post(
  '/dockets/:docketId/attachments',
  requireStorageConnected,
  authorizeFirmPermission('CASE_UPDATE'),
  attachmentLimiter,
  fileUploadLimiter,
  requireCaseAccess({ source: 'params', field: 'docketId' }),
  upload.single('file'),
  enforceUploadSecurity,
  uploadDocketFile
);

router.get(
  '/dockets/:docketId/attachments',
  requireStorageConnected,
  authorizeFirmPermission('CASE_VIEW'),
  attachmentLimiter,
  requireCaseAccess({ source: 'params', field: 'docketId' }),
  listDocketAttachments
);

router.get(
  '/attachments/:attachmentId/download',
  requireStorageConnected,
  authorizeFirmPermission('CASE_VIEW'),
  attachmentLimiter,
  restrictTraineeDownload,
  getDocketFile
);

module.exports = router;
