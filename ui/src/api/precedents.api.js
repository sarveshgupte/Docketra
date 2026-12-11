import { request } from './apiClient';

export const precedentsApi = {
  getStatus: (firmId, params = {}) =>
    request(
      (http) => http.get(`/firms/${encodeURIComponent(firmId)}/precedents/status`, { params }),
      'Failed to load Precedent Vault status'
    ),

  updateSettings: (firmId, payload) =>
    request(
      (http) => http.patch(`/firms/${encodeURIComponent(firmId)}/precedents/settings`, payload),
      'Failed to update Precedent Search settings'
    ),

  ask: (firmId, payload) =>
    request(
      (http) => http.post(`/firms/${encodeURIComponent(firmId)}/precedents/ask`, payload),
      'Failed to search firm precedents'
    ),

  addDriveDocument: (firmId, payload) =>
    request(
      (http) => http.post(`/firms/${encodeURIComponent(firmId)}/precedents/documents`, payload),
      'Failed to add Google Drive precedent document'
    ),

  uploadDocument: (firmId, formData) =>
    request(
      (http) => http.post(`/firms/${encodeURIComponent(firmId)}/precedents/documents/upload`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }),
      'Failed to upload precedent document'
    ),

  syncFolder: (firmId) =>
    request(
      (http) => http.post(`/firms/${encodeURIComponent(firmId)}/precedents/sync`, {}),
      'Failed to sync Google Drive precedents folder'
    ),

  reindexDocument: (firmId, documentId) =>
    request(
      (http) => http.post(`/firms/${encodeURIComponent(firmId)}/precedents/documents/${encodeURIComponent(documentId)}/reindex`, {}),
      'Failed to re-index precedent document'
    ),

  deleteDocument: (firmId, documentId) =>
    request(
      (http) => http.delete(`/firms/${encodeURIComponent(firmId)}/precedents/documents/${encodeURIComponent(documentId)}`),
      'Failed to delete precedent document'
    ),
};
