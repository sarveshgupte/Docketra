import { FEATURE_FLAGS } from './featureFlags';

const FIRM_CONFIG_STORAGE_KEY = 'firmConfig';

const DEFAULT_FIRM_CONFIG = {
  slaDefaultDays: 3,
  slaWorkingDays: [1, 2, 3, 4, 5],
  slaHolidayDates: [],
  slaWorkingDateOverrides: [],
  calendarReminderLeadDays: 3,
  escalationInactivityThresholdHours: 24,
  workloadThreshold: 15,
  enablePerformanceView: true,
  enableEscalationView: true,
  enableBulkActions: true,
  brandLogoUrl: '',
  strictFirmOwnedStorage: false,
  restrictTraineeDownloads: false,
  precedentBriefsEnabled: true,
  aiVerificationEnabled: true,
  eodDigestEnabled: true,
  eodDigestTime: '19:00',
  skipWeekends: true,
  mcaGateway: {
    provider: 'sandbox',
    apiKey: '',
    apiUrl: '',
    cacheTtlDays: 30,
  },
  featureFlags: { ...FEATURE_FLAGS },
};

export const getFirmConfig = () => {
  try {
    const raw = localStorage.getItem(FIRM_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FIRM_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_FIRM_CONFIG,
      ...parsed,
      featureFlags: {
        ...FEATURE_FLAGS,
        ...(parsed?.featureFlags || {}),
      },
    };
  } catch {
    return { ...DEFAULT_FIRM_CONFIG };
  }
};

export const setFirmConfig = (nextConfig = {}) => {
  const merged = {
    ...getFirmConfig(),
    ...nextConfig,
    featureFlags: {
      ...FEATURE_FLAGS,
      ...(getFirmConfig().featureFlags || {}),
      ...(nextConfig.featureFlags || {}),
    },
  };
  localStorage.setItem(FIRM_CONFIG_STORAGE_KEY, JSON.stringify(merged));
  return merged;
};
