function toStringOrNull(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s || null;
}

function serializeDocketDetailDto({ caseObject = {}, client = null, ownerTeam = null, routedTeam = null, assignedUser = null, attachments = [], timeline = [] } = {}) {
  const assigneeXid = toStringOrNull(caseObject.assignedToXID || assignedUser?.xID);
  return {
    docketId: toStringOrNull(caseObject.caseId || caseObject.caseNumber || caseObject._id),
    title: toStringOrNull(caseObject.title || caseObject.caseName),
    description: toStringOrNull(caseObject.description),
    client: (client || caseObject.clientId || caseObject.clientName || caseObject.clientSnapshot?.businessName) ? {
      id: toStringOrNull(client?._id),
      clientId: toStringOrNull(client?.clientId || caseObject.clientId),
      name: toStringOrNull(
        client?.businessName
        || client?.name
        || client?.legalName
        || client?.clientFactSheet?.basicInfo?.clientName
        || caseObject.clientSnapshot?.businessName
        || caseObject.clientName
      ),
      email: toStringOrNull(client?.businessEmail || client?.email || caseObject.clientSnapshot?.businessEmail),
      contact: toStringOrNull(client?.primaryContactNumber || client?.contact || caseObject.clientSnapshot?.primaryContactNumber),
      isInternal: Boolean(caseObject.isInternal),
    } : null,
    category: (caseObject.category || caseObject.caseCategory) ? {
      id: toStringOrNull(caseObject.categoryId),
      name: toStringOrNull(caseObject.category || caseObject.caseCategory),
    } : null,
    subcategory: (caseObject.subcategory || caseObject.caseSubCategory) ? {
      id: toStringOrNull(caseObject.subcategoryId),
      name: toStringOrNull(caseObject.subcategory || caseObject.caseSubCategory),
    } : null,
    lifecycle: toStringOrNull(caseObject.lifecycle),
    statusLabel: toStringOrNull(caseObject.status),
    assignee: assigneeXid ? { xID: assigneeXid, name: toStringOrNull(assignedUser?.name || caseObject.assignedToName || assigneeXid) } : null,
    workbasket: (ownerTeam || routedTeam) ? {
      id: toStringOrNull(routedTeam?._id || ownerTeam?._id),
      name: toStringOrNull(routedTeam?.name || ownerTeam?.name),
    } : (caseObject.workbasketName ? {
      id: toStringOrNull(caseObject.workbasketId || caseObject.ownerTeamId),
      name: toStringOrNull(caseObject.workbasketName),
    } : null),
    relatedEmployee: caseObject.relatedEmployeeUser ? {
      xID: toStringOrNull(caseObject.relatedEmployeeUser.xID),
      name: toStringOrNull(caseObject.relatedEmployeeUser.name),
      email: toStringOrNull(caseObject.relatedEmployeeUser.email),
      status: toStringOrNull(caseObject.relatedEmployeeUser.status),
    } : null,
    dates: {
      createdAt: caseObject.createdAt || null,
      updatedAt: caseObject.updatedAt || null,
      dueDate: caseObject.dueDate || null,
      slaDueAt: caseObject.slaDueAt || null,
      pendingUntil: caseObject.pendingUntil || null,
      resolvedAt: caseObject.resolvedAt || null,
      filedAt: caseObject.filedAt || null,
    },
    permissions: caseObject.accessMode || null,
    availableActions: Array.isArray(caseObject.availableActions) ? caseObject.availableActions : undefined,
    attachmentsSummary: {
      total: Array.isArray(attachments) ? attachments.length : 0,
      latestAt: Array.isArray(attachments) && attachments.length ? attachments[attachments.length - 1]?.createdAt || null : null,
    },
    timelineSummary: {
      total: Array.isArray(timeline) ? timeline.length : 0,
      latestAt: Array.isArray(timeline) && timeline.length ? timeline[0]?.timestamp || timeline[0]?.createdAt || null : null,
    },
    sop: caseObject.sopSnapshot ? {
      title: toStringOrNull(caseObject.sopSnapshot.title) || '',
      body: toStringOrNull(caseObject.sopSnapshot.body) || '',
      format: toStringOrNull(caseObject.sopSnapshot.format) || 'plain_text',
      links: Array.isArray(caseObject.sopSnapshot.links) ? caseObject.sopSnapshot.links.map((link, index) => ({
        id: toStringOrNull(link?.id),
        title: toStringOrNull(link?.title) || '',
        url: toStringOrNull(link?.url) || '',
        description: toStringOrNull(link?.description) || '',
        type: toStringOrNull(link?.type) || 'reference',
        sortOrder: Number.isFinite(Number(link?.sortOrder)) ? Number(link.sortOrder) : index,
      })) : [],
      files: Array.isArray(caseObject.sopSnapshot.files) ? caseObject.sopSnapshot.files.map((file, index) => ({
        id: toStringOrNull(file?.id),
        fileName: toStringOrNull(file?.fileName) || '',
        mimeType: toStringOrNull(file?.mimeType) || '',
        size: Number.isFinite(Number(file?.size)) ? Number(file.size) : 0,
        storageProvider: toStringOrNull(file?.storageProvider) || '',
        storageFileId: toStringOrNull(file?.storageFileId),
        objectKey: toStringOrNull(file?.objectKey),
        webViewLink: toStringOrNull(file?.webViewLink),
        uploadedAt: file?.uploadedAt || null,
        uploadedByXID: toStringOrNull(file?.uploadedByXID),
        uploadedByName: toStringOrNull(file?.uploadedByName),
        description: toStringOrNull(file?.description) || '',
        sortOrder: Number.isFinite(Number(file?.sortOrder)) ? Number(file.sortOrder) : index,
      })) : [],
      capturedAt: caseObject.sopSnapshot.capturedAt || null,
    } : null,
    checklist: Array.isArray(caseObject.checklist) ? caseObject.checklist.map((item) => ({
      id: toStringOrNull(item?.id),
      title: toStringOrNull(item?.title),
      description: toStringOrNull(item?.description) || '',
      required: Boolean(item?.required),
      completed: Boolean(item?.completed),
      dueDate: item?.dueDate || null,
      status: toStringOrNull(item?.status) || 'requested',
      uploadedAttachmentId: toStringOrNull(item?.uploadedAttachmentId),
      uploadedFileName: toStringOrNull(item?.uploadedFileName),
      reviewerNotes: toStringOrNull(item?.reviewerNotes) || '',
      submittedAt: item?.submittedAt || null,
      reviewedAt: item?.reviewedAt || null,
      sortOrder: Number.isFinite(Number(item?.sortOrder)) ? Number(item.sortOrder) : 0,
      aiVerification: item?.aiVerification || null,
    })) : [],
    approvalStage: caseObject.approval_stage ? {
      approvalType: toStringOrNull(caseObject.approval_stage.approval_type),
      requestedBy: toStringOrNull(caseObject.approval_stage.requested_by),
      approver: toStringOrNull(caseObject.approval_stage.approver),
      requestedAt: caseObject.approval_stage.requested_at || null,
      dueAt: caseObject.approval_stage.due_at || null,
      status: toStringOrNull(caseObject.approval_stage.status),
      comments: toStringOrNull(caseObject.approval_stage.comments) || '',
      evidenceAttachmentId: toStringOrNull(caseObject.approval_stage.evidence_attachment_id),
      resumeToState: toStringOrNull(caseObject.approval_stage.resume_to_state),
      decidedAt: caseObject.approval_stage.decided_at || null,
      decidedBy: toStringOrNull(caseObject.approval_stage.decided_by),
      decisionComment: toStringOrNull(caseObject.approval_stage.decision_comment) || '',
    } : null,
  };
}

module.exports = { serializeDocketDetailDto };
