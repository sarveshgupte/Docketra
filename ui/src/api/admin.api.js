import { request } from './apiClient';
import { buildQueryString } from '../utils/queryParams';

export const adminApi = {
  getAdminStats: () => request((http) => http.get('/admin/stats'), 'Failed to load admin stats'),
  createUser: (userData) => request((http) => http.post('/admin/users', userData), 'Failed to create user'),
  getUsers: (params = {}) => request((http) => http.get(`/admin/users${buildQueryString(params)}`), 'Failed to load users'),
  getHierarchy: () => request((http) => http.get('/admin/hierarchy'), 'Failed to load hierarchy tree'),
  getAuditLogs: (params = {}) => request((http) => http.get('/admin/audit-logs', { params }), 'Failed to load audit logs'),

  activateUser: (xID) => request((http) => http.put(`/admin/users/${xID}/activate`), 'Failed to activate user'),
  deactivateUser: (xID) => request((http) => http.put(`/admin/users/${xID}/deactivate`), 'Failed to deactivate user'),
  updateUserStatus: (xID, active) => (active ? adminApi.activateUser(xID) : adminApi.deactivateUser(xID)),

  resetPassword: (xID) => request((http) => http.post(`/admin/users/${xID}/reset-password`), 'Failed to reset password'),
  resendSetupEmail: (xID) => request((http) => http.post(`/admin/users/${xID}/resend-invite`), 'Failed to resend setup email'),
  updateRestrictedClients: (xID, payload = { accessMode: 'ALL' }) => request(
    (http) => http.patch(`/admin/users/${xID}/restrict-clients`, payload),
    'Failed to update user client access'
  ),
  updateQcSamplingRate: (xID, payload = { qcSamplingRate: null }) => request(
    (http) => http.patch(`/admin/users/${xID}/qc-sampling-rate`, payload),
    'Failed to update user QC sampling rate'
  ),
  sendTraineeShieldOtp: (xID) => request(
    (http) => http.post(`/admin/users/${xID}/trainee-shield/otp`),
    'Failed to send authorization OTP'
  ),
  updateTraineeShield: (xID, payload = { enabled: null, otp: '' }) => request(
    (http) => http.patch(`/admin/users/${xID}/trainee-shield`, payload),
    'Failed to update Trainee Laptop Shield'
  ),
  exportWeeklyAuditCsv: (params = {}) => request(
    (http) => http.get('/admin/audit-logs/weekly-csv', { params, responseType: 'blob' }),
    'Failed to export weekly audit CSV'
  ),
  triggerWeeklyAuditDigest: () => request(
    (http) => http.post('/admin/audit-logs/send-weekly-digest'),
    'Failed to send weekly audit summary email'
  ),
  updateUserWorkbaskets: (xID, payload = { teamIds: [] }) => request(
    (http) => http.patch(`/admin/users/${xID}/workbaskets`, payload),
    'Failed to update user workbasket access'
  ),
  updateUserHierarchy: (id, payload) => request((http) => http.patch(`/admin/users/${id}/hierarchy`, payload), 'Failed to update hierarchy'),
  updateUserReporting: (id, payload) => request((http) => http.patch(`/users/${id}/reporting`, payload), 'Failed to update reporting manager'),
  getFirmSettings: () => request((http) => http.get('/admin/firm-settings'), 'Failed to load firm settings'),
  getFirmSettingsActivity: (params = {}) => request((http) => http.get('/admin/firm-settings/activity', { params }), 'Failed to load admin settings activity'),
  getSettingsAudit: (params = {}) => request((http) => http.get('/admin/settings/audit', { params }), 'Failed to load settings audit'),
  updateFirmSettings: (payload) => request((http) => http.put('/admin/firm-settings', payload), 'Failed to save firm settings'),
  getCmsIntakeSettings: (params = {}) => request((http) => http.get('/admin/cms-intake-settings', { params }), 'Failed to load CMS intake settings'),
  updateCmsIntakeSettings: (payload) => request((http) => http.put('/admin/cms-intake-settings', payload), 'Failed to save CMS intake settings'),
  regenerateCmsIntakeApiKey: () => request((http) => http.post('/admin/cms-intake-settings/intake-api-key/regenerate', {}), 'Failed to regenerate intake API key'),
  listWorkbaskets: (params = {}) => request((http) => http.get('/admin/workbaskets', { params }), 'Failed to load workbaskets'),
  createDefaultRouting: () => request((http) => http.post('/admin/work-settings/default-routing'), 'Failed to configure default routing'),
  createWorkbasket: (name, managerId = undefined) => request(
    (http) => http.post('/admin/workbaskets', managerId ? { name, managerId } : { name }),
    'Failed to create workbasket',
  ),
  renameWorkbasket: (workbasketId, name) => request((http) => http.put(`/admin/workbaskets/${workbasketId}`, { name }), 'Failed to rename workbasket'),
  toggleWorkbasketStatus: (workbasketId, isActive) => request((http) => http.patch(`/admin/workbaskets/${workbasketId}/status`, { isActive }), 'Failed to update workbasket status'),
  unlockAccount: (xID, otp) => request((http) => http.post('/auth/unlock-account', { xID, otp }), 'Failed to unlock account'),
  lockAccount: (xID) => request((http) => http.post('/auth/lock-account', { xID }), 'Failed to lock account'),
  sendUnlockOtp: () => request((http) => http.post('/auth/send-unlock-otp', {}), 'Failed to send unlock OTP'),

  getPendingApprovals: () => request((http) => http.get('/cases?status=UNDER_REVIEW,Reviewed,Pending'), 'Failed to load pending approvals'),
  approveNewClient: (caseId, comment = '') => request((http) => http.post(`/client-approval/${caseId}/approve-new`, { comment }), 'Failed to approve new client docket'),
  approveClientEdit: (caseId, comment = '') => request((http) => http.post(`/client-approval/${caseId}/approve-edit`, { comment }), 'Failed to approve client edit docket'),
  rejectCase: (caseId, comment) => request((http) => http.post(`/client-approval/${caseId}/reject`, { comment }), 'Failed to reject docket'),

  listClients: (params = { activeOnly: false }) => request((http) => http.get('/admin/clients', { params }), 'Failed to list clients'),
  getClientById: (clientId) => request((http) => http.get(`/client-approval/clients/${clientId}`), 'Failed to load client'),
  getAllResolvedCases: (params = {}) => request((http) => http.get(`/admin/cases/resolved${buildQueryString(params)}`), 'Failed to load resolved dockets'),

  getStorageConfig: () => request((http) => http.get('/admin/storage'), 'Failed to load storage config'),
  updateStorageConfig: (payload) => request((http) => http.put('/admin/storage', payload), 'Failed to update storage config'),
  disconnectStorage: () => request((http) => http.post('/admin/storage/disconnect'), 'Failed to disconnect storage'),
  completeFirmSetup: (payload = {}) => request((http) => http.post('/admin/setup-complete', payload), 'Failed to complete firm setup'),
  getFirmPlan: () => request((http) => http.get('/admin/firm-plan'), 'Failed to load firm plan details'),
  upgradeFirmPlan: (plan) => request((http) => http.post('/admin/upgrade-plan', { plan }), 'Failed to upgrade workspace plan'),
};

