import api from '../services/api';
import { buildQueryString } from '../utils/queryParams';

export const precedentBriefApi = {
  list: async ({ q = '', category = 'ALL', page = 1, limit = 20 } = {}) => {
    const query = buildQueryString({
      ...(q?.trim() ? { q: q.trim() } : {}),
      ...(category && category !== 'ALL' ? { category } : {}),
      page,
      limit,
    });
    const suffix = query ? `?${query}` : '';
    const response = await api.get(`/precedent-briefs${suffix}`);
    return response.data;
  },

  getForDocket: async (caseId) => {
    const response = await api.get(`/precedent-briefs/docket/${encodeURIComponent(caseId)}`);
    return response.data;
  },

  regenerateForDocket: async (caseId) => {
    const response = await api.post(`/precedent-briefs/docket/${encodeURIComponent(caseId)}/regenerate`, {});
    return response.data;
  },

  updateForDocket: async (caseId, payload) => {
    const response = await api.patch(`/precedent-briefs/docket/${encodeURIComponent(caseId)}`, payload);
    return response.data;
  },
};
