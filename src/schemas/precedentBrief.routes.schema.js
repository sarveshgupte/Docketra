'use strict';

const { z, nonEmptyString, paginationQuery } = require('./common');

const CATEGORIES = ['ALL', 'MCA', 'SEBI', 'GST', 'Income Tax', 'General'];
const EDITABLE_CATEGORIES = ['MCA', 'SEBI', 'GST', 'Income Tax', 'General'];

module.exports = {
  'GET /': {
    query: paginationQuery.and(
      z.object({
        q: z.string().trim().max(200).optional(),
        category: z.enum(CATEGORIES).optional(),
      })
    ),
  },
  'GET /docket/:caseId': {
    params: z.object({ caseId: nonEmptyString }),
  },
  'POST /docket/:caseId/regenerate': {
    params: z.object({ caseId: nonEmptyString }),
    body: z.object({}).passthrough().optional(),
  },
  'PATCH /docket/:caseId': {
    params: z.object({ caseId: nonEmptyString }),
    body: z
      .object({
        title: z.string().trim().min(1).max(300).optional(),
        category: z.enum(EDITABLE_CATEGORIES).optional(),
        summary: z.string().trim().min(1).max(3000).optional(),
        executionSteps: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
        checkerLessons: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
      })
      .strict(),
  },
};
