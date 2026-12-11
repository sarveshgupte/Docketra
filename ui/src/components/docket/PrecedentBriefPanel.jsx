import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '../common/Button';
import { precedentBriefApi } from '../../api/precedentBrief.api';
import { extractErrorMessage } from '../../services/apiResponse';
import { formatDateTime } from '../../utils/formatDateTime';
import { useToast } from '../../hooks/useToast';

const CATEGORIES = ['MCA', 'SEBI', 'GST', 'Income Tax', 'General'];

const CATEGORY_BADGE_STYLES = {
  MCA: 'border-blue-200 bg-blue-50 text-blue-800',
  SEBI: 'border-violet-200 bg-violet-50 text-violet-800',
  GST: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  'Income Tax': 'border-amber-200 bg-amber-50 text-amber-800',
  General: 'border-slate-200 bg-slate-100 text-slate-700',
};

const toLines = (items = []) => (Array.isArray(items) ? items.join('\n') : '');
const fromLines = (text = '') => String(text || '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

export const PrecedentBriefPanel = ({ caseId, isApproved = false, canEdit = true }) => {
  const { showSuccess, showError } = useToast();
  const [brief, setBrief] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [draft, setDraft] = useState({
    title: '',
    category: 'General',
    summary: '',
    executionStepsText: '',
    checkerLessonsText: '',
  });

  const syncDraftFromBrief = useCallback((record) => {
    setDraft({
      title: record?.title || '',
      category: record?.category || 'General',
      summary: record?.summary || '',
      executionStepsText: toLines(record?.executionSteps),
      checkerLessonsText: toLines(record?.checkerLessons),
    });
  }, []);

  const loadBrief = useCallback(async () => {
    if (!caseId || !isApproved) return;
    setLoading(true);
    setError('');
    try {
      const response = await precedentBriefApi.getForDocket(caseId);
      const record = response?.data || null;
      setBrief(record);
      if (record) syncDraftFromBrief(record);
    } catch (err) {
      setError(extractErrorMessage(err) || 'Failed to load precedent brief');
    } finally {
      setLoading(false);
    }
  }, [caseId, isApproved, syncDraftFromBrief]);

  useEffect(() => {
    loadBrief();
  }, [loadBrief]);

  if (!isApproved) {
    return null;
  }

  const handleRegenerate = async () => {
    setRegenerating(true);
    setError('');
    try {
      const response = await precedentBriefApi.regenerateForDocket(caseId);
      const record = response?.data || null;
      setBrief(record);
      if (record) syncDraftFromBrief(record);
      setEditing(false);
      showSuccess('Precedent brief generated');
    } catch (err) {
      const msg = extractErrorMessage(err) || 'Unable to generate precedent brief';
      setError(msg);
      showError(msg);
    } finally {
      setRegenerating(false);
    }
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (!draft.title.trim() || !draft.summary.trim()) {
      showError('Title and summary are required');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await precedentBriefApi.updateForDocket(caseId, {
        title: draft.title.trim(),
        category: draft.category,
        summary: draft.summary.trim(),
        executionSteps: fromLines(draft.executionStepsText),
        checkerLessons: fromLines(draft.checkerLessonsText),
      });
      const updated = response?.data || null;
      setBrief(updated);
      if (updated) syncDraftFromBrief(updated);
      setEditing(false);
      showSuccess('Precedent brief updated');
    } catch (err) {
      const msg = extractErrorMessage(err) || 'Unable to update precedent brief';
      setError(msg);
      showError(msg);
    } finally {
      setSaving(false);
    }
  };

  const badgeClass = CATEGORY_BADGE_STYLES[brief?.category] || CATEGORY_BADGE_STYLES.General;

  return (
    <section
      className="case-card mt-4 rounded-lg border border-slate-200 bg-white p-5"
      aria-labelledby="precedent-brief-heading"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <p className="docket-section-kicker">Institutional Memory</p>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="precedent-brief-heading" className="text-sm font-semibold text-slate-900">
              Precedent Brief
            </h2>
            {brief?.category ? (
              <span className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}>
                {brief.category}
              </span>
            ) : null}
            {brief?.status ? (
              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                {brief.status === 'edited' ? 'Edited' : 'Auto-generated'}
              </span>
            ) : null}
          </div>
          {brief?.updatedAt ? (
            <p className="mt-1 text-[11px] text-slate-500">
              Updated {formatDateTime(brief.updatedAt)}
              {brief.updatedBy ? ` by ${brief.updatedBy}` : ''}
            </p>
          ) : null}
        </div>

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            {brief && !editing ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  syncDraftFromBrief(brief);
                  setEditing(true);
                }}
              >
                Edit brief
              </Button>
            ) : null}
            <Button
              type="button"
              variant={brief ? 'outline' : 'primary'}
              size="sm"
              disabled={regenerating || saving}
              onClick={handleRegenerate}
            >
              {regenerating ? 'Generating…' : brief ? 'Regenerate' : 'Generate Brief'}
            </Button>
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="space-y-2 py-2" aria-busy="true">
          <div className="h-4 w-2/3 animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-3 w-5/6 animate-pulse rounded bg-slate-100" />
        </div>
      ) : error ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          <p className="font-medium">{error}</p>
          <button
            type="button"
            onClick={loadBrief}
            className="mt-1.5 font-semibold underline hover:text-red-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700"
          >
            Retry loading brief
          </button>
        </div>
      ) : !brief ? (
        <p className="text-xs leading-relaxed text-slate-600">
          No precedent brief has been generated for this approved docket yet. Generate one to capture key execution steps, checker lessons, and Google Drive references for future work.
        </p>
      ) : editing ? (
        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="precedent-title" className="mb-1 block text-xs font-medium text-slate-700">
                Brief title
              </label>
              <input
                id="precedent-title"
                type="text"
                value={draft.title}
                onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                maxLength={300}
                required
                className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>
            <div>
              <label htmlFor="precedent-category" className="mb-1 block text-xs font-medium text-slate-700">
                Statutory category
              </label>
              <select
                id="precedent-category"
                value={draft.category}
                onChange={(e) => setDraft((prev) => ({ ...prev, category: e.target.value }))}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="precedent-summary" className="mb-1 block text-xs font-medium text-slate-700">
              Summary
            </label>
            <textarea
              id="precedent-summary"
              rows={3}
              value={draft.summary}
              onChange={(e) => setDraft((prev) => ({ ...prev, summary: e.target.value }))}
              maxLength={3000}
              required
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="precedent-steps" className="mb-1 block text-xs font-medium text-slate-700">
                Execution steps (one per line)
              </label>
              <textarea
                id="precedent-steps"
                rows={4}
                value={draft.executionStepsText}
                onChange={(e) => setDraft((prev) => ({ ...prev, executionStepsText: e.target.value }))}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>
            <div>
              <label htmlFor="precedent-lessons" className="mb-1 block text-xs font-medium text-slate-700">
                Checker review takeaways (one per line)
              </label>
              <textarea
                id="precedent-lessons"
                rows={4}
                value={draft.checkerLessonsText}
                onChange={(e) => setDraft((prev) => ({ ...prev, checkerLessonsText: e.target.value }))}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? 'Saving…' : 'Save Brief'}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">{brief.title}</h3>
            <p className="mt-1 max-w-[75ch] whitespace-pre-wrap text-[13px] leading-relaxed text-slate-700">
              {brief.summary}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                Execution Steps
              </h4>
              {Array.isArray(brief.executionSteps) && brief.executionSteps.length > 0 ? (
                <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-slate-800">
                  {brief.executionSteps.map((step, index) => (
                    <li key={`${index}-${step.slice(0, 24)}`}>{step}</li>
                  ))}
                </ol>
              ) : (
                <p className="text-xs italic text-slate-500">No execution steps captured.</p>
              )}
            </div>

            <div className="rounded-md border border-amber-200 bg-amber-50/60 p-3.5">
              <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-amber-900">
                Checker Review Takeaways
              </h4>
              {Array.isArray(brief.checkerLessons) && brief.checkerLessons.length > 0 ? (
                <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-amber-950">
                  {brief.checkerLessons.map((lesson, index) => (
                    <li key={`${index}-${lesson.slice(0, 24)}`}>{lesson}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs italic text-amber-900/70">No maker-checker remarks recorded.</p>
              )}
            </div>
          </div>

          <div className="border-t border-slate-100 pt-3">
            <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
              Referenced Google Drive Documents
            </h4>
            {Array.isArray(brief.keyDocuments) && brief.keyDocuments.length > 0 ? (
              <ul className="flex flex-wrap gap-2">
                {brief.keyDocuments.map((doc, index) => (
                  <li
                    key={`${doc.driveFileId || doc.name}-${index}`}
                    className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                      {doc.docType || 'File'}
                    </span>
                    <span className="max-w-[240px] truncate font-medium text-slate-800" title={doc.name}>
                      {doc.name}
                    </span>
                    {doc.driveUrl ? (
                      <a
                        href={doc.driveUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded font-semibold text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                      >
                        Open
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-slate-500">No Drive files linked to this docket.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
