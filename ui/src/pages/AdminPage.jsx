/**
 * Admin Page
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PlatformShell } from '../components/platform/PlatformShell';
import { ROUTES } from '../constants/routes';
import { Card } from '../components/common/Card';
import { Badge } from '../components/common/Badge';
import { Button } from '../components/common/Button';
import { TableSkeleton } from '../components/common/Skeleton';
import { PageHeader } from '../components/layout/PageHeader';
import { EmptyState } from '../components/ui/EmptyState';
import { AdminStatusBadge } from './admin/components/AdminStatusBadge';
import { generateSecureRandomString } from '../utils/crypto';
import { adminApi } from '../api/admin.api';
import { categoryService } from '../services/categoryService';
import { clientApi } from '../api/client.api';
import { useToast } from '../hooks/useToast';
import { useAuth } from '../hooks/useAuth';
import { BulkUploadModal } from '../components/bulk/BulkUploadModal';
import { ActionConfirmModal } from '../components/common/ActionConfirmModal';
import { Modal } from '../components/common/Modal';
import { Input } from '../components/common/Input';
import { buildTemplateCsv } from '../constants/bulkUploadSchema';
import {
  EMPTY_ADMIN_STATS,
  TOAST_DEDUPLICATION_WINDOW_MS,
  EMPTY_FIELD_PLACEHOLDER,
  looksEncryptedToken,
  normalizeCategory,
  parseDelimitedLine,
  getApiErrorType,
  getNormalizedUserStatus,
  requiresPasswordSetup,
  isPrimaryAdminUser,
  normalizeAdminRole,
} from './admin/adminPageUtils';
import { AdminUsersSection } from './admin/components/AdminUsersSection';
import { CreateUserModal } from './admin/components/CreateUserModal';
import { UserAccessModal } from './admin/components/UserAccessModal';
import { TraineeShieldOtpModal } from './admin/components/TraineeShieldOtpModal';
import { AdminClientsSection } from './admin/components/AdminClientsSection';
import { AdminCategoriesSection } from './admin/components/AdminCategoriesSection';
import { AdminBulkPasteModal } from './admin/components/AdminBulkPasteModal';
import { AdminCategoryModals } from './admin/components/AdminCategoryModals';
import { AdminClientModals } from './admin/components/AdminClientModals';
import { useAdminDataLoader } from './admin/hooks/useAdminDataLoader';
import './AdminPage.css';

const KNOWLEDGE_LINK_TYPES = ['portal', 'reference', 'template', 'internal', 'other'];
const createKnowledgeLinkDraft = (overrides = {}) => ({
  draftKey: overrides.draftKey || `${Date.now()}-${generateSecureRandomString(6)}`,
  title: overrides.title || '',
  url: overrides.url || '',
  description: overrides.description || '',
  type: KNOWLEDGE_LINK_TYPES.includes(overrides.type) ? overrides.type : 'reference',
});

const normalizeKnowledgeLinkDrafts = (links = []) => {
  if (!Array.isArray(links) || links.length === 0) {
    return [createKnowledgeLinkDraft()];
  }
  return links.map((link, index) => createKnowledgeLinkDraft({
    draftKey: String(link?.id || link?.draftKey || `knowledge-link-${index}`),
    title: String(link?.title || ''),
    url: String(link?.url || ''),
    description: String(link?.description || ''),
    type: String(link?.type || 'reference').toLowerCase(),
  }));
};

const normalizeKnowledgeFileDrafts = (files = []) => {
  if (!Array.isArray(files)) return [];
  return files.map((file, index) => ({
    id: String(file?.id || file?.fileId || `knowledge-file-${index}`),
    fileName: String(file?.fileName || file?.originalName || '').trim(),
    mimeType: String(file?.mimeType || '').trim(),
    size: Number.isFinite(Number(file?.size)) ? Number(file.size) : 0,
    storageProvider: String(file?.storageProvider || '').trim(),
    storageFileId: file?.storageFileId ? String(file.storageFileId) : null,
    objectKey: file?.objectKey ? String(file.objectKey) : null,
    webViewLink: file?.webViewLink ? String(file.webViewLink) : null,
    downloadUrl: file?.downloadUrl ? String(file.downloadUrl) : null,
    uploadedAt: file?.uploadedAt || null,
    uploadedByXID: file?.uploadedByXID ? String(file.uploadedByXID).trim() : null,
    uploadedByName: file?.uploadedByName ? String(file.uploadedByName).trim() : null,
    description: String(file?.description || '').trim(),
    sortOrder: Number.isFinite(Number(file?.sortOrder)) ? Number(file.sortOrder) : index,
  }));
};

const buildSubcategoryKnowledgePayload = (form = {}) => ({
  title: String(form.sopTitle || '').trim(),
  body: String(form.sopBody || ''),
  format: 'plain_text',
  links: (Array.isArray(form.sopLinks) ? form.sopLinks : [])
    .map((link, index) => ({
      title: String(link?.title || '').trim(),
      url: String(link?.url || '').trim(),
      description: String(link?.description || '').trim(),
      type: KNOWLEDGE_LINK_TYPES.includes(String(link?.type || '').toLowerCase())
        ? String(link.type).toLowerCase()
        : 'reference',
      sortOrder: index,
    }))
    .filter((link) => link.title && link.url),
});

const createEmptySubcategoryForm = () => ({
  name: '',
  workbasketId: '',
  defaultSlaDays: '',
  qcPercent: '',
  requiresRelatedEmployeeUser: false,
  sopTitle: '',
  sopBody: '',
  sopLinks: [createKnowledgeLinkDraft()],
  sopFiles: [],
});

const downloadBulkTemplate = (type) => {
  const blob = new Blob([buildTemplateCsv(type)], { type: 'text/csv;charset=utf-8;' });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `${type}-bulk-template.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
};

const isClientCurrentlyActive = (client) => {
  if (typeof client?.isActive === 'boolean') return client.isActive;
  return String(client?.status || '').trim().toUpperCase() === 'ACTIVE';
};


export const AdminPage = () => {
  const navigate = useNavigate();
  const { firmSlug } = useParams();
  const { showToast } = useToast();
  const { user: loggedInUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const isWorkSettingsContext = searchParams.get('context') === 'work-settings';
  const isPrimaryAdminActor = useMemo(() => {
    const normalizedRole = normalizeAdminRole(loggedInUser?.role);
    return normalizedRole === 'PRIMARY_ADMIN' || Boolean(loggedInUser?.isPrimaryAdmin);
  }, [loggedInUser]);
  const isManagerActor = useMemo(() => normalizeAdminRole(loggedInUser?.role) === 'MANAGER', [loggedInUser]);
  
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState(() => {
    const requestedTab = searchParams.get('tab');
    return ['users', 'categories', 'clients'].includes(requestedTab) ? requestedTab : 'users';
  });
  const [users, setUsers] = useState([]);
  const [categories, setCategories] = useState([]);
  const [clients, setClients] = useState([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showAccessModal, setShowAccessModal] = useState(false);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [showSubcategoryModal, setShowSubcategoryModal] = useState(false);
  const [showEditCategoryModal, setShowEditCategoryModal] = useState(false);
  const [showEditSubcategoryModal, setShowEditSubcategoryModal] = useState(false);
  const [showClientModal, setShowClientModal] = useState(false);
  const [showBulkPasteModal, setShowBulkPasteModal] = useState(false);
  const [showBulkUploadModal, setShowBulkUploadModal] = useState(false);
  const [bulkUploadType, setBulkUploadType] = useState('clients');
  const [bulkPasteMode, setBulkPasteMode] = useState('categories');
  const [bulkPasteInput, setBulkPasteInput] = useState('');
  const [bulkPasteInProgress, setBulkPasteInProgress] = useState(false);
  const [showChangeNameModal, setShowChangeNameModal] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [selectedClient, setSelectedClient] = useState(null);
  const [selectedUserForAccess, setSelectedUserForAccess] = useState(null);
  const [traineeShieldDraft, setTraineeShieldDraft] = useState(null);
  const [reportsToDraft, setReportsToDraft] = useState('');
  const [showTraineeShieldOtpModal, setShowTraineeShieldOtpModal] = useState(false);
  const [pendingShieldTarget, setPendingShieldTarget] = useState(null);
  const [sendingShieldOtp, setSendingShieldOtp] = useState(false);
  const [verifyingShieldOtp, setVerifyingShieldOtp] = useState(false);
  const [creatingUser, setCreatingUser] = useState(false);
  const [savingUserAccess, setSavingUserAccess] = useState(false);
  const [actionLoadingByUser, setActionLoadingByUser] = useState({});
  const [pendingConfirmation, setPendingConfirmation] = useState(null);
  const [userSectionMessage, setUserSectionMessage] = useState('');
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [unlockTargetUser, setUnlockTargetUser] = useState(null);
  const [otpLoading, setOtpLoading] = useState(false);
  const [clientStatusOtpTarget, setClientStatusOtpTarget] = useState(null);
  const [clientStatusOtpInput, setClientStatusOtpInput] = useState('');
  const [clientStatusVerificationToken, setClientStatusVerificationToken] = useState('');
  const [clientStatusOtpMessage, setClientStatusOtpMessage] = useState('');
  const [sendingClientStatusOtp, setSendingClientStatusOtp] = useState(false);
  const [verifyingClientStatusOtp, setVerifyingClientStatusOtp] = useState(false);
  const [savingClientStatus, setSavingClientStatus] = useState(false);
  const [userLoadWarning, setUserLoadWarning] = useState('');
  const [workbasketLoadWarning, setWorkbasketLoadWarning] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [knowledgeFileUploading, setKnowledgeFileUploading] = useState(false);
  const [statsEmpty, setStatsEmpty] = useState(false);
  const [statsFailed, setStatsFailed] = useState(false);
  const [tabError, setTabError] = useState(null);
  const toastLockRef = useRef({});
  const toastTimerRef = useRef({});
  
  // Admin stats (PR #41)
  const [adminStats, setAdminStats] = useState(EMPTY_ADMIN_STATS);
  const defaultClients = useMemo(
    () => clients.filter((client) => client.isDefaultClient || client.isSystemClient || client.isInternal),
    [clients]
  );
  const hasAdditionalClients = useMemo(
    () => clients.some((client) => !client.isDefaultClient && !client.isSystemClient && !client.isInternal),
    [clients]
  );

  // Create user form state (PR 32: xID is auto-generated, not user-provided)
  const [newUser, setNewUser] = useState({
    name: '',
    email: '',
    role: '',
    department: '',
    reportsTo: '',
    teamIds: [],
    assignQcWorkbaskets: false,
    qcSamplingRate: null,
  });
  
  // Category form state
  const [categoryForm, setCategoryForm] = useState({
    name: '',
    workbasketId: '',
    defaultSlaDays: '',
    qcPercent: '',
    requiresRelatedEmployeeUser: false,
  });
  
  // Subcategory form state
  const [subcategoryForm, setSubcategoryForm] = useState(createEmptySubcategoryForm);
  const [editCategoryForm, setEditCategoryForm] = useState({ id: '', name: '', workbasketId: '', defaultSlaDays: '', qcPercent: '', requiresRelatedEmployeeUser: false });
  const [editSubcategoryForm, setEditSubcategoryForm] = useState({
    categoryId: '',
    subcategoryId: '',
    ...createEmptySubcategoryForm(),
  });

  // Client form state
  const [clientForm, setClientForm] = useState({
    businessName: '',
    businessAddress: '',
    primaryContactNumber: '',
    secondaryContactNumber: '',
    businessEmail: '',
    PAN: '',
    GST: '',
    TAN: '',
    CIN: '',
    // Client Fact Sheet fields
    description: '',
    notes: '',
  });
  
  // Client Fact Sheet file upload state
  const [factSheetFiles, setFactSheetFiles] = useState([]);
  const [uploadingFactSheetFile, setUploadingFactSheetFile] = useState(false);
  
  // Change name form state
  const [changeNameForm, setChangeNameForm] = useState({
    newBusinessName: '',
    reason: '',
  });
  const [restrictedClientDraft, setRestrictedClientDraft] = useState([]);
  const [clientAccessModeDraft, setClientAccessModeDraft] = useState('ALL');
  const [workbaskets, setWorkbaskets] = useState([]);
  const [selectedWorkbasketDraft, setSelectedWorkbasketDraft] = useState([]);
  const [qcSamplingRateDraft, setQcSamplingRateDraft] = useState(null);
  const filteredUsers = useMemo(() => users, [users]);
  const filteredClientsList = useMemo(() => clients, [clients]);
  const workbasketNameById = useMemo(() => (
    new Map(
      (workbaskets || []).map((workbasket) => [String(workbasket?._id), String(workbasket?.name || '')]),
    )
  ), [workbaskets]);
  const primaryWorkbaskets = useMemo(
    () => (workbaskets || []).filter((wb) => wb && wb.isActive !== false && String(wb?.type || 'PRIMARY').toUpperCase() !== 'QC'),
    [workbaskets],
  );
  const qcOnlyWorkbaskets = useMemo(
    () => (workbaskets || []).filter((wb) => wb && wb.isActive !== false && String(wb?.type || '').toUpperCase() === 'QC'),
    [workbaskets],
  );
  const qcWorkbasketByPrimaryId = useMemo(() => new Map(
    qcOnlyWorkbaskets
      .filter((wb) => wb?.parentWorkbasketId)
      .map((wb) => [String(wb.parentWorkbasketId), wb]),
  ), [qcOnlyWorkbaskets]);
  const resolvePrimaryAndQcLink = (workbasketId) => {
    const primary = primaryWorkbaskets.find((wb) => String(wb._id) === String(workbasketId || ''));
    if (!primary) {
      showToast('Please select an active primary workbasket', 'error');
      return null;
    }
    const linkedQc = qcWorkbasketByPrimaryId.get(String(primary._id));
    if (!linkedQc) {
      showToast('Selected workbasket must have an active linked QC workbasket', 'error');
      return null;
    }
    return {
      workbasketId: String(primary._id),
      qcWorkbasketId: String(linkedQc._id),
    };
  };
  const setUserActionLoading = (xID, isLoading) => {
    if (!xID) return;
    setActionLoadingByUser((prev) => ({
      ...prev,
      [xID]: isLoading,
    }));
  };

  const closePendingConfirmation = () => {
    setPendingConfirmation(null);
  };

  const openActionConfirmation = ({
    title,
    description,
    confirmText = 'Confirm',
    danger = false,
    loadingKey = null,
    onConfirm,
  }) => {
    setPendingConfirmation({
      title,
      description,
      confirmText,
      danger,
      loadingKey,
      onConfirm,
    });
  };

  const isConfirmActionLoading = Boolean(
    pendingConfirmation?.loadingKey && actionLoadingByUser[pendingConfirmation.loadingKey],
  );

  useEffect(() => {
    loadAdminStats();
    loadAdminData();
  }, [activeTab]);


  useEffect(() => {
    const requestedTab = searchParams.get('tab');
    const allowedTabs = isWorkSettingsContext ? ['categories'] : ['users'];
    const fallbackTab = isWorkSettingsContext ? 'categories' : 'users';

    const nextTab = allowedTabs.includes(requestedTab) ? requestedTab : fallbackTab;
    if (nextTab !== activeTab) {
      setActiveTab(nextTab);
    }
  }, [searchParams, activeTab, isWorkSettingsContext]);

  useEffect(() => {
    return () => {
      Object.values(toastTimerRef.current).forEach((timerId) => {
        clearTimeout(timerId);
      });
    };
  }, []);

  const showGroupedLoadToast = (groupKey, message) => {
    if (toastLockRef.current[groupKey]) return;
    toastLockRef.current[groupKey] = true;
    showToast(message, 'error');
    toastTimerRef.current[groupKey] = setTimeout(() => {
      toastLockRef.current[groupKey] = false;
      delete toastTimerRef.current[groupKey];
    }, TOAST_DEDUPLICATION_WINDOW_MS);
  };

  const notifyLoadError = (error, groupKey) => {
    const errorType = getApiErrorType(error);
    if (errorType === 'empty') {
      return errorType;
    }

    if (errorType === 'unauthorized') {
      showGroupedLoadToast(`${groupKey}:401`, 'Session expired. Please log in again.');
    } else if (errorType === 'forbidden') {
      showGroupedLoadToast('admin-forbidden', 'You do not have permission to view this section.');
    } else if (errorType === 'server' || errorType === 'unknown') {
      showGroupedLoadToast(`${groupKey}:5xx`, 'Server error. Please try again.');
    } else if (errorType === 'network') {
      showGroupedLoadToast(`${groupKey}:network`, 'Unable to connect to server');
    }

    return errorType;
  };

  const ensureLoggedInAdminVisible = (loadedUsers = []) => {
    if (!loggedInUser || !loggedInUser.xID) {
      return loadedUsers;
    }

    const hasLoggedInUser = loadedUsers.some((user) => user?.xID === loggedInUser.xID);
    if (hasLoggedInUser) {
      return loadedUsers;
    }

    const fallbackAdminUser = {
      _id: loggedInUser.id || loggedInUser._id || loggedInUser.userId || loggedInUser.xID,
      id: loggedInUser.id || loggedInUser._id || loggedInUser.userId || loggedInUser.xID,
      xID: loggedInUser.xID,
      name: loggedInUser.name || loggedInUser.fullName || EMPTY_FIELD_PLACEHOLDER,
      email: loggedInUser.email || '',
      role: loggedInUser.role || 'ADMIN',
      status: loggedInUser.status || 'active',
      isActive: loggedInUser.status ? String(loggedInUser.status).toLowerCase() === 'active' : true,
      isSystem: Boolean(loggedInUser.isSystem),
      isPrimaryAdmin: true,
      passwordConfigured: true,
      restrictedClientIds: Array.isArray(loggedInUser.restrictedClientIds) ? loggedInUser.restrictedClientIds : [],
      firm: {
        name: loggedInUser.firmName || loggedInUser.firm?.name || null,
      },
    };

    return [fallbackAdminUser, ...loadedUsers];
  };

  const {
    fetchClients,
    fetchWorkbaskets,
    loadAdminStats,
    loadAdminData,
  } = useAdminDataLoader({
    activeTab,
    ensureLoggedInAdminVisible,
    notifyLoadError,
    setLoading,
    setTabError,
    setUsers,
    setCategories,
    setClients,
    setWorkbaskets,
    setAdminStats,
    setStatsEmpty,
    setStatsFailed,
    setUserLoadWarning,
    setWorkbasketLoadWarning,
  });

  const handleCreateUser = async (e) => {
    e.preventDefault();
    if (creatingUser) return;
    if (!(isPrimaryAdminActor || String(loggedInUser?.role || "").trim().toUpperCase() === "ADMIN")) {
      showToast('Admin access is required to manage team members.', 'error');
      return;
    }
    
    // PR 32: Only name and email are required (xID is auto-generated)
    if (!newUser.name || !newUser.email || !newUser.role || !Array.isArray(newUser.teamIds) || newUser.teamIds.length === 0) {
      showToast('Please fill in all required fields', 'error');
      return;
    }

    setCreatingUser(true);

    try {
      const normalizedRole = String(newUser.role || '').trim().toUpperCase();
      const createUserPayload = {
        ...newUser,
        reportsTo: newUser.reportsTo || null,
        role: ['EMPLOYEE', 'USER', 'STAFF'].includes(normalizedRole) ? 'USER' : normalizedRole,
      };
      const response = await adminApi.createUser(createUserPayload);
      
      if (response.success) {
        showToast(`User invited successfully! xID: ${response.data?.xID}.`, 'success');
        setUserSectionMessage(`User invite sent to ${newUser.email}.`);
        setShowCreateModal(false);
        setNewUser({
          name: '', email: '', role: '', department: '', reportsTo: '', teamIds: [], assignQcWorkbaskets: false, qcSamplingRate: null,
        });
        await Promise.all([loadAdminStats(), loadAdminData()]);
      } else {
        showToast(response.message || 'Failed to create user', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to create user', 'error');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserStatus = async (user) => {
    if (!(isPrimaryAdminActor || String(loggedInUser?.role || "").trim().toUpperCase() === "ADMIN")) {
      showToast('Admin access is required to manage team members.', 'error');
      return;
    }
    if (isPrimaryAdminUser(user)) {
      showToast('Primary admin cannot be deactivated', 'error');
      return;
    }
    const normalizedStatus = getNormalizedUserStatus(user);
    const isInvited = normalizedStatus === 'invited' || requiresPasswordSetup(user);
    const shouldActivate = isInvited ? false : normalizedStatus !== 'active';
    const action = isInvited ? 'cancel invite for' : (shouldActivate ? 'activate' : 'deactivate');
    const confirmationMessage = isInvited
      ? `Cancel invite for ${user?.name || user?.email || 'this user'}?`
      : `Are you sure you want to ${shouldActivate ? 'activate' : 'deactivate'} ${user?.name || user?.email || 'this user'}?`;

    openActionConfirmation({
      title: isInvited ? 'Cancel Invite' : `${shouldActivate ? 'Activate' : 'Deactivate'} Employee`,
      description: confirmationMessage,
      confirmText: isInvited ? 'Cancel Invite' : (shouldActivate ? 'Activate' : 'Deactivate'),
      danger: !shouldActivate || isInvited,
      loadingKey: user.xID,
      onConfirm: async () => {
        try {
          setUserActionLoading(user.xID, true);
          const response = await adminApi.updateUserStatus(user.xID, shouldActivate);
          
          if (response.success) {
            showToast(isInvited ? 'Invite cancelled successfully' : `User ${action}d successfully`, 'success');
            setUserSectionMessage(`User ${user?.name || user?.email || user?.xID} ${shouldActivate ? 'activated' : (isInvited ? 'invite cancelled' : 'deactivated')} successfully.`);
            await Promise.all([loadAdminStats(), loadAdminData()]);
            closePendingConfirmation();
          } else {
            showToast(response.message || (isInvited ? 'Failed to cancel invite' : `Failed to ${action} user`), 'error');
          }
        } catch (error) {
          showToast(error.response?.data?.message || (isInvited ? 'Failed to cancel invite' : `Failed to ${action} user`), 'error');
        } finally {
          setUserActionLoading(user.xID, false);
        }
      },
    });
  };

  const handleResendSetupEmail = async (xID) => {
    try {
      setUserActionLoading(xID, true);
      const response = await adminApi.resendSetupEmail(xID);
      
      if (response.success) {
        showToast(response.message || 'Setup link sent successfully', 'success');
        setUserSectionMessage(response.message || 'Setup link sent successfully.');
        await loadAdminData();
      } else {
        showToast(response.message || 'Failed to send setup link', 'error');
      }
    } catch (error) {
      showToast(error.message || error.response?.data?.message || 'Failed to send setup link', 'error');
    } finally {
      setUserActionLoading(xID, false);
    }
  };

  const handleUnlockAccount = async (user) => {
    setUnlockTargetUser(user);
    setOtpInput('');
    setOtpLoading(true);
    try {
      const response = await adminApi.sendUnlockOtp();
      if (response.success) {
        showToast('Verification code sent to your registered email.', 'success');
        setShowOtpModal(true);
      } else {
        showToast(response.message || 'Failed to send verification code.', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to send verification code.', 'error');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyAndUnlock = async (e) => {
    e?.preventDefault();
    if (!otpInput || otpInput.trim().length !== 6) {
      showToast('Please enter a valid 6-digit OTP.', 'error');
      return;
    }
    setOtpLoading(true);
    try {
      const response = await adminApi.unlockAccount(unlockTargetUser.xID, otpInput.trim());
      if (response.success) {
        showToast('Account unlocked successfully!', 'success');
        setUserSectionMessage('Account unlocked successfully.');
        setShowOtpModal(false);
        setUnlockTargetUser(null);
        setOtpInput('');
        await loadAdminData();
      } else {
        showToast(response.message || 'Failed to unlock account', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to unlock account', 'error');
    } finally {
      setOtpLoading(false);
    }
  };

  const handleLockAccount = async (xID) => {
    openActionConfirmation({
      title: 'Lock Account',
      description: 'Locking this user account will immediately log them out and prevent them from signing in. Are you sure you want to lock this account?',
      confirmText: 'Lock',
      danger: true,
      loadingKey: xID,
      onConfirm: async () => {
        try {
          setUserActionLoading(xID, true);
          const response = await adminApi.lockAccount(xID);
          if (response.success) {
            showToast('Account locked successfully!', 'success');
            setUserSectionMessage('Account locked successfully.');
            await loadAdminData();
            closePendingConfirmation();
          } else {
            showToast(response.message || 'Failed to lock account', 'error');
          }
        } catch (error) {
          showToast(error.response?.data?.message || 'Failed to lock account', 'error');
        } finally {
          setUserActionLoading(xID, false);
        }
      },
    });
  };

  const handleSendPasswordReset = async (user) => {
    openActionConfirmation({
      title: 'Send Password Reset',
      description: `Send a password reset link to ${user?.email || 'this user'}?`,
      confirmText: 'Send Reset Link',
      loadingKey: user?.xID,
      onConfirm: async () => {
        try {
          setUserActionLoading(user?.xID, true);
          const response = await adminApi.resetPassword(user.xID);
          if (response.success) {
            showToast(`Password reset link sent to ${user.email}`, 'success');
            setUserSectionMessage(`Password reset link sent to ${user.email}.`);
            await loadAdminData();
            closePendingConfirmation();
          } else {
            showToast(response.message || 'Failed to send password reset link', 'error');
          }
        } catch (error) {
          showToast(error.message || error.response?.data?.message || 'Failed to send password reset link', 'error');
        } finally {
          setUserActionLoading(user?.xID, false);
        }
      },
    });
  };

  const handleOpenAccessModal = async (user) => {
    let loadedClients = clients;
    try {
      const [clientsResp] = await Promise.all([fetchClients(), fetchWorkbaskets()]);
      if (clientsResp?.success && Array.isArray(clientsResp.data)) {
        loadedClients = clientsResp.data;
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to load clients', 'error');
      return;
    }

    setSelectedUserForAccess(user);
    setTraineeShieldDraft(user.traineeLaptopShield !== undefined ? user.traineeLaptopShield : null);
    setReportsToDraft(String(user.reportsTo || user.reportsToUserId || user.managerId || ''));
    setQcSamplingRateDraft(user.qcSamplingRate !== undefined && user.qcSamplingRate !== null ? user.qcSamplingRate : null);
    const userClientAccess = Array.isArray(user.clientAccess) ? user.clientAccess.map((id) => String(id)) : [];
    const selectedClientIds = loadedClients
      .filter((client) => userClientAccess.includes(String(client._id)))
      .map((client) => client.clientId);

    setRestrictedClientDraft(selectedClientIds);
    setClientAccessModeDraft(selectedClientIds.length > 0 ? 'SELECTED' : 'ALL');
    setSelectedWorkbasketDraft(
      Array.isArray(user.teamIds) && user.teamIds.length > 0
        ? user.teamIds.map((id) => String(id))
        : (user.teamId ? [String(user.teamId)] : [])
    );
    setShowAccessModal(true);
  };

  const isClientAllowedForDraft = (clientId) => restrictedClientDraft.includes(clientId);

  const handleToggleClientAccess = (clientId) => {
    setRestrictedClientDraft((prev) => (
      prev.includes(clientId)
        ? prev.filter((id) => id !== clientId)
        : [...prev, clientId]
    ));
  };

  const executeSaveUserAccessRemaining = async (targetUser = selectedUserForAccess) => {
    if (!targetUser) return;
    const canManageClientAccess = isPrimaryAdminActor || String(loggedInUser?.role || '').trim().toUpperCase() === 'ADMIN';
    const isPrimaryAdminTarget = String(targetUser?.role || '').trim().toUpperCase() === 'PRIMARY_ADMIN';

    if (canManageClientAccess && !isPrimaryAdminTarget && clientAccessModeDraft === 'SELECTED' && restrictedClientDraft.length === 0) {
      showToast('Select at least one client for Selected clients only mode.', 'error');
      return;
    }
    setSavingUserAccess(true);
    try {
      if (canManageClientAccess && !isPrimaryAdminTarget) {
        const response = await adminApi.updateRestrictedClients(
          targetUser.xID,
          clientAccessModeDraft === 'ALL' ? { accessMode: 'ALL' } : { accessMode: 'SELECTED', clientIds: restrictedClientDraft },
        );
        if (!response?.success) {
          showToast(response?.message || 'Failed to update client access', 'error');
          return;
        }
      }

      try {
        const selectedQcIds = selectedWorkbasketDraft.filter((teamId) => qcOnlyWorkbaskets.some((wb) => String(wb?._id) === String(teamId)));
        const wbResponse = await adminApi.updateUserWorkbaskets(targetUser.xID, {
          teamIds: selectedWorkbasketDraft,
          assignQcWorkbaskets: selectedQcIds.length > 0,
        });
        if (!wbResponse?.success) {
          showToast(wbResponse?.message || 'Client access saved, but workbasket update failed. Please retry.', 'error');
          return;
        }
      } catch (workbasketError) {
        showToast(workbasketError.response?.data?.message || 'Client access saved, but workbasket update failed. Please retry.', 'error');
        return;
      }

      try {
        const qcResponse = await adminApi.updateQcSamplingRate(targetUser.xID, {
          qcSamplingRate: qcSamplingRateDraft,
        });
        if (!qcResponse?.success) {
          showToast(qcResponse?.message || 'Access saved, but QC sampling rate update failed. Please retry.', 'error');
          return;
        }
      } catch (qcError) {
        showToast(qcError.response?.data?.message || 'Access saved, but QC sampling rate update failed. Please retry.', 'error');
        return;
      }

      const initialReportsTo = String(targetUser.reportsTo || targetUser.reportsToUserId || targetUser.managerId || '');
      if (canManageClientAccess && !isPrimaryAdminTarget && String(reportsToDraft || '') !== initialReportsTo) {
        try {
          const reportingRes = await adminApi.updateUserReporting(targetUser._id || targetUser.id || targetUser.xID, {
            reportsTo: reportsToDraft ? reportsToDraft : null,
          });
          if (!reportingRes?.success) {
            showToast(reportingRes?.message || 'Access saved, but reporting line update failed. Please retry.', 'error');
            return;
          }
        } catch (reportingError) {
          showToast(reportingError.response?.data?.message || 'Access saved, but reporting line update failed. Please retry.', 'error');
          return;
        }
      }

      showToast('User settings and access updated successfully', 'success');
      setShowAccessModal(false);
      setSelectedUserForAccess(null);
      setTraineeShieldDraft(null);
      setReportsToDraft('');
      setSelectedWorkbasketDraft([]);
      setClientAccessModeDraft('ALL');
      setQcSamplingRateDraft(null);
      await loadAdminData();
    } catch (saveAccessError) {
      showToast(saveAccessError.response?.data?.message || 'Failed to update user access', 'error');
    } finally {
      setSavingUserAccess(false);
    }
  };

  const handleSaveUserAccess = async () => {
    if (!selectedUserForAccess) return;

    const isShieldChanged = traineeShieldDraft !== (selectedUserForAccess.traineeLaptopShield ?? null);
    if (isShieldChanged) {
      if (!isPrimaryAdminActor) {
        showToast('Only the Primary Admin can change Trainee Laptop Shield settings.', 'error');
        return;
      }
      setSendingShieldOtp(true);
      try {
        await adminApi.sendTraineeShieldOtp(selectedUserForAccess.xID);
        setPendingShieldTarget({
          user: selectedUserForAccess,
          targetSetting: traineeShieldDraft,
          targetSettingLabel: traineeShieldDraft === true
            ? 'Active (Downloads Blocked)'
            : (traineeShieldDraft === false ? 'Exempt (Downloads Allowed)' : 'Inherit Firm Default'),
        });
        setShowTraineeShieldOtpModal(true);
        showToast('Authorization OTP sent to your partner email', 'info');
      } catch (otpErr) {
        showToast(otpErr.response?.data?.message || 'Failed to send OTP for Trainee Shield', 'error');
      } finally {
        setSendingShieldOtp(false);
      }
      return;
    }

    await executeSaveUserAccessRemaining(selectedUserForAccess);
  };

  const handleVerifyTraineeShieldOtp = async (otpCode) => {
    if (!pendingShieldTarget) return;
    setVerifyingShieldOtp(true);
    try {
      const shieldRes = await adminApi.updateTraineeShield(pendingShieldTarget.user.xID, {
        enabled: pendingShieldTarget.targetSetting,
        otp: otpCode,
      });
      if (!shieldRes?.success) {
        throw new Error(shieldRes?.message || 'Failed to update shield');
      }
      showToast('Trainee Laptop Shield setting saved successfully', 'success');
      const targetUser = pendingShieldTarget.user;
      setShowTraineeShieldOtpModal(false);
      setPendingShieldTarget(null);
      await executeSaveUserAccessRemaining(targetUser);
    } finally {
      setVerifyingShieldOtp(false);
    }
  };

  const handleResendTraineeShieldOtp = async () => {
    if (!pendingShieldTarget) return;
    setSendingShieldOtp(true);
    try {
      await adminApi.sendTraineeShieldOtp(pendingShieldTarget.user.xID);
      showToast('A fresh OTP has been sent to your registered partner email', 'success');
    } finally {
      setSendingShieldOtp(false);
    }
  };
  
  // Category Management Handlers
  const handleCreateCategory = async (e) => {
    e.preventDefault();
    
    if (!categoryForm.name || !categoryForm.name.trim()) {
      showToast('Please enter a category name', 'error');
      return;
    }
    if (!categoryForm.workbasketId) {
      showToast('Please select a workbasket', 'error');
      return;
    }
    const workbasketLink = resolvePrimaryAndQcLink(categoryForm.workbasketId);
    if (!workbasketLink) return;
    
    setSubmitting(true);
    
    try {
      const response = await categoryService.createCategory(
        categoryForm.name.trim(),
        categoryForm.requiresRelatedEmployeeUser === true,
        Number(categoryForm.defaultSlaDays) || 0,
        Number(categoryForm.qcPercent) || 0,
        workbasketLink,
      );
      
      if (response.success) {
        showToast('Category created successfully', 'success');
        setShowCategoryModal(false);
        setCategoryForm({ name: '', workbasketId: '', defaultSlaDays: '', qcPercent: '', requiresRelatedEmployeeUser: false });
        loadAdminData();
      } else {
        showToast(response.message || 'Failed to create category', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to create category', 'error');
    } finally {
      setSubmitting(false);
    }
  };
  
  const handleToggleCategoryStatus = async (category) => {
    const newStatus = !category.isActive;
    const action = newStatus ? 'enable' : 'disable';
    
    try {
      const response = await categoryService.toggleCategoryStatus(category._id, newStatus);
      
      if (response.success) {
        showToast(`Category ${action}d successfully`, 'success');
        loadAdminData();
      } else {
        showToast(response.message || `Failed to ${action} category`, 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || `Failed to ${action} category`, 'error');
    }
  };
  
  const handleAddSubcategory = async (e) => {
    e.preventDefault();
    
    if (!subcategoryForm.name || !subcategoryForm.name.trim()) {
      showToast('Please enter a subcategory name', 'error');
      return;
    }
    
    if (!selectedCategory) {
      showToast('No category selected', 'error');
      return;
    }
    if (!subcategoryForm.workbasketId) {
      showToast('Please select a workbasket', 'error');
      return;
    }
    const workbasketLink = resolvePrimaryAndQcLink(subcategoryForm.workbasketId);
    if (!workbasketLink) return;
    
    setSubmitting(true);
    
    try {
      const response = await categoryService.addSubcategory(
        selectedCategory._id,
        subcategoryForm.name.trim(),
        workbasketLink.workbasketId,
        subcategoryForm.requiresRelatedEmployeeUser === true,
        Number(subcategoryForm.defaultSlaDays) || 0,
        {
          qcPercent: Number(subcategoryForm.qcPercent) || 0,
          qcWorkbasketId: workbasketLink.qcWorkbasketId,
          sop: buildSubcategoryKnowledgePayload(subcategoryForm),
        },
      );
      
      if (response.success) {
        showToast('Subcategory added successfully', 'success');
        setShowSubcategoryModal(false);
        setSubcategoryForm(createEmptySubcategoryForm());
        setSelectedCategory(null);
        loadAdminData();
      } else {
        showToast(response.message || 'Failed to add subcategory', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to add subcategory', 'error');
    } finally {
      setSubmitting(false);
    }
  };
  
  const handleToggleSubcategoryStatus = async (category, subcategory) => {
    const newStatus = !subcategory.isActive;
    const action = newStatus ? 'enable' : 'disable';
    
    try {
      const response = await categoryService.toggleSubcategoryStatus(
        category._id,
        subcategory.id,
        newStatus
      );
      
      if (response.success) {
        showToast(`Subcategory ${action}d successfully`, 'success');
        loadAdminData();
      } else {
        showToast(response.message || `Failed to ${action} subcategory`, 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || `Failed to ${action} subcategory`, 'error');
    }
  };

  const handleEditCategory = (category) => {
    setEditCategoryForm({
      id: category._id,
      name: category.name || '',
      workbasketId: String(category.workbasketId || ''),
      defaultSlaDays: String(category.defaultSlaDays || ''),
      qcPercent: String(category.qcPercent || ''),
      requiresRelatedEmployeeUser: category.requiresRelatedEmployeeUser === true,
    });
    setShowEditCategoryModal(true);
  };

  const handleEditSubcategory = (category, subcategory) => {
    setEditSubcategoryForm({
      categoryId: category._id,
      subcategoryId: subcategory.id,
      name: subcategory.name || '',
      workbasketId: String(subcategory.workbasketId || ''),
      defaultSlaDays: String(subcategory.defaultSlaDays || ''),
      qcPercent: String(subcategory.qcPercent || ''),
      requiresRelatedEmployeeUser: subcategory.requiresRelatedEmployeeUser === true,
      sopTitle: String(subcategory?.sop?.title || ''),
      sopBody: String(subcategory?.sop?.body || ''),
      sopLinks: normalizeKnowledgeLinkDrafts(subcategory?.sop?.links),
      sopFiles: normalizeKnowledgeFileDrafts(subcategory?.sop?.files),
    });
    setShowEditSubcategoryModal(true);
  };

  const handleUploadKnowledgeFile = async (file) => {
    if (!file) return;
    if (!editSubcategoryForm.categoryId || !editSubcategoryForm.subcategoryId) {
      showToast('Save the subcategory first before uploading files.', 'error');
      return;
    }

    setKnowledgeFileUploading(true);
    try {
      const response = await categoryService.uploadSubcategoryKnowledgeFile(
        editSubcategoryForm.categoryId,
        editSubcategoryForm.subcategoryId,
        file,
      );
      if (response.success) {
        const uploadedFile = response.data?.file || null;
        if (uploadedFile) {
          setEditSubcategoryForm((prev) => ({
            ...prev,
            sopFiles: normalizeKnowledgeFileDrafts([
              ...(Array.isArray(prev.sopFiles) ? prev.sopFiles.filter((file) => String(file.id) !== String(uploadedFile.id)) : []),
              uploadedFile,
            ]),
          }));
        }
        showToast('Knowledge file uploaded successfully', 'success');
      } else {
        showToast(response.message || 'Failed to upload knowledge file', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || error.message || 'Failed to upload knowledge file', 'error');
    } finally {
      setKnowledgeFileUploading(false);
    }
  };

  const handleDeleteKnowledgeFile = async (fileId) => {
    if (!editSubcategoryForm.categoryId || !editSubcategoryForm.subcategoryId || !fileId) return;
    if (!confirm('Remove this knowledge file?')) return;

    try {
      const response = await categoryService.deleteSubcategoryKnowledgeFile(
        editSubcategoryForm.categoryId,
        editSubcategoryForm.subcategoryId,
        fileId,
      );
      if (response.success) {
        setEditSubcategoryForm((prev) => ({
          ...prev,
          sopFiles: normalizeKnowledgeFileDrafts((prev.sopFiles || []).filter((file) => String(file.id) !== String(fileId))),
        }));
        showToast('Knowledge file removed successfully', 'success');
      } else {
        showToast(response.message || 'Failed to remove knowledge file', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || error.message || 'Failed to remove knowledge file', 'error');
    }
  };

  const handleUpdateCategory = async (e) => {
    e.preventDefault();
    if (!editCategoryForm.workbasketId) {
      showToast('Please select a workbasket', 'error');
      return;
    }
    const workbasketLink = resolvePrimaryAndQcLink(editCategoryForm.workbasketId);
    if (!workbasketLink) return;
    setSubmitting(true);
    try {
      const response = await categoryService.updateCategory(
        editCategoryForm.id,
        editCategoryForm.name.trim(),
        editCategoryForm.requiresRelatedEmployeeUser === true,
        Number(editCategoryForm.defaultSlaDays) || 0,
        Number(editCategoryForm.qcPercent) || 0,
        workbasketLink,
      );
      if (response.success) {
        setShowEditCategoryModal(false);
        setEditCategoryForm({ id: '', name: '', workbasketId: '', defaultSlaDays: '', qcPercent: '', requiresRelatedEmployeeUser: false });
        showToast('Category updated successfully', 'success');
        loadAdminData();
      } else showToast(response.message || 'Failed to update category', 'error');
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to update category', 'error');
    } finally { setSubmitting(false); }
  };

  const handleUpdateSubcategory = async (e) => {
    e.preventDefault();
    if (!editSubcategoryForm.workbasketId) {
      showToast('Please select a workbasket', 'error');
      return;
    }
    const workbasketLink = resolvePrimaryAndQcLink(editSubcategoryForm.workbasketId);
    if (!workbasketLink) return;
    setSubmitting(true);
    try {
      const response = await categoryService.updateSubcategory(
        editSubcategoryForm.categoryId,
        editSubcategoryForm.subcategoryId,
        editSubcategoryForm.name.trim(),
        workbasketLink.workbasketId,
        editSubcategoryForm.requiresRelatedEmployeeUser === true,
        Number(editSubcategoryForm.defaultSlaDays) || 0,
        {
          qcPercent: Number(editSubcategoryForm.qcPercent) || 0,
          qcWorkbasketId: workbasketLink.qcWorkbasketId,
          sop: buildSubcategoryKnowledgePayload(editSubcategoryForm),
        },
      );
      if (response.success) {
        setShowEditSubcategoryModal(false);
        setEditSubcategoryForm({
          categoryId: '',
          subcategoryId: '',
          ...createEmptySubcategoryForm(),
        });
        showToast('Subcategory updated successfully', 'success');
        loadAdminData();
      } else showToast(response.message || 'Failed to update subcategory', 'error');
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to update subcategory', 'error');
    } finally { setSubmitting(false); }
  };

  const handleOpenBulkPaste = (mode) => {
    setBulkPasteMode(mode);
    setBulkPasteInput('');
    setShowBulkPasteModal(true);
  };

  const handleOpenBulkUpload = (type) => {
    setBulkUploadType(type);
    setShowBulkUploadModal(true);
  };

  const handleBulkPasteSubmit = async (event) => {
    event.preventDefault();
    const rows = bulkPasteInput
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    if (rows.length === 0) {
      showToast('Paste at least one row before saving.', 'error');
      return;
    }

    setBulkPasteInProgress(true);
    let createdCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    const findEligiblePrimaryAndQc = (rawWorkbasket) => {
      const workbasketValue = String(rawWorkbasket || '').trim();
      if (!workbasketValue) return null;
      const normalizedWorkbasket = workbasketValue.toLowerCase();
      const matchedPrimary = primaryWorkbaskets.find((workbasket) => {
        const byId = String(workbasket._id) === workbasketValue;
        const byName = String(workbasket.name || '').trim().toLowerCase() === normalizedWorkbasket;
        return byId || byName;
      });
      if (!matchedPrimary) return null;
      const linkedQc = qcWorkbasketByPrimaryId.get(String(matchedPrimary._id));
      if (!linkedQc) return null;
      return {
        workbasketId: String(matchedPrimary._id),
        qcWorkbasketId: String(linkedQc._id),
      };
    };

    try {
      if (bulkPasteMode === 'categories') {
        const existingCategoryNames = new Set(categories.map((entry) => entry.name.trim().toLowerCase()));

        for (const row of rows) {
          const [rawName, rawWorkbasket] = parseDelimitedLine(row);
          const name = rawName?.trim();
          const workbasketLink = findEligiblePrimaryAndQc(rawWorkbasket);
          if (!name || !workbasketLink) {
            skippedCount += !name ? 1 : 0;
            failedCount += name && !workbasketLink ? 1 : 0;
            continue;
          }
          const key = name.toLowerCase();
          if (existingCategoryNames.has(key)) {
            skippedCount += 1;
            continue;
          }

          try {
            await categoryService.createCategory(name, false, 0, 0, workbasketLink);
            existingCategoryNames.add(key);
            createdCount += 1;
          } catch {
            failedCount += 1;
          }
        }
      }

      if (bulkPasteMode === 'subcategories') {
        const categoryIndex = new Map(
          categories.map((entry) => [entry.name.trim().toLowerCase(), entry])
        );
        const subcategoryIndex = new Map(
          categories.map((entry) => [
            entry.name.trim().toLowerCase(),
            new Set((entry.subcategories || []).map((sub) => sub.name.trim().toLowerCase())),
          ])
        );

        for (const row of rows) {
          const [rawCategoryName, rawSubcategoryName, rawWorkbasket] = parseDelimitedLine(row);
          const categoryName = rawCategoryName?.trim();
          const subcategoryName = rawSubcategoryName?.trim();
          const workbasketValue = rawWorkbasket?.trim();

          if (!categoryName || !subcategoryName || !workbasketValue) {
            skippedCount += 1;
            continue;
          }
          const workbasketLink = findEligiblePrimaryAndQc(workbasketValue);
          if (!workbasketLink) {
            failedCount += 1;
            continue;
          }

          const categoryKey = categoryName.toLowerCase();
          let category = categoryIndex.get(categoryKey);

          if (!category) {
            try {
              await categoryService.createCategory(categoryName, false, 0, 0, workbasketLink);
              const refreshed = await categoryService.getAdminCategories(false);
              const refreshedCategories = Array.isArray(refreshed?.data) ? refreshed.data.map(normalizeCategory).filter(Boolean) : [];
              refreshedCategories.forEach((entry) => {
                categoryIndex.set(entry.name.trim().toLowerCase(), entry);
                subcategoryIndex.set(
                  entry.name.trim().toLowerCase(),
                  new Set((entry.subcategories || []).map((sub) => sub.name.trim().toLowerCase()))
                );
              });
              category = categoryIndex.get(categoryKey);
            } catch {
              failedCount += 1;
              continue;
            }
          }

          const knownSubcategories = subcategoryIndex.get(categoryKey) || new Set();
          const subcategoryKey = subcategoryName.toLowerCase();
          if (knownSubcategories.has(subcategoryKey)) {
            skippedCount += 1;
            continue;
          }

          try {
            await categoryService.addSubcategory(category._id, subcategoryName, workbasketLink.workbasketId, false, 0, {
              qcWorkbasketId: workbasketLink.qcWorkbasketId,
            });
            knownSubcategories.add(subcategoryKey);
            subcategoryIndex.set(categoryKey, knownSubcategories);
            createdCount += 1;
          } catch {
            failedCount += 1;
          }
        }
      }

      if (bulkPasteMode === 'clients') {
        const existingClientNames = new Set(clients.map((entry) => String(entry.businessName || '').trim().toLowerCase()));
        const rowsWithoutHeader = rows.filter((row, index) => {
          if (index !== 0) return true;
          const [firstCell] = parseDelimitedLine(row);
          return String(firstCell || '').trim().toLowerCase() !== 'businessname';
        });

        for (const row of rowsWithoutHeader) {
          const parsed = parseDelimitedLine(row);
          const isNewOrder = String(parsed[1] || '').includes('@');
          const [
            businessName,
            businessEmail,
            primaryContactNumber,
            businessAddress,
            PAN,
            CIN,
            TAN,
            GST,
            secondaryContactNumber,
          ] = isNewOrder
            ? parsed
            : [
              parsed[0],
              parsed[3],
              parsed[2],
              parsed[1],
              parsed[5],
              parsed[8],
              parsed[7],
              parsed[6],
              parsed[4],
            ];
          const requiredValues = [businessName, primaryContactNumber, businessEmail].map((value) => value?.trim());
          const [trimmedName, trimmedPrimary, trimmedEmail] = requiredValues;

          if (!trimmedName || !trimmedPrimary || !trimmedEmail) {
            skippedCount += 1;
            continue;
          }

          const clientKey = trimmedName.toLowerCase();
          if (existingClientNames.has(clientKey)) {
            skippedCount += 1;
            continue;
          }

          try {
            await clientApi.createClient({
              businessName: trimmedName,
              primaryContactNumber: trimmedPrimary,
              businessEmail: trimmedEmail,
              ...(businessAddress?.trim() && { businessAddress: businessAddress.trim() }),
              ...(secondaryContactNumber?.trim() && { secondaryContactNumber: secondaryContactNumber.trim() }),
              ...(PAN?.trim() && { PAN: PAN.trim() }),
              ...(GST?.trim() && { GST: GST.trim() }),
              ...(TAN?.trim() && { TAN: TAN.trim() }),
              ...(CIN?.trim() && { CIN: CIN.trim() }),
            });
            existingClientNames.add(clientKey);
            createdCount += 1;
          } catch {
            failedCount += 1;
          }
        }
      }

      await loadAdminData();
      showToast(`Bulk save complete: ${createdCount} created, ${skippedCount} skipped, ${failedCount} failed.`, failedCount > 0 ? 'warning' : 'success');
      if (createdCount > 0) {
        setShowBulkPasteModal(false);
        setBulkPasteInput('');
      }
    } finally {
      setBulkPasteInProgress(false);
    }
  };

  // Client Management Handlers
  const handleCreateClient = async (e) => {
    e.preventDefault();
    
    if (!clientForm.businessName || !clientForm.primaryContactNumber || !clientForm.businessEmail) {
      showToast('Please fill in all required fields', 'error');
      return;
    }
    
    setSubmitting(true);
    
    try {
      // Explicit payload construction - DO NOT spread form state
      const payload = {
        businessName: clientForm.businessName,
        businessEmail: clientForm.businessEmail,
        primaryContactNumber: clientForm.primaryContactNumber,
        ...(clientForm.businessAddress && { businessAddress: clientForm.businessAddress }),
        ...(clientForm.secondaryContactNumber && { secondaryContactNumber: clientForm.secondaryContactNumber }),
        ...(clientForm.PAN && { PAN: clientForm.PAN }),
        ...(clientForm.TAN && { TAN: clientForm.TAN }),
        ...(clientForm.GST && { GST: clientForm.GST }),
        ...(clientForm.CIN && { CIN: clientForm.CIN }),
      };
      
      // Frontend safety assertion - detect deprecated fields
      if ('latitude' in payload || 'longitude' in payload || 'businessPhone' in payload) {
        throw new Error('Deprecated fields detected in client payload');
      }
      
      const response = await clientApi.createClient(payload);
      
      if (response.success) {
        showToast(`Client created successfully! Client ID: ${response.data?.clientId}`, 'success');
        await fetchClients();
        setShowClientModal(false);
        setClientForm({
          businessName: '',
          businessAddress: '',
          primaryContactNumber: '',
          secondaryContactNumber: '',
          businessEmail: '',
          PAN: '',
          GST: '',
          TAN: '',
          CIN: '',
        });
        loadAdminData();
      } else {
        showToast(response.message || 'Failed to create client', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || error.message || 'Failed to create client', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditClient = async (client) => {
    setSelectedClient(client);
    setClientForm({
      businessName: client.businessName,
      businessAddress: client.businessAddress,
      primaryContactNumber: client.primaryContactNumber || '',
      secondaryContactNumber: client.secondaryContactNumber || '',
      businessEmail: client.businessEmail,
      PAN: client.PAN || '',
      GST: client.GST || '',
      TAN: client.TAN || '',
      CIN: client.CIN || '',
      description: client.clientFactSheet?.description || '',
      notes: client.clientFactSheet?.notes || '',
    });
    // Load existing files
    setFactSheetFiles(client.clientFactSheet?.files || []);
    setShowClientModal(true);
  };

  const handleUpdateClient = async (e) => {
    e.preventDefault();
    
    if (!selectedClient) {
      showToast('No client selected', 'error');
      return;
    }
    
    // Only allow updating email and contact numbers
    if (!clientForm.primaryContactNumber || !clientForm.businessEmail) {
      showToast('Primary contact number and business email are required', 'error');
      return;
    }
    
    setSubmitting(true);
    
    try {
      // Only send editable fields to backend
      const updateData = {
        businessEmail: clientForm.businessEmail,
        primaryContactNumber: clientForm.primaryContactNumber,
        secondaryContactNumber: clientForm.secondaryContactNumber,
      };

      if (selectedClient.isDefaultClient || selectedClient.isSystemClient || selectedClient.isInternal) {
        updateData.businessName = clientForm.businessName;
        updateData.businessAddress = clientForm.businessAddress;
      }
      
      const response = await clientApi.updateClient(selectedClient.clientId, updateData);
      
      if (response.success) {
        // Also update fact sheet if description or notes changed
        if (clientForm.description || clientForm.notes) {
          await clientApi.updateClientFactSheet(
            selectedClient.clientId,
            clientForm.description,
            clientForm.notes
          );
        }
        
        showToast('Client updated successfully', 'success');
        setShowClientModal(false);
        setSelectedClient(null);
        setClientForm({
          businessName: '',
          businessAddress: '',
          primaryContactNumber: '',
          secondaryContactNumber: '',
          businessEmail: '',
          PAN: '',
          GST: '',
          TAN: '',
          CIN: '',
          description: '',
          notes: '',
        });
        setFactSheetFiles([]);
        loadAdminData();
      } else {
        showToast(response.message || 'Failed to update client', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to update client', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleClientStatus = async (client) => {
    if (!client?.clientId) {
      showToast('Client record is missing an ID.', 'error');
      return;
    }

    const isProtectedClient = client.isDefaultClient || client.isSystemClient || client.isInternal;
    if (isProtectedClient && isClientCurrentlyActive(client)) {
      showToast('Default client cannot be deactivated.', 'error');
      return;
    }

    setClientStatusOtpTarget(client);
    setClientStatusOtpInput('');
    setClientStatusVerificationToken('');
    setClientStatusOtpMessage('');
  };

  const closeClientStatusOtpModal = () => {
    if (sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus) return;
    setClientStatusOtpTarget(null);
    setClientStatusOtpInput('');
    setClientStatusVerificationToken('');
    setClientStatusOtpMessage('');
  };

  const handleSendClientStatusOtp = async () => {
    if (!clientStatusOtpTarget?.clientId) return;
    setSendingClientStatusOtp(true);
    setClientStatusOtpMessage('');
    try {
      await clientApi.sendClientStatusOtp(clientStatusOtpTarget.clientId);
      setClientStatusOtpMessage('OTP sent.');
      showToast('OTP sent successfully.', 'success');
    } catch (error) {
      const message = error?.response?.data?.message || 'Failed to send OTP.';
      setClientStatusOtpMessage(message);
      showToast(message, 'error');
    } finally {
      setSendingClientStatusOtp(false);
    }
  };

  const handleVerifyClientStatusOtp = async () => {
    if (!clientStatusOtpTarget?.clientId) return;
    const normalizedOtp = String(clientStatusOtpInput || '').trim();
    if (!/^\d{6}$/.test(normalizedOtp)) {
      const message = 'Please enter a valid 6-digit OTP.';
      setClientStatusOtpMessage(message);
      showToast(message, 'error');
      return;
    }

    setVerifyingClientStatusOtp(true);
    try {
      const response = await clientApi.verifyClientStatusOtp(clientStatusOtpTarget.clientId, normalizedOtp);
      setClientStatusVerificationToken(response?.data?.verificationToken || '');
      setClientStatusOtpMessage('OTP verified.');
      showToast('OTP verified successfully.', 'success');
    } catch (error) {
      const message = error?.response?.data?.message || 'Failed to verify OTP.';
      setClientStatusOtpMessage(message);
      showToast(message, 'error');
    } finally {
      setVerifyingClientStatusOtp(false);
    }
  };

  const confirmToggleClientStatus = async () => {
    if (!clientStatusOtpTarget?.clientId || !clientStatusVerificationToken) return;
    const isCurrentlyActive = isClientCurrentlyActive(clientStatusOtpTarget);
    const nextIsActive = !isCurrentlyActive;
    try {
      setSavingClientStatus(true);
      const response = await clientApi.toggleClientStatus(
        clientStatusOtpTarget.clientId,
        nextIsActive,
        clientStatusVerificationToken,
      );

      if (!response?.success) {
        throw new Error(response?.message || 'Failed to update client status.');
      }

      showToast(`Client ${nextIsActive ? 'activated' : 'deactivated'} successfully`, 'success');
      closeClientStatusOtpModal();
      loadAdminData();
    } catch (error) {
      const message = error?.response?.data?.message || error?.message || 'Failed to update client status.';
      setClientStatusOtpMessage(message);
      showToast(message, 'error');
    } finally {
      setSavingClientStatus(false);
    }
  };

  // Client Fact Sheet File Handlers
  const handleUploadFactSheetFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !selectedClient) return;

    setUploadingFactSheetFile(true);
    try {
      const response = await clientApi.uploadFactSheetFile(selectedClient.clientId, file);
      
      if (response.success) {
        showToast('File uploaded successfully', 'success');
        // Add file to list
        setFactSheetFiles([...factSheetFiles, response.data]);
        // Clear file input
        e.target.value = '';
      } else {
        showToast(response.message || 'Failed to upload file', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to upload file', 'error');
    } finally {
      setUploadingFactSheetFile(false);
    }
  };

  const handleDeleteFactSheetFile = async (fileId) => {
    if (!selectedClient) return;
    
    if (!confirm('Are you sure you want to delete this file?')) {
      return;
    }

    try {
      const response = await clientApi.deleteFactSheetFile(selectedClient.clientId, fileId);
      
      if (response.success) {
        showToast('File deleted successfully', 'success');
        // Remove file from list
        setFactSheetFiles(factSheetFiles.filter(f => f.fileId !== fileId));
      } else {
        showToast(response.message || 'Failed to delete file', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to delete file', 'error');
    }
  };

  const handleOpenChangeNameModal = (client) => {
    setSelectedClient(client);
    setChangeNameForm({
      newBusinessName: '',
      reason: '',
    });
    setShowChangeNameModal(true);
  };

  const handleChangeLegalName = async (e) => {
    e.preventDefault();
    
    if (!selectedClient) {
      showToast('No client selected', 'error');
      return;
    }
    
    if (!changeNameForm.newBusinessName || !changeNameForm.newBusinessName.trim()) {
      showToast('New business name is required', 'error');
      return;
    }
    
    if (!changeNameForm.reason || !changeNameForm.reason.trim()) {
      showToast('Reason for name change is required for audit compliance', 'error');
      return;
    }
    
    setSubmitting(true);
    
    try {
      const response = await clientApi.changeLegalName(
        selectedClient.clientId,
        changeNameForm.newBusinessName.trim(),
        changeNameForm.reason.trim()
      );
      
      if (response.success) {
        showToast('Client legal name changed successfully', 'success');
        setShowChangeNameModal(false);
        setSelectedClient(null);
        setChangeNameForm({
          newBusinessName: '',
          reason: '',
        });
        loadAdminData();
      } else {
        showToast(response.message || 'Failed to change client name', 'error');
      }
    } catch (error) {
      showToast(error.response?.data?.message || 'Failed to change client name', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseClientModal = () => {
    setShowClientModal(false);
    setSelectedClient(null);
    setClientForm({
      businessName: '',
      businessAddress: '',
      primaryContactNumber: '',
      secondaryContactNumber: '',
      businessEmail: '',
      PAN: '',
      GST: '',
      TAN: '',
      CIN: '',
      description: '',
      notes: '',
    });
    setFactSheetFiles([]);
  };
  
  const handleCloseChangeNameModal = () => {
    setShowChangeNameModal(false);
    setSelectedClient(null);
    setChangeNameForm({
      newBusinessName: '',
      reason: '',
    });
  };

  const handleEditUser = (user) => {
    handleOpenAccessModal(user);
  };

  const handleRefreshAdminSurface = async () => {
    await Promise.allSettled([loadAdminStats(), loadAdminData()]);
  };

  if (loading) {
    return (
      <PlatformShell
        moduleLabel="Settings"
        title={isWorkSettingsContext ? "Category Management" : "Users & Team"}
        subtitle={isWorkSettingsContext ? "Create and manage docket categories and subcategories." : "Manage users, access control, and security actions."}
      >
        <TableSkeleton rows={7} />
      </PlatformShell>
    );
  }

  return (
    <PlatformShell
      moduleLabel="Settings"
      title={isWorkSettingsContext ? "Category Management" : "Users & Team"}
      subtitle={isWorkSettingsContext ? "Create and manage docket categories and subcategories." : "Manage users, access control, and security actions."}
      actions={(<Button variant="outline" onClick={() => void handleRefreshAdminSurface()}>Refresh</Button>)}
    >
      <div className="min-h-screen bg-slate-50/50 pb-16 font-sans">
        <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 space-y-6">
          {/* Go Back to Settings Link */}
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => navigate(ROUTES.SETTINGS(firmSlug))}
              className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400 hover:text-indigo-600 transition"
            >
              ← Go back to settings
            </button>
          </div>
          <div className="admin">
        <div className="admin__toolbar">
          <div className="admin__tabs" aria-label="Admin sections">
            {!isWorkSettingsContext && (
              <div className="flex items-center gap-2">
                <Button
                  variant={activeTab === 'users' ? 'primary' : 'default'}
                  onClick={() => { setActiveTab('users'); setSearchParams({ tab: 'users' }); }}
                >
                  User Management ({statsFailed ? '--' : adminStats.totalUsers})
                </Button>
                <Button
                  variant="outline"
                  onClick={() => navigate(ROUTES.HIERARCHY(firmSlug))}
                  title="View interactive firm organization hierarchy"
                >
                  Org Structure ⑂
                </Button>
              </div>
            )}
            {isWorkSettingsContext && (
              <Button
                variant={activeTab === 'categories' ? 'primary' : 'default'}
                onClick={() => {
                  setActiveTab('categories');
                  setSearchParams({ tab: 'categories', context: 'work-settings' });
                }}
              >
                Categories ({statsFailed ? '--' : adminStats.totalCategories})
              </Button>
            )}
          </div>

          {(statsFailed || tabError?.message || statsEmpty) ? (
            <div className="admin__status-stack" role="status" aria-live="polite">
              {statsFailed ? <p className="admin__status admin__status--warning">Some statistics are temporarily unavailable.</p> : null}
              {tabError?.message ? <p className="admin__status admin__status--error">{tabError.message}</p> : null}
              {statsEmpty ? <p className="admin__status admin__status--info">No statistics are available yet for this workspace.</p> : null}
            </div>
          ) : null}
        </div>

        {activeTab === 'users' && (
          <AdminUsersSection
            users={filteredUsers}
            onViewOrgChart={() => navigate(ROUTES.HIERARCHY(firmSlug))}
            canCreateUsers={isPrimaryAdminActor || normalizeAdminRole(loggedInUser?.role) === 'ADMIN'}
            onBulkUpload={() => handleOpenBulkUpload('team')}
            onDownloadTemplate={() => downloadBulkTemplate('team')}
            onCreateUser={() => setShowCreateModal(true)}
            onEditUser={workbasketLoadWarning ? () => showToast('Workbaskets could not be loaded. User workbasket assignment controls may be unavailable.', 'error') : handleEditUser}
            onResendInvite={handleResendSetupEmail}
            onToggleUserStatus={handleToggleUserStatus}
            onUnlock={handleUnlockAccount}
            onLock={handleLockAccount}
            onResetPassword={handleSendPasswordReset}
            actionLoadingByUser={actionLoadingByUser}
            sectionMessage={[userSectionMessage, userLoadWarning, workbasketLoadWarning].filter(Boolean).join(' ')}
          />
        )}

        {activeTab === 'clients' && (
          <AdminClientsSection
            clients={filteredClientsList}
            hasAdditionalClients={hasAdditionalClients}
            defaultClients={defaultClients}
            tabError={tabError}
            onRetry={loadAdminData}
            onBulkUpload={() => handleOpenBulkUpload('clients')}
            onDownloadTemplate={() => downloadBulkTemplate('clients')}
            onBulkPaste={() => handleOpenBulkPaste('clients')}
            onCreateClient={() => {
              setSelectedClient(null);
              setClientForm({
                businessName: '',
                businessAddress: '',
                primaryContactNumber: '',
                secondaryContactNumber: '',
                businessEmail: '',
                PAN: '',
                GST: '',
                TAN: '',
                CIN: '',
              });
              setShowClientModal(true);
            }}
            onEditClient={handleEditClient}
            onToggleClientStatus={handleToggleClientStatus}
            StatusBadge={AdminStatusBadge}
          />
        )}

        {activeTab === 'categories' && (
          <AdminCategoriesSection
            categories={categories}
            workbasketNameById={workbasketNameById}
            qcWorkbasketByPrimaryId={qcWorkbasketByPrimaryId}
            onBulkUpload={() => handleOpenBulkUpload('categories')}
            onDownloadTemplate={() => downloadBulkTemplate('categories')}
            onCreateCategory={() => setShowCategoryModal(true)}
            onAddSubcategory={(category) => {
              setSelectedCategory(category);
              const emptyForm = createEmptySubcategoryForm();
              const categoryWbActive = category?.workbasketId
                && primaryWorkbaskets.some((w) => String(w._id) === String(category.workbasketId));
              if (categoryWbActive) {
                emptyForm.workbasketId = String(category.workbasketId);
              } else if (primaryWorkbaskets.length === 1) {
                emptyForm.workbasketId = String(primaryWorkbaskets[0]._id);
              }
              setSubcategoryForm(emptyForm);
              setShowSubcategoryModal(true);
            }}
            onToggleCategoryStatus={handleToggleCategoryStatus}
            onEditCategory={handleEditCategory}
            onToggleSubcategoryStatus={handleToggleSubcategoryStatus}
            onEditSubcategory={handleEditSubcategory}
            StatusBadge={AdminStatusBadge}
          />
        )}

      </div>

      {/* Create User Modal */}
      <BulkUploadModal
        isOpen={showBulkUploadModal}
        onClose={() => setShowBulkUploadModal(false)}
        type={bulkUploadType}
        title={`Bulk Upload ${bulkUploadType === 'team' ? 'Team' : bulkUploadType.charAt(0).toUpperCase() + bulkUploadType.slice(1)}`}
        onImported={loadAdminData}
        showToast={(message, level) => showToast(message, level === 'error' ? 'error' : 'success')}
      />

      <CreateUserModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onSubmit={handleCreateUser}
        newUser={newUser}
        setNewUser={setNewUser}
        creatingUser={creatingUser}
        primaryWorkbaskets={primaryWorkbaskets}
        qcOnlyWorkbaskets={qcOnlyWorkbaskets}
        workbasketLoadWarning={workbasketLoadWarning}
        firmUsers={users}
      />

      <UserAccessModal
        isOpen={showAccessModal}
        onClose={() => {
          setShowAccessModal(false);
          setSelectedUserForAccess(null);
          setRestrictedClientDraft([]);
          setSelectedWorkbasketDraft([]);
          setQcSamplingRateDraft(null);
          setReportsToDraft('');
        }}
        selectedUser={selectedUserForAccess}
        firmUsers={users}
        reportsToDraft={reportsToDraft}
        setReportsToDraft={setReportsToDraft}
        primaryWorkbaskets={primaryWorkbaskets}
        qcOnlyWorkbaskets={qcOnlyWorkbaskets}
        selectedWorkbasketDraft={selectedWorkbasketDraft}
        setSelectedWorkbasketDraft={setSelectedWorkbasketDraft}
        qcSamplingRateDraft={qcSamplingRateDraft}
        setQcSamplingRateDraft={setQcSamplingRateDraft}
        traineeShieldDraft={traineeShieldDraft}
        setTraineeShieldDraft={setTraineeShieldDraft}
        isPrimaryAdminActor={isPrimaryAdminActor}
        clients={clients}
        restrictedClientDraft={restrictedClientDraft}
        clientAccessModeDraft={clientAccessModeDraft}
        setClientAccessModeDraft={setClientAccessModeDraft}
        canManageClientAccess={isPrimaryAdminActor || String(loggedInUser?.role || '').trim().toUpperCase() === 'ADMIN'}
        isPrimaryAdminTarget={String(selectedUserForAccess?.role || '').trim().toUpperCase() === 'PRIMARY_ADMIN'}
        isClientAllowedForDraft={isClientAllowedForDraft}
        onToggleClientAccess={handleToggleClientAccess}
        onSave={handleSaveUserAccess}
        saving={savingUserAccess || sendingShieldOtp}
        workbasketLoadWarning={workbasketLoadWarning}
      />

      <TraineeShieldOtpModal
        isOpen={showTraineeShieldOtpModal}
        onClose={() => {
          setShowTraineeShieldOtpModal(false);
          setPendingShieldTarget(null);
        }}
        userName={pendingShieldTarget?.user?.name || 'Staff Member'}
        userXid={pendingShieldTarget?.user?.xID || ''}
        targetSettingLabel={pendingShieldTarget?.targetSettingLabel || ''}
        onVerify={handleVerifyTraineeShieldOtp}
        onResendOtp={handleResendTraineeShieldOtp}
        loading={verifyingShieldOtp}
        resending={sendingShieldOtp}
      />

      <ActionConfirmModal
        isOpen={Boolean(pendingConfirmation)}
        title={pendingConfirmation?.title}
        description={pendingConfirmation?.description}
        confirmText={pendingConfirmation?.confirmText}
        danger={pendingConfirmation?.danger}
        loading={isConfirmActionLoading}
        onCancel={closePendingConfirmation}
        onConfirm={() => pendingConfirmation?.onConfirm?.()}
      />
      
      <AdminBulkPasteModal
        isOpen={showBulkPasteModal}
        onClose={() => setShowBulkPasteModal(false)}
        mode={bulkPasteMode}
        input={bulkPasteInput}
        onInputChange={setBulkPasteInput}
        onSubmit={handleBulkPasteSubmit}
        inProgress={bulkPasteInProgress}
      />

      <AdminCategoryModals
        categories={categories}
        showCategoryModal={showCategoryModal}
        setShowCategoryModal={setShowCategoryModal}
        categoryForm={categoryForm}
        setCategoryForm={setCategoryForm}
        onCreateCategory={handleCreateCategory}
        submitting={submitting}
        showSubcategoryModal={showSubcategoryModal}
        setShowSubcategoryModal={setShowSubcategoryModal}
        selectedCategory={selectedCategory}
        setSelectedCategory={setSelectedCategory}
        subcategoryForm={subcategoryForm}
        setSubcategoryForm={setSubcategoryForm}
        onAddSubcategory={handleAddSubcategory}
        showEditCategoryModal={showEditCategoryModal}
        setShowEditCategoryModal={setShowEditCategoryModal}
        editCategoryForm={editCategoryForm}
        setEditCategoryForm={setEditCategoryForm}
        onUpdateCategory={handleUpdateCategory}
        showEditSubcategoryModal={showEditSubcategoryModal}
        setShowEditSubcategoryModal={setShowEditSubcategoryModal}
        editSubcategoryForm={editSubcategoryForm}
        setEditSubcategoryForm={setEditSubcategoryForm}
        onUpdateSubcategory={handleUpdateSubcategory}
        knowledgeFileUploading={knowledgeFileUploading}
        onUploadKnowledgeFile={handleUploadKnowledgeFile}
        onDeleteKnowledgeFile={handleDeleteKnowledgeFile}
        workbaskets={workbaskets}
        qcWorkbasketByPrimaryId={qcWorkbasketByPrimaryId}
      />

      <AdminClientModals
        showClientModal={showClientModal}
        handleCloseClientModal={handleCloseClientModal}
        selectedClient={selectedClient}
        handleUpdateClient={handleUpdateClient}
        handleCreateClient={handleCreateClient}
        clientForm={clientForm}
        setClientForm={setClientForm}
        uploadingFactSheetFile={uploadingFactSheetFile}
        handleUploadFactSheetFile={handleUploadFactSheetFile}
        factSheetFiles={factSheetFiles}
        handleDeleteFactSheetFile={handleDeleteFactSheetFile}
        submitting={submitting}
        showChangeNameModal={showChangeNameModal}
        handleCloseChangeNameModal={handleCloseChangeNameModal}
        handleChangeLegalName={handleChangeLegalName}
        changeNameForm={changeNameForm}
        setChangeNameForm={setChangeNameForm}
      />

      <Modal
        isOpen={Boolean(clientStatusOtpTarget)}
        onClose={closeClientStatusOtpModal}
        title={`${isClientCurrentlyActive(clientStatusOtpTarget) ? 'Deactivate' : 'Activate'} Client`}
        maxWidth="sm"
        actions={(
          <>
            <Button
              variant="outline"
              onClick={closeClientStatusOtpModal}
              disabled={sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus}
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={handleSendClientStatusOtp}
              loading={sendingClientStatusOtp}
              disabled={sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus}
            >
              Send Code
            </Button>
            <Button
              variant="default"
              onClick={handleVerifyClientStatusOtp}
              loading={verifyingClientStatusOtp}
              disabled={sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus || clientStatusOtpInput.trim().length !== 6}
            >
              Verify
            </Button>
            <Button
              variant={isClientCurrentlyActive(clientStatusOtpTarget) ? 'danger' : 'primary'}
              onClick={confirmToggleClientStatus}
              loading={savingClientStatus}
              disabled={!clientStatusVerificationToken || sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus}
            >
              {isClientCurrentlyActive(clientStatusOtpTarget) ? 'Deactivate Client' : 'Activate Client'}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-[var(--dt-text-secondary)] leading-relaxed">
            Verify with OTP to {isClientCurrentlyActive(clientStatusOtpTarget) ? 'deactivate' : 'activate'} this client. This will be logged.
          </p>
          <Input
            label="OTP"
            placeholder="000000"
            value={clientStatusOtpInput}
            onChange={(e) => setClientStatusOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            disabled={sendingClientStatusOtp || verifyingClientStatusOtp || savingClientStatus}
            maxLength={6}
            autoFocus
            className="text-center font-mono text-2xl tracking-widest"
          />
          {clientStatusOtpMessage ? (
            <p className="text-sm text-[var(--dt-text-secondary)] leading-relaxed">{clientStatusOtpMessage}</p>
          ) : null}
        </div>
      </Modal>

      <Modal
        isOpen={showOtpModal}
        onClose={() => {
          setShowOtpModal(false);
          setUnlockTargetUser(null);
          setOtpInput('');
        }}
        title="Unlock User Account"
        maxWidth="sm"
        actions={(
          <>
            <Button
              variant="outline"
              onClick={() => {
                setShowOtpModal(false);
                setUnlockTargetUser(null);
                setOtpInput('');
              }}
              disabled={otpLoading}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleVerifyAndUnlock}
              loading={otpLoading}
              disabled={otpLoading || otpInput.trim().length !== 6}
              data-modal-primary="true"
            >
              Verify & Unlock
            </Button>
          </>
        )}
      >
        <form onSubmit={handleVerifyAndUnlock} className="flex flex-col gap-4">
          <p className="text-sm text-[var(--dt-text-secondary)] leading-relaxed mb-4">
            Unlocking user account <strong>{unlockTargetUser?.name || unlockTargetUser?.xID}</strong> requires authorization. A 6-digit OTP has been sent to your registered email: <strong>{loggedInUser?.email}</strong>.
          </p>
          <div className="flex flex-col gap-2">
            <Input
              label="Enter 6-digit OTP"
              placeholder="000000"
              value={otpInput}
              onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={otpLoading}
              maxLength={6}
              required
              autoFocus
              className="text-center font-mono text-2xl tracking-widest"
            />
          </div>
        </form>
      </Modal>
        </div>
      </div>
    </PlatformShell>
  );
};
