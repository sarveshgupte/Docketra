import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { ROUTES } from '../../constants/routes';
import { getPlatformDestinationCommands, getPlatformNavigation, PLATFORM_SHORTCUT_ROUTES } from '../../constants/platformNavigation';
import { CommandPalette } from '../common/CommandPalette';
import { FeedbackModal } from '../common/FeedbackModal';
import StorageStatusBadge from './StorageStatusBadge';
import useStorageStatusSummary from '../../hooks/useStorageStatusSummary';
import { NotificationBell } from './NotificationBell';
import { StatusIsland } from '../kokonutui';
import api from '../../services/api';
import { clientApi } from '../../api/client.api';
import { caseApi } from '../../api/case.api';
import { dashboardApi } from '../../api/dashboard.api';
import { useToast } from '../../hooks/useToast';
import { isShortcutAllowedTarget } from '../../utils/keyboardShortcuts';
import { isNavItemActiveWithLocation, resolveNavContextLocation } from '../../utils/navActive';
import { hasFirmRoleAtLeast, normalizeFirmRole } from '../../utils/roleHierarchy';
import { trackAsync } from '../../utils/performanceMonitor';
import './platform.css';

const normalizeClientRows = (payload) => {
  const rows = Array.isArray(payload?.data?.data)
    ? payload.data.data
    : Array.isArray(payload?.data?.items)
      ? payload.data.items
      : Array.isArray(payload?.data)
        ? payload.data
        : [];

  return rows
    .map((client) => {
      const routeId = client?._id || client?.id || client?.crmClientId || client?.clientId;
      return {
        routeId,
        label: client?.businessName || client?.name || 'Client record',
        description: client?.businessEmail || client?.email || 'Open client workspace',
      };
    })
    .filter((client) => Boolean(client.routeId));
};

const EMPTY_SEARCH_RESULTS = { exactDocket: null, dockets: [], clients: [] };

const normalizeWorkbasketId = (value) => String(value || '').trim();

const getUserLinkedWorkbasketIds = (user) => new Set([
  ...(Array.isArray(user?.workbaskets) ? user.workbaskets.map((item) => normalizeWorkbasketId(item?._id || item?.id || item?.workbasketId)) : []),
  normalizeWorkbasketId(user?.teamId),
  ...(Array.isArray(user?.teamIds) ? user.teamIds.map(normalizeWorkbasketId) : []),
].filter(Boolean));

const looksLikeDocketIdQuery = (value) => {
  const normalized = String(value || '').trim();
  return normalized.length >= 4 && !/\s/.test(normalized) && /\d/.test(normalized);
};

const normalizeExactDocket = (payload) => {
  const docket = payload?.data?.case || payload?.data;
  if (!docket?.caseId) return null;
  return {
    caseId: docket.caseId,
    title: docket.title || docket.caseName || 'View docket',
    clientName: docket.clientName || null,
    status: docket.status || null,
    state: docket.state || null,
    assignedToXID: docket.assignedToXID || null,
    workbasketId: normalizeWorkbasketId(docket.workbasketId || docket.ownerTeamId || docket.routedToTeamId),
  };
};

/* Nav icon components — static SVG JSX, never user-controlled */
const NAV_ICONS = {
  'docket-workbench': (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2z" />
    </svg>
  ),
  dashboard: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" />
    </svg>
  ),
  intake: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  ),
  crm: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="5" r="3" /><circle cx="5" cy="19" r="3" /><circle cx="19" cy="19" r="3" />
      <line x1="12" y1="8" x2="5" y2="16" /><line x1="12" y1="8" x2="19" y2="16" />
    </svg>
  ),
  'company-brain': (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2a2.5 2.5 0 015 0" /><path d="M9.5 22a2.5 2.5 0 010-5h5a2.5 2.5 0 010 5" />
      <path d="M4 10a5 5 0 015-5" /><path d="M20 10a5 5 0 00-5-5" />
      <path d="M4 10a5 5 0 000 5" /><path d="M20 10a5 5 0 010 5" />
      <path d="M9 17v-7" /><path d="M15 17v-7" />
    </svg>
  ),
  'knowledge-library': (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 19.5A2.5 2.5 0 016.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
    </svg>
  ),
  'docketra-intelligence': (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 3a3 3 0 00-3 3v1.5A3.5 3.5 0 003 11v1a3.5 3.5 0 003.5 3.5V17a3 3 0 006 0V6a3 3 0 00-3-3z" />
      <path d="M14.5 3a3 3 0 013 3v1.5A3.5 3.5 0 0121 11v1a3.5 3.5 0 01-3.5 3.5V17a3 3 0 01-6 0V6a3 3 0 013-3z" />
      <path d="M8 9h2M14 9h2M8.5 14H10M14 14h1.5" />
    </svg>
  ),
  clients: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 00-3-3.87" /><path d="M16 3.13a4 4 0 010 7.75" />
    </svg>
  ),
  reports: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="6" y1="20" x2="6" y2="14" />
    </svg>
  ),
  'team-access': (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  ),
  settings: (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
    </svg>
  ),
};

