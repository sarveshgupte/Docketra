'use strict';

const os = require('os');
const express = require('express');
const multer = require('multer');
const { applyRouteValidation } = require('../middleware/requestValidation.middleware');
const routeSchemas = require('../schemas/precedent.routes.schema');
const { authorizeFirmPermission, requireAdmin } = require('../middleware/permission.middleware');
const { userReadLimiter, userWriteLimiter } = require('../middleware/rateLimiters');
const precedentController = require('../controllers/precedent.controller');

const MAX_PRECEDENT_FILE_BYTES = 25 * 1024 * 1024;
const ALLOWED_PRECEDENT_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const upload = multer({
  dest: os.tmpdir(),
  limits: {
    fileSize: MAX_PRECEDENT_FILE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_PRECEDENT_MIME_TYPES.has(file.mimetype)) {
      const error = new Error('Unsupported precedent file type. Upload PDF, Word, or text documents.');
      error.status = 400;
      return cb(error);
    }
    return cb(null, true);
  },
});

const handleUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(err.status || 400).json({
        success: false,
        code: 'UPLOAD_ERROR',
        message: err.message || 'File upload failed',
      });
    }
    return next();
  });
};

const router = applyRouteValidation(express.Router({ mergeParams: true }), routeSchemas);

router.get(
  '/status',
  authorizeFirmPermission('CASE_VIEW'),
  userReadLimiter,
  precedentController.getStatus
);

router.patch(
  '/settings',
  requireAdmin,
  userWriteLimiter,
  precedentController.updateSettings
);

router.post(
  '/ask',
  authorizeFirmPermission('CASE_VIEW'),
  userWriteLimiter,
  precedentController.ask
);

router.post(
  '/documents',
  requireAdmin,
  userWriteLimiter,
  precedentController.addDriveDocument
);

router.post(
  '/documents/upload',
  requireAdmin,
  userWriteLimiter,
  handleUpload,
  precedentController.uploadPrecedentDocument
);

router.post(
  '/sync',
  requireAdmin,
  userWriteLimiter,
  precedentController.syncFolder
);

router.post(
  '/documents/:documentId/reindex',
  requireAdmin,
  userWriteLimiter,
  precedentController.reindexDocument
);

router.delete(
  '/documents/:documentId',
  requireAdmin,
  userWriteLimiter,
  precedentController.deleteDocument
);

module.exports = router;
