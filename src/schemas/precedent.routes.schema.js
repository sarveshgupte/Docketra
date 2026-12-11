'use strict';

const { z } = require('zod');

const firmParamsSchema = z.object({
  firmId: z.string().trim().min(1, 'firmId parameter is required'),
});

const documentParamsSchema = firmParamsSchema.extend({
  documentId: z.string().trim().min(1, 'documentId parameter is required'),
});

module.exports = {
  'GET /status': {
    params: firmParamsSchema,
    query: z.object({
      status: z.enum(['PENDING', 'INDEXING', 'INDEXED', 'FAILED']).optional(),
      statutoryDomain: z.string().trim().max(100).optional(),
      docType: z.string().trim().max(100).optional(),
    }),
  },
  'PATCH /settings': {
    params: firmParamsSchema,
    body: z.object({
      precedentSearchEnabled: z.boolean().optional(),
      drivePrecedentFolderId: z.string().trim().max(200).nullable().optional(),
      provisionStore: z.boolean().optional(),
      ensureDriveFolder: z.boolean().optional(),
    }),
  },
  'POST /ask': {
    params: firmParamsSchema,
    body: z.object({
      query: z.string().trim().min(2, 'Query must be at least 2 characters').max(2000),
      statutoryDomain: z.string().trim().max(100).optional().nullable(),
      docType: z.string().trim().max(100).optional().nullable(),
    }),
  },
  'POST /documents': {
    params: firmParamsSchema,
    body: z.object({
      driveFileId: z.string().trim().min(1, 'driveFileId is required').max(256),
      title: z.string().trim().min(1).max(300).optional(),
      driveWebViewLink: z.string().trim().url().max(1000).optional().nullable(),
      mimeType: z.string().trim().max(150).optional(),
      statutoryDomain: z.string().trim().max(100).optional(),
      docType: z.string().trim().max(100).optional(),
      fiscalYear: z.string().trim().max(32).optional().nullable(),
    }),
  },
  'POST /documents/upload': {
    params: firmParamsSchema,
    body: z.object({
      title: z.string().trim().max(300).optional(),
      statutoryDomain: z.string().trim().max(100).optional(),
      docType: z.string().trim().max(100).optional(),
      fiscalYear: z.string().trim().max(32).optional(),
    }).passthrough(),
  },
  'POST /sync': {
    params: firmParamsSchema,
    body: z.object({}).optional(),
  },
  'POST /documents/:documentId/reindex': {
    params: documentParamsSchema,
    body: z.object({}).optional(),
  },
  'DELETE /documents/:documentId': {
    params: documentParamsSchema,
  },
};
