'use strict';

const express = require('express');
const { applyRouteValidation } = require('../middleware/requestValidation.middleware');
const { authorizeFirmPermission } = require('../middleware/permission.middleware');
const { userReadLimiter, userWriteLimiter } = require('../middleware/rateLimiters');
const routeSchemas = require('../schemas/precedentBrief.routes.schema');
const {
  listBriefs,
  getBriefForDocket,
  regenerateBriefForDocket,
  updateBriefForDocket,
} = require('../controllers/precedentBrief.controller');

const router = applyRouteValidation(express.Router(), routeSchemas);

router.get('/', authorizeFirmPermission('CASE_VIEW'), userReadLimiter, listBriefs);
router.get('/docket/:caseId', authorizeFirmPermission('CASE_VIEW'), userReadLimiter, getBriefForDocket);
router.post('/docket/:caseId/regenerate', authorizeFirmPermission('CASE_UPDATE'), userWriteLimiter, regenerateBriefForDocket);
router.patch('/docket/:caseId', authorizeFirmPermission('CASE_UPDATE'), userWriteLimiter, updateBriefForDocket);

module.exports = router;
