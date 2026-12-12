import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Check, Copy, RefreshCw, AlertTriangle, Sparkles, Clock } from 'lucide-react';
import { PlatformShell } from '../components/platform/PlatformShell';
import { Button } from '../components/common/Button';
import { ROUTES } from '../constants/routes';
import { dashboardApi } from '../api/dashboard.api';
import { EmptyState, PageSection, StatGrid, StatusMessageStack, getDocketRouteId } from './platform/PlatformShared';

export const EodDigestsPage = () => {
  const { firmSlug } = useParams();
  const [scope, setScope] = useState('DIRECT');
  const [selectedDateKey, setSelectedDateKey] = useState('');
  const [digestState, setDigestState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isForbidden, setIsForbidden] = useState(false);
  const [copyStatusMessage, setCopyStatusMessage] = useState('');
  const [copiedRecently, setCopiedRecently] = useState(false);

  const loadDigests = useCallback(async ({ nextScope = scope, nextDateKey = selectedDateKey } = {}) => {
    setLoading(true);
    setErrorMessage('');
    setIsForbidden(false);
    try {
      const response = await dashboardApi.getEodDigests({
        scope: nextScope,
        ...(nextDateKey ? { dateKey: nextDateKey } : {}),
      });
      if (response?.success) {
        setDigestState(response.data || null);
      } else {
        setErrorMessage(response?.message || 'Unable to load EOD digests.');
      }
    } catch (error) {
      if (error?.status === 403 || error?.response?.status === 403) {
        setIsForbidden(true);
      }
      setErrorMessage(error?.response?.data?.message || error?.message || 'Unable to load EOD digests.');
    } finally {
      setLoading(false);
    }
  }, [scope, selectedDateKey]);

  useEffect(() => {
    void loadDigests();
  }, [loadDigests]);

  const handleGenerateNow = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setErrorMessage('');
    try {
      const response = await dashboardApi.generateEodDigest({ scope });
      if (response?.success && response?.data) {
        setSelectedDateKey(response.data.dateKey || '');
        await loadDigests({ nextScope: scope, nextDateKey: response.data.dateKey || '' });
      }
    } catch (error) {
      setErrorMessage(error?.response?.data?.message || error?.message || 'Failed to regenerate today’s EOD digest.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyWhatsapp = async () => {
    const text = digest?.whatsappMarkdown || '';
    if (!text) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.position = 'absolute';
        helper.style.left = '-9999px';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand('copy');
        document.body.removeChild(helper);
      }
      setCopiedRecently(true);
      setCopyStatusMessage(`Copied ${digest.dateKey} EOD digest formatted for WhatsApp.`);
      setTimeout(() => setCopiedRecently(false), 2000);
    } catch {
      setCopyStatusMessage('Could not copy digest to clipboard. Select and copy manually.');
    }
  };

  const isPrimaryAdmin = Boolean(digestState?.eligibility?.isPrimaryAdmin);
  const digest = digestState?.currentDigest || null;
  const history = Array.isArray(digestState?.history) ? digestState.history : [];
  const metrics = digest?.metrics || {};
  const activeUsers = Array.isArray(digest?.activeUsers) ? digest.activeUsers : [];
  const zeroActivityUsers = Array.isArray(digest?.zeroActivityUsers) ? digest.zeroActivityUsers : [];
  const attentionItems = Array.isArray(digest?.attentionItems) ? digest.attentionItems : [];
  const attentionHighlights = Array.isArray(digest?.narrative?.attentionHighlights)
    ? digest.narrative.attentionHighlights
    : [];

  const kpiCards = useMemo(() => ([
    {
      label: 'Active Team Today',
      value: `${metrics.activeTeamMembers ?? 0} / ${metrics.totalTeamMembers ?? 0}`,
      helpText: 'Direct reports who logged at least one docket event today.',
    },
    {
      label: 'Dockets Moved',
      value: metrics.docketsMoved ?? 0,
      helpText: `${metrics.totalActivityEvents ?? 0} recorded activity updates today.`,
    },
    {
      label: 'Awaiting Checker Review',
      value: metrics.awaitingCheckerReview ?? 0,
      helpText: 'Open dockets currently queued in QC or approval review.',
    },
    {
      label: 'Flagged / Due <= 3 Days',
      value: (metrics.returnedMultipleTimesCount ?? 0) + (metrics.dueWithin3DaysCount ?? 0),
      helpText: `${metrics.returnedMultipleTimesCount ?? 0} returned 2+x · ${metrics.dueWithin3DaysCount ?? 0} due within 3 days.`,
    },
  ]), [metrics]);

  if (isForbidden) {
    return (
      <PlatformShell
        moduleLabel="Manager Oversight"
        title="EOD Digests"
        subtitle="End-of-day operational summaries for reporting managers"
      >
        <EmptyState
          title="No direct reports assigned"
          description="EOD Digests are visible only to users who have at least one active direct report resolved under them."
          actionLabel="Return to Worklist"
          onAction={() => { window.location.assign(ROUTES.WORKLIST(firmSlug)); }}
        />
      </PlatformShell>
    );
  }

  return (
    <PlatformShell
      moduleLabel="Manager Oversight"
      title="EOD Digests"
      subtitle="Exact MongoDB activity metrics paired with concise end-of-day team summaries."
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          {isPrimaryAdmin ? (
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Digest scope">
              <button
                type="button"
                aria-pressed={scope === 'DIRECT'}
                onClick={() => {
                  setScope('DIRECT');
                  setSelectedDateKey('');
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                  scope === 'DIRECT'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                Direct Reports
              </button>
              <button
                type="button"
                aria-pressed={scope === 'FIRM'}
                onClick={() => {
                  setScope('FIRM');
                  setSelectedDateKey('');
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                  scope === 'FIRM'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                Entire Firm
              </button>
            </div>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyWhatsapp}
            disabled={!digest?.whatsappMarkdown || loading}
          >
            {copiedRecently ? <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />}
            {copiedRecently ? 'Copied' : 'Copy for WhatsApp'}
          </Button>

          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={handleGenerateNow}
            loading={refreshing}
            disabled={loading || refreshing}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            Refresh Digest
          </Button>
        </div>
      )}
    >
      <div className="sr-only" role="status" aria-live="polite">
        {copyStatusMessage}
      </div>

      <StatusMessageStack
        messages={[
          { tone: 'error', message: errorMessage },
          { tone: 'success', message: copyStatusMessage },
        ]}
      />

      {loading ? (
        <div className="space-y-4" aria-busy="true" aria-live="polite">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((slot) => (
              <div key={slot} className="h-24 animate-pulse rounded-lg border border-slate-200 bg-slate-100" />
            ))}
          </div>
          <div className="h-32 animate-pulse rounded-lg border border-slate-200 bg-slate-100" />
        </div>
      ) : !digest ? (
        <EmptyState
          title="No EOD digest generated yet"
          description="Generate today’s end-of-day snapshot to review team activity and priority items."
          actionLabel="Generate Today’s Digest"
          onAction={handleGenerateNow}
        />
      ) : (
        <div className="space-y-6">
          <StatGrid items={kpiCards} columns={4} />

          <PageSection
            title={`Executive Summary (${digest.dateKey} IST)`}
            description={
              digest.narrativeSource === 'gemini'
                ? 'Generated from exact MongoDB activity logs with Gemini readable narrative.'
                : 'Generated deterministically from exact MongoDB activity logs.'
            }
            actions={(
              <span className="inline-flex items-center gap-1.5 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700">
                {digest.narrativeSource === 'gemini' ? (
                  <><Sparkles className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" /> AI Narrative</>
                ) : (
                  <><Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" /> Deterministic Snapshot</>
                )}
              </span>
            )}
          >
            <p className="max-w-3xl text-sm leading-6 text-slate-800">
              {digest.narrative?.executiveSummary}
            </p>
          </PageSection>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <PageSection
              title="Needs Your Attention"
              description="Dockets returned multiple times or due within the next 3 days."
            >
              {attentionHighlights.length === 0 && attentionItems.length === 0 ? (
                <p className="text-sm text-slate-600">No urgent returns or 3-day deadlines flagged today.</p>
              ) : (
                <div className="space-y-3">
                  {attentionHighlights.length > 0 ? (
                    <ul className="space-y-2">
                      {attentionHighlights.map((highlight, idx) => (
                        <li
                          key={`${highlight}-${idx}`}
                          className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-sm text-amber-950"
                        >
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                          <span>{highlight}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {attentionItems.length > 0 ? (
                    <ul className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-white">
                      {attentionItems.map((item) => (
                        <li key={`${item.caseId}-${item.reason}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                          <div className="min-w-0">
                            <Link
                              to={ROUTES.DOCKET_DETAIL(firmSlug, getDocketRouteId(item))}
                              className="font-medium text-slate-900 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                            >
                              {item.caseNumber || item.caseId}
                            </Link>
                            {item.title ? <span className="ml-2 text-slate-600">{item.title}</span> : null}
                          </div>
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                            {item.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </PageSection>

            <PageSection
              title="Team Activity Breakdown"
              description={`${activeUsers.length} active · ${zeroActivityUsers.length} without logged updates`}
            >
              <div className="space-y-4">
                {activeUsers.length === 0 ? (
                  <p className="text-sm text-slate-600">No team members logged docket updates in this window.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {activeUsers.map((member) => (
                      <li key={member.userId} className="rounded-md border border-slate-200 bg-white p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {member.name} {member.xID ? <span className="font-normal text-slate-500">({member.xID})</span> : null}
                          </span>
                          <span className="tabular-nums text-xs font-medium text-slate-600">
                            {member.docketsMoved} docket{member.docketsMoved === 1 ? '' : 's'} · {member.eventsCount} update{member.eventsCount === 1 ? '' : 's'}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-slate-700">{member.readableSummary}</p>
                      </li>
                    ))}
                  </ul>
                )}

                {zeroActivityUsers.length > 0 ? (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      No docket updates logged today ({zeroActivityUsers.length})
                    </p>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {zeroActivityUsers.map((member) => (
                        <li
                          key={member.userId}
                          className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700"
                        >
                          {member.name}{member.xID ? ` (${member.xID})` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </PageSection>
          </div>

          {history.length > 0 ? (
            <PageSection title="Recent Digest History" description="Select a stored IST day to inspect its snapshot.">
              <div className="flex flex-wrap gap-2">
                {history.map((item) => {
                  const isSelected = item.dateKey === digest.dateKey;
                  return (
                    <button
                      key={`${item.scope}-${item.dateKey}`}
                      type="button"
                      onClick={() => setSelectedDateKey(item.dateKey)}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium tabular-nums transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                        isSelected
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {item.dateKey} · {item.metrics?.docketsMoved ?? 0} moved
                    </button>
                  );
                })}
              </div>
            </PageSection>
          ) : null}
        </div>
      )}
    </PlatformShell>
  );
};

export default EodDigestsPage;