export const PlatformShell = ({ moduleLabel, title, subtitle, actions, children }) => {
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState(EMPTY_SEARCH_RESULTS);
  const [clientDirectory, setClientDirectory] = useState([]);
  const [eodDigestEligible, setEodDigestEligible] = useState(false);
  const { pathname, search: locationSearch } = useLocation();
  const navigate = useNavigate();
  const { firmSlug } = useParams();
  const { user, logout } = useAuth();
  const { showError, showSuccess } = useToast();
  const menuRef = useRef(null);
  const searchRequestIdRef = useRef(0);
  const searchCacheRef = useRef(new Map());
  const role = normalizeFirmRole(user?.role);
  const hasAdminAccess = hasFirmRoleAtLeast(role, 'ADMIN');
  const hasOperationsControlAccess = hasFirmRoleAtLeast(role, 'MANAGER');
  const canViewStorageStatus = hasOperationsControlAccess;
  const storageStatusSummary = useStorageStatusSummary(canViewStorageStatus ? firmSlug : '');
  const statusIslandDriveStatus = !canViewStorageStatus
    ? 'MANAGED'
    : storageStatusSummary.loading
      ? 'SYNCING'
      : storageStatusSummary.needsAttention
        ? 'ERROR'
        : storageStatusSummary.isByosActive
          ? 'SYNCED'
          : 'MANAGED';
  const hasQcQueueAccess = hasAdminAccess || (Array.isArray(user?.qcWorkbaskets) && user.qcWorkbaskets.length > 0);
  const linkedWorkbasketIds = useMemo(() => getUserLinkedWorkbasketIds(user), [user]);

  useEffect(() => {
    if (!user?._id && !user?.xID) {
      setEodDigestEligible(false);
      return;
    }
    let cancelled = false;
    dashboardApi.getEodDigestEligibility()
      .then((res) => {
        if (!cancelled && res?.success) {
          setEodDigestEligible(Boolean(res?.data?.eligible));
        }
      })
      .catch(() => {
        if (!cancelled) setEodDigestEligible(false);
      });
    return () => { cancelled = true; };
  }, [user?._id, user?.xID]);

  const navSections = useMemo(
    () => getPlatformNavigation(firmSlug, {
      role,
      permissions: user?.permissions,
      workbaskets: user?.workbaskets,
      qcWorkbaskets: user?.qcWorkbaskets,
      eodDigestEligible,
    }),
    [firmSlug, role, user?.permissions, user?.workbaskets, user?.qcWorkbaskets, eodDigestEligible]
  );
  const userName = user?.name || user?.xID || 'User';
  const navLocation = useMemo(
    () => resolveNavContextLocation(pathname, locationSearch, firmSlug),
    [pathname, locationSearch, firmSlug]
  );
  const navPathname = navLocation.pathname || pathname;
  const navSearch = navLocation.search || locationSearch || '';

  const isItemActive = useCallback((item) => isNavItemActiveWithLocation(navPathname, navSearch, item), [navPathname, navSearch]);

  const currentNavItem = useMemo(
    () => navSections
      .flatMap((section) => section.items.flatMap((item) => (item.type === 'group' ? item.children || [] : [item])))
      .find((item) => isItemActive(item)),
    [navSections, isItemActive]
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const resolvedTitle = title || currentNavItem?.label || 'Workspace';
    document.title = `${resolvedTitle} • DocketsHQ`;
  }, [title, currentNavItem]);

  const resetCommandCenterState = useCallback(() => {
    searchRequestIdRef.current += 1;
    setCommandQuery('');
    setSearchError('');
    setSearching(false);
    setSearchResults(EMPTY_SEARCH_RESULTS);
  }, []);

  const closeCommandPalette = useCallback(() => {
    setCommandPaletteOpen(false);
    resetCommandCenterState();
  }, [resetCommandCenterState]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    closeCommandPalette();
  }, [pathname, closeCommandPalette]);

  const handleLogout = async () => {
    setMenuOpen(false);
    closeCommandPalette();
    // PlatformShell is firm-workspace only. A superadmin (user?.isSuperAdmin || user?.role === 'SuperAdmin')
    // never reaches this shell, so preserveFirmSlug simply follows whether firmSlug is set.
    await logout({ preserveFirmSlug: !!firmSlug });
    if (firmSlug) {
      navigate(ROUTES.FIRM_LOGIN(firmSlug), { replace: true, state: { message: 'You have been signed out safely.', messageType: 'success' } });
      return;
    }
    navigate('/superadmin/login', { replace: true });
  };

  const openRoute = useCallback((route) => {
    closeCommandPalette();
    navigate(route);
  }, [closeCommandPalette, navigate]);

  const canPullDocketToWorklist = useCallback((docket) => {
    if (!docket) return false;
    const assignedToXID = String(docket.assignedToXID || '').trim();
    const state = String(docket.state || '').trim().toUpperCase();
    const status = String(docket.status || '').trim().toUpperCase();
    const workbasketId = normalizeWorkbasketId(docket.workbasketId);

    if (assignedToXID) return false;
    if (!workbasketId || !linkedWorkbasketIds.has(workbasketId)) return false;
    if (state) return state === 'IN_WB';
    return status === 'UNASSIGNED';
  }, [linkedWorkbasketIds]);

  const pullDocketToWorklist = useCallback(async (docket) => {
    if (!docket?.caseId) return;
    try {
      await caseApi.pullCase(docket.caseId);
      showSuccess(`Docket ${docket.caseId} pulled to your worklist.`);
      searchCacheRef.current.delete(String(commandQuery || '').trim().toLowerCase());
      setSearchResults((previous) => ({
        exactDocket: previous.exactDocket?.caseId === docket.caseId
          ? { ...previous.exactDocket, assignedToXID: user?.xID || 'me' }
          : previous.exactDocket,
        dockets: previous.dockets.map((item) => (
          item.caseId === docket.caseId ? { ...item, assignedToXID: user?.xID || 'me' } : item
        )),
        clients: previous.clients,
      }));
    } catch (error) {
      showError(error?.response?.data?.message || 'Unable to pull this docket to your worklist.');
      throw error;
    }
  }, [commandQuery, showError, showSuccess, user?.xID]);

  useEffect(() => {
    if (!commandPaletteOpen) {
      setSearching(false);
      setSearchError('');
      setSearchResults(EMPTY_SEARCH_RESULTS);
      return;
    }

    const term = commandQuery.trim();
    if (term.length < 2) {
      setSearching(false);
      setSearchError('');
      setSearchResults(EMPTY_SEARCH_RESULTS);
      return;
    }

    const requestId = searchRequestIdRef.current + 1;
    searchRequestIdRef.current = requestId;
    const cacheKey = term.toLowerCase();
    const cachedResults = searchCacheRef.current.get(cacheKey);
    if (cachedResults) {
      setSearching(false);
      setSearchError('');
      setSearchResults(cachedResults);
      return;
    }

    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError('');
      try {
        const [docketRes, clientsRes, exactDocketRes] = await Promise.allSettled([
          trackAsync('command-center.search.dockets', `command-center:dockets:${cacheKey}`, () => api.get('/search', { params: { q: term } })),
          hasAdminAccess && clientDirectory.length === 0
            ? trackAsync('command-center.search.clients.initial-load', 'command-center:clients', () => clientApi.getClients(true, false, { limit: 50 }))
            : Promise.resolve({ data: [] }),
          looksLikeDocketIdQuery(term)
            ? trackAsync('command-center.search.docket-id', `command-center:docket-id:${cacheKey}`, () => caseApi.getCaseById(term))
                .then((response) => normalizeExactDocket(response))
                .catch((error) => {
                  if (error?.response?.status === 404) return null;
                  throw error;
                })
            : Promise.resolve(null),
        ]);

        const isStale = !commandPaletteOpen || requestId !== searchRequestIdRef.current || commandQuery.trim() !== term;
        if (isStale) return;

        const dockets = docketRes.status === 'fulfilled' ? docketRes.value?.data?.data || [] : [];
        const freshClientDirectory = clientsRes.status === 'fulfilled' ? normalizeClientRows(clientsRes.value) : clientDirectory;
        const exactDocket = exactDocketRes.status === 'fulfilled' ? exactDocketRes.value : null;
        if (clientsRes.status === 'fulfilled' && freshClientDirectory.length > 0) {
          setClientDirectory(freshClientDirectory);
        }
        const clientRows = freshClientDirectory;
        const needle = term.toLowerCase();
        const clients = clientRows.filter((client) => (`${client.label} ${client.description}`).toLowerCase().includes(needle)).slice(0, 6);

        if (docketRes.status === 'rejected' || clientsRes.status === 'rejected' || exactDocketRes.status === 'rejected') {
          setSearchError('Record search is temporarily unavailable. Commands and module jumps are still available.');
        }

        const nextResults = {
          exactDocket,
          dockets: dockets
            .filter((docket) => String(docket?.caseId || '') !== String(exactDocket?.caseId || ''))
            .slice(0, 6),
          clients,
        };
        setSearchResults(nextResults);
        searchCacheRef.current.set(cacheKey, nextResults);
      } catch {
        if (requestId !== searchRequestIdRef.current) return;
        setSearchError('Record search is temporarily unavailable. Commands and module jumps are still available.');
        setSearchResults(EMPTY_SEARCH_RESULTS);
      } finally {
        if (requestId === searchRequestIdRef.current) {
          setSearching(false);
        }
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [commandPaletteOpen, commandQuery, hasAdminAccess, clientDirectory]);

  const commandSections = useMemo(() => {
    const navigationItems = [
      ...getPlatformDestinationCommands(firmSlug, { role, permissions: user?.permissions, eodDigestEligible }).map((item) => ({
        id: item.id,
        label: item.label,
        description: item.description,
        shortcut: item.shortcut,
        action: () => openRoute(item.to),
      })),
      { id: 'go-calendar', label: 'Calendar', action: () => openRoute(ROUTES.COMPLIANCE_CONTROL(firmSlug)), description: 'Open the shared calendar.' },
      { id: 'go-workbench', label: 'Go to Workbench', shortcut: 'Alt+Shift+T', action: () => openRoute(ROUTES.TASK_MANAGER(firmSlug)), description: 'Open the daily workbench for worklists, workbaskets, and QC queues.' },
      ...(hasAdminAccess ? [{ id: 'go-workbasket', label: 'Go to Workbaskets', shortcut: 'Alt+Shift+B', action: () => openRoute(ROUTES.GLOBAL_WORKLIST(firmSlug)), description: 'Open linked team workbasket queues available to pull.' }] : []),
      { id: 'go-worklist', label: 'Go to My Worklist', shortcut: 'Alt+Shift+W', action: () => openRoute(ROUTES.WORKLIST(firmSlug)), description: 'Open your active and pended docket workload.' },
      ...(hasQcQueueAccess ? [{ id: 'go-qc', label: 'Go to QC Workbench', shortcut: 'Alt+Shift+Q', action: () => openRoute(ROUTES.QC_QUEUE(firmSlug)), description: 'Open QC workbasket queues waiting for quality review decisions.' }] : []),
      ...(hasAdminAccess ? [{ id: 'go-relationships', label: 'Go to Relationships', action: () => openRoute(ROUTES.CLIENTS(firmSlug)), description: 'Open client and relationship records.' }] : []),
      ...(hasAdminAccess ? [{ id: 'go-knowledge-intake', label: 'Go to Knowledge Intake', action: () => openRoute(ROUTES.KNOWLEDGE_LIBRARY(firmSlug)), description: 'Open knowledge intake and firm memory records.' }] : []),
    ];

    const actionsItems = [
      { id: 'new-docket', label: 'New Docket', shortcut: 'Alt+Shift+N', action: () => openRoute(ROUTES.CREATE_CASE(firmSlug)), description: 'Create a docket quickly.' },
      { id: 'report-feedback', label: 'Report Bug / Feedback', shortcut: 'Alt+Shift+F', action: () => setFeedbackModalOpen(true), description: 'Submit bug report, system error, or feedback directly to engineering.' },
      { id: 'open-profile', label: 'Open Profile', action: () => openRoute(ROUTES.PROFILE(firmSlug)), description: 'Open personal profile and preferences.' },
      { id: 'sign-out', label: 'Sign out', action: () => { void handleLogout(); }, description: 'Sign out from current firm workspace.' },
    ];

    const buildDocketCommand = (docket, { exact = false } = {}) => {
      const meta = [
        docket?.status ? String(docket.status).replace(/_/g, ' ') : null,
        docket?.clientName || null,
      ].filter(Boolean);
      const canPull = canPullDocketToWorklist(docket);

      return {
        id: `${exact ? 'docket-match' : 'docket'}-${docket.caseId}`,
        label: `${exact ? 'View docket ' : 'Docket '}${docket.caseId}`,
        description: docket.title || 'Open docket detail',
        meta,
        shortcut: exact ? 'Enter' : undefined,
        action: () => openRoute(ROUTES.CASE_DETAIL(firmSlug, docket.caseId)),
        secondaryAction: canPull
          ? {
            label: 'Pull to WL',
            ariaLabel: `Pull docket ${docket.caseId} to my worklist`,
            action: () => pullDocketToWorklist(docket),
          }
          : null,
      };
    };

    const exactDocketItems = searchResults.exactDocket ? [buildDocketCommand(searchResults.exactDocket, { exact: true })] : [];

    const docketItems = searchResults.dockets.map((docket) => buildDocketCommand(docket));

    const clientItems = searchResults.clients.map((client) => ({
      id: `client-${client.routeId}`,
      label: client.label,
      description: client.description,
      action: () => openRoute(ROUTES.CLIENT_WORKSPACE(firmSlug, client.routeId)),
    }));

    const hasRecordQuery = commandQuery.trim().length >= 2;
    const sections = [];

    if (hasRecordQuery) {
      if (exactDocketItems.length) sections.push({ id: 'docket-id-match', label: 'Docket ID match', items: exactDocketItems });
      if (docketItems.length) sections.push({ id: 'dockets', label: 'Dockets', items: docketItems });
      if (clientItems.length) sections.push({ id: 'clients', label: 'Clients', items: clientItems });
      sections.push({ id: 'destinations', label: 'Modules and commands', items: navigationItems });
      sections.push({ id: 'actions', label: 'Quick actions', items: actionsItems });
    } else {
      sections.push({ id: 'actions', label: 'Quick actions', items: actionsItems });
      sections.push({ id: 'destinations', label: 'Modules', items: navigationItems });
    }

    return sections;
  }, [firmSlug, role, openRoute, searchResults, hasAdminAccess, hasQcQueueAccess, commandQuery, canPullDocketToWorklist, pullDocketToWorklist, eodDigestEligible]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      const key = event.key.toLowerCase();
      const modifierPressed = event.metaKey || event.ctrlKey;

      if (modifierPressed && key === 'k') {
        if (!isShortcutAllowedTarget(event.target)) return;
        event.preventDefault();
        setCommandPaletteOpen((open) => {
          if (open) {
            resetCommandCenterState();
            return false;
          }
          return true;
        });
        return;
      }

      if (event.key === 'Escape' && commandPaletteOpen) {
        event.preventDefault();
        closeCommandPalette();
        return;
      }

      if (!isShortcutAllowedTarget(event.target)) return;

      if (key === '/' && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        setCommandPaletteOpen(true);
        return;
      }

      if (event.altKey && event.shiftKey && key === 'f') {
        event.preventDefault();
        setFeedbackModalOpen(true);
        return;
      }

      if (!(event.altKey && event.shiftKey)) return;

      const shortcutFactory = PLATFORM_SHORTCUT_ROUTES[key];
      const action = shortcutFactory ? () => openRoute(shortcutFactory(firmSlug)) : null;
      if (!action) return;

      event.preventDefault();
      action();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [closeCommandPalette, commandPaletteOpen, firmSlug, openRoute, resetCommandCenterState]);

  const showBreadcrumbs = useMemo(() => {
    if (!currentNavItem?.to || !title) return false;
    const normalizedPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const normalizedNavTo = currentNavItem.to.endsWith('/') ? currentNavItem.to.slice(0, -1) : currentNavItem.to;
    const isDescendant = normalizedPath.startsWith(`${normalizedNavTo}/`);
    return isDescendant && currentNavItem.label !== title;
  }, [currentNavItem, pathname, title]);

  const effectiveTitle = title || currentNavItem?.label || 'Workspace';
  const isRedundantModuleLabel = Boolean(
    moduleLabel &&
    effectiveTitle &&
    String(moduleLabel).trim().toLowerCase() === String(effectiveTitle).trim().toLowerCase()
  );

  const shortcutHint = [
    'Ctrl/⌘+K open',
    '/ quick open',
    'Enter view',
    'Alt+Enter pull to WL when available',
    'Alt+Shift+T work',
    'Alt+Shift+W my worklist',
    hasQcQueueAccess ? 'Alt+Shift+Q QC' : null,
    hasAdminAccess ? 'Alt+Shift+B workbaskets' : null,
    'Alt+Shift+N new docket',
    'Alt+Shift+D dashboard',
  ].filter(Boolean).join(', ');
  const firmLabel = user?.firm?.name || firmSlug || 'Workspace';
  const firmInitials = firmLabel.substring(0, 2).toUpperCase();
  const userInitials = userName.split(' ').map((n) => n[0]).join('').toUpperCase().substring(0, 2) || userName.substring(0, 2).toUpperCase();

  return (
    <div className="platform">
      <a href="#platform-main" className="platform__skip-link">Skip to content</a>
      <aside className={`platform__sidebar ${collapsed ? 'platform__sidebar--collapsed' : ''}`} aria-label="Primary navigation">
        {/* Firm brand */}
        <div className="platform__brand">
          <div
            className={`platform__firm-badge ${collapsed ? 'platform__firm-badge--clickable' : ''}`}
            aria-hidden={!collapsed}
            title={collapsed ? `Expand sidebar (${firmLabel})` : firmLabel}
            onClick={collapsed ? () => setCollapsed(false) : undefined}
            role={collapsed ? 'button' : undefined}
            tabIndex={collapsed ? 0 : undefined}
            onKeyDown={collapsed ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCollapsed(false); } } : undefined}
          >
            {firmInitials}
          </div>
          {!collapsed && (
            <div className="platform__firm-info">
              <strong className="platform__firm-name" title={firmLabel}>{firmLabel}</strong>
              <span className="platform__firm-sub">
                <span className="platform__presence-dot" aria-hidden="true" />
                {role || 'Workspace'}
              </span>
            </div>
          )}
          <button
            type="button"
            className="platform__collapse"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {collapsed
                ? <polyline points="9 18 15 12 9 6" />
                : <polyline points="15 18 9 12 15 6" />}
            </svg>
          </button>
        </div>

        <nav className="platform__nav">
          {navSections.map((section, sectionIndex) => (
            <div key={section.section || `workspace-section-${sectionIndex}`} className="platform__nav-section">
              {!collapsed && !section.hideTitle && <span className="platform__section-title">{section.section}</span>}
              {section.items.map((item) => {
                const groupChildren = Array.isArray(item.children) ? item.children : [];
                const isGroup = item.type === 'group';
                const isActive = isGroup
                  ? groupChildren.some((child) => isItemActive(child))
                  : isItemActive(item);
                if (isGroup) {
                  return (
                    <div key={item.id} className={`platform__nav-group ${isActive ? 'is-active' : ''}`}>
                      {!collapsed && <span className="platform__nav-group-label">{item.label}</span>}
                      {groupChildren.map((child) => {
                        const childActive = isItemActive(child);
                        return (
                          <Link
                            key={child.to}
                            to={child.to}
                            className={`platform__nav-link platform__nav-link--child ${childActive ? 'is-active' : ''}`}
                            title={collapsed ? child.label : undefined}
                            aria-label={collapsed ? child.label : undefined}
                            aria-current={childActive ? 'page' : undefined}
                          >
                            <span className="platform__nav-link-icon" aria-hidden="true">
                              {NAV_ICONS[child.id] || child.icon || null}
                            </span>
                            {!collapsed && <span className="platform__nav-link-label">{child.label}</span>}
                            {collapsed && <span className="platform__nav-tooltip" role="tooltip">{child.label}</span>}
                          </Link>
                        );
                      })}
                    </div>
                  );
                }
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`platform__nav-link ${isActive ? 'is-active' : ''}`}
                    title={collapsed ? item.label : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    aria-current={isActive ? 'page' : undefined}
                  >
                    <span className="platform__nav-link-icon" aria-hidden="true">
                      {NAV_ICONS[item.id] || item.icon || null}
                    </span>
                    {!collapsed && <span className="platform__nav-link-label">{item.label}</span>}
                    {collapsed && <span className="platform__nav-tooltip" role="tooltip">{item.label}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="platform__sidebar-footer">
          <button
            type="button"
            className="platform__collapse-footer-btn"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <span className="platform__collapse-footer-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                {collapsed
                  ? <polyline points="9 18 15 12 9 6" />
                  : <polyline points="15 18 9 12 15 6" />}
              </svg>
            </span>
            {!collapsed && <span className="platform__collapse-footer-label">Collapse sidebar</span>}
            {collapsed && <span className="platform__nav-tooltip" role="tooltip">Expand sidebar</span>}
          </button>
        </div>
      </aside>

      <div className="platform__main">
        <header className="platform__topbar">
          {title !== null && title !== false && title !== '' ? (
            <div className="platform__title-block">
              {moduleLabel && !isRedundantModuleLabel ? <span className="platform__module-label">{moduleLabel}</span> : null}
              <h1>{effectiveTitle}</h1>
              {showBreadcrumbs ? (
                <div className="platform__breadcrumbs" aria-label="Breadcrumb">
                  <span className="platform__breadcrumb-root">{currentNavItem.label}</span>
                  <span aria-hidden="true">/</span>
                  <span>{title}</span>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="platform__title-block platform__title-block--empty" />
          )}
          <div className="platform__actions" role="toolbar" aria-label="Page actions">
            <div className="platform__action-search">
              <button
                type="button"
                className="platform__command-trigger"
                onClick={() => setCommandPaletteOpen(true)}
                aria-label="Open command center"
              >
                <span className="platform__command-trigger-icon" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                </span>
                <span className="platform__command-trigger-label">Search</span>
                <kbd>Ctrl/⌘ K</kbd>
              </button>
            </div>
            {actions ? <div className="platform__action-primary">{actions}</div> : null}
            <button
              type="button"
              className="platform__feedback-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
              onClick={() => setFeedbackModalOpen(true)}
              title="Report bug or give feedback"
              aria-label="Report bug or give feedback"
            >
              <svg className="w-3.5 h-3.5 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              <span>Feedback</span>
            </button>
            <NotificationBell />
            <StatusIsland className="hidden lg:inline-flex" driveStatus={statusIslandDriveStatus} />
            {canViewStorageStatus ? <div className="platform__action-status"><StorageStatusBadge /></div> : null}
            <div className="platform__account-menu" ref={menuRef}>
              <button
                type="button"
                className="platform__user-pill platform__user-pill--button"
                title={userName}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls="platform-account-menu"
                onClick={() => setMenuOpen((value) => !value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setMenuOpen(false);
                }}
              >
                <span className="platform__user-avatar" aria-hidden="true">
                  {userInitials}
                  <span className="platform__presence-dot platform__presence-dot--avatar" aria-hidden="true" />
                </span>
                <span className="platform__user-name">{userName}</span>
                <svg className="platform__user-pill-chevron" width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>
              {menuOpen ? (
                <div id="platform-account-menu" className="platform__account-dropdown" role="menu" aria-label="Account menu">
                  <Link
                    to={ROUTES.PROFILE(firmSlug)}
                    className="platform__account-dropdown-item"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                  >
                    Profile
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    className="platform__account-dropdown-item text-left w-full"
                    onClick={() => {
                      setMenuOpen(false);
                      setFeedbackModalOpen(true);
                    }}
                  >
                    Feedback & Bug Report
                  </button>
                  <button type="button" role="menuitem" className="platform__account-dropdown-item" onClick={handleLogout}>Sign out</button>
                </div>
              ) : null}
            </div>
          </div>
        </header>
        <main id="platform-main" className="platform__content">{children}</main>
      </div>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={closeCommandPalette}
        sections={commandSections}
        query={commandQuery}
        onQueryChange={setCommandQuery}
        queryPlaceholder="Search docket IDs, clients, queues, modules, and commands"
        helperText={searching ? 'Searching records and docket IDs…' : (searchError || `Shortcuts: ${shortcutHint}`)}
      />

      <FeedbackModal
        isOpen={feedbackModalOpen}
        onClose={() => setFeedbackModalOpen(false)}
      />
    </div>
  );
};
