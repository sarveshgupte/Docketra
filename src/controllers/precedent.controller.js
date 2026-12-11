'use strict';

const precedentSearchService = require('../services/precedentSearch.service');
const { resolveStorageContextFromTenantId } = require('../services/tenantIdentity.service');

function isTenantFirmMatch(req) {
  const paramFirmId = String(req.params?.firmId || '').trim();
  if (!paramFirmId) return true;

  const candidates = [
    req.ownershipFirmId,
    req.firmId,
    req.firm?._id,
    req.firm?.firmId,
    req.firm?.firmSlug,
    req.user?.firmId,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim());

  return candidates.includes(paramFirmId);
}

async function resolveFirmObjectId(req, res) {
  if (!isTenantFirmMatch(req)) {
    res.status(403).json({
      success: false,
      code: 'TENANT_SCOPE_MISMATCH',
      message: 'Requested firm scope does not match authenticated tenant context',
    });
    return null;
  }

  if (req.ownershipFirmId) {
    return req.ownershipFirmId;
  }

  if (req.firmId) {
    const context = await resolveStorageContextFromTenantId(req.firmId);
    if (context?.firm?._id) {
      return context.firm._id;
    }
  }

  res.status(400).json({
    success: false,
    code: 'FIRM_CONTEXT_MISSING',
    message: 'Firm context is required',
  });
  return null;
}

function handleControllerError(res, error, fallbackMessage) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return res.status(status).json({
    success: false,
    code: error?.code || 'PRECEDENT_OPERATION_FAILED',
    message: error?.message || fallbackMessage,
  });
}

async function getStatus(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.getPrecedentVaultStatus(firmId, req.query || {});
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to load Precedent Vault status');
  }
}

async function updateSettings(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.updatePrecedentSettings(firmId, req.body || {});
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to update Precedent Search settings');
  }
}

async function ask(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.askPrecedents(firmId, req.body || {});
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Precedent search query failed');
  }
}

async function addDriveDocument(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.addDrivePrecedent(
      firmId,
      req.body || {},
      req.user?.xID || null
    );
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to register Drive precedent document');
  }
}

async function uploadPrecedentDocument(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    if (!req.file) {
      return res.status(400).json({
        success: false,
        code: 'FILE_REQUIRED',
        message: 'A precedent file must be uploaded under the "file" field',
      });
    }

    const body = req.body || {};
    const data = await precedentSearchService.uploadAndAddPrecedent(
      firmId,
      req.file,
      {
        title: body.title,
        statutoryDomain: body.statutoryDomain,
        docType: body.docType,
        fiscalYear: body.fiscalYear,
      },
      req.user?.xID || null
    );
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to upload precedent document');
  }
}

async function syncFolder(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.syncPrecedentFolder(firmId, req.user?.xID || null);
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to sync Drive precedents folder');
  }
}

async function reindexDocument(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.reindexPrecedentDocument(firmId, req.params.documentId);
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to queue precedent re-indexing');
  }
}

async function deleteDocument(req, res) {
  try {
    const firmId = await resolveFirmObjectId(req, res);
    if (!firmId) return;

    const data = await precedentSearchService.removePrecedentDocument(firmId, req.params.documentId);
    return res.json({ success: true, data });
  } catch (error) {
    return handleControllerError(res, error, 'Failed to delete precedent document');
  }
}

module.exports = {
  isTenantFirmMatch,
  getStatus,
  updateSettings,
  ask,
  addDriveDocument,
  uploadPrecedentDocument,
  syncFolder,
  reindexDocument,
  deleteDocument,
};
