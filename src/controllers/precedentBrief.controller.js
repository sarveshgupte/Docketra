'use strict';

const {
  generatePrecedentBriefForDocket,
  getPrecedentBriefByDocket,
  listPrecedentBriefs,
  updatePrecedentBrief,
} = require('../services/precedentBrief.service');
const log = require('../utils/log');

function handleControllerError(res, error, fallbackMessage) {
  const status = Number.isInteger(error?.statusCode)
    ? error.statusCode
    : Number.isInteger(error?.status)
    ? error.status
    : 500;
  if (status >= 500) {
    log.error('PRECEDENT_BRIEF_CONTROLLER_ERROR', { message: error?.message, code: error?.code });
  }
  return res.status(status).json({
    success: false,
    message: error?.message || fallbackMessage,
    code: error?.code || 'PRECEDENT_BRIEF_ERROR',
  });
}

async function listBriefs(req, res) {
  try {
    const result = await listPrecedentBriefs({
      firmId: req.user.firmId,
      q: req.query?.q,
      category: req.query?.category,
      page: req.query?.page,
      limit: req.query?.limit,
    });
    return res.json({ success: true, data: result.items, pagination: result.pagination });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to list precedent briefs');
  }
}

async function getBriefForDocket(req, res) {
  try {
    const brief = await getPrecedentBriefByDocket({
      firmId: req.user.firmId,
      docketId: req.params.caseId,
    });
    return res.json({ success: true, data: brief || null });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to load precedent brief');
  }
}

async function regenerateBriefForDocket(req, res) {
  try {
    const brief = await generatePrecedentBriefForDocket({
      firmId: req.user.firmId,
      docketId: req.params.caseId,
      actorXID: req.user?.xID || req.user?.xid || 'SYSTEM',
    });
    return res.json({ success: true, data: brief, message: 'Precedent brief generated' });
  } catch (error) {
    if (error?.message === 'GEMINI_API_KEY is not configured') {
      return res.status(503).json({
        success: false,
        message: 'Gemini API key is not configured on the server',
        code: 'GEMINI_NOT_CONFIGURED',
      });
    }
    return handleControllerError(res, error, 'Failed to generate precedent brief');
  }
}

async function updateBriefForDocket(req, res) {
  try {
    const brief = await updatePrecedentBrief({
      firmId: req.user.firmId,
      docketId: req.params.caseId,
      actorXID: req.user?.xID || req.user?.xid || 'SYSTEM',
      updates: req.body || {},
    });
    return res.json({ success: true, data: brief, message: 'Precedent brief updated' });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to update precedent brief');
  }
}

module.exports = {
  listBriefs,
  getBriefForDocket,
  regenerateBriefForDocket,
  updateBriefForDocket,
};
