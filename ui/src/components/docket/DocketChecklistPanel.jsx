import React, { useId, useState } from 'react';
import { formatDateTime } from '../../utils/formatDateTime';

export function buildChecklistReuploadMessage({
  clientName = '',
  itemTitle = '',
  fileName = '',
  issues = [],
} = {}) {
  const greetingName = String(clientName || '').trim();
  const greeting = greetingName && greetingName !== '—' ? `Dear ${greetingName},` : 'Hello,';
  const docLabel = String(itemTitle || 'your requested document').trim();
  const fileNote = fileName ? ` (${fileName})` : '';
  const cleanedIssues = Array.isArray(issues)
    ? issues.map((issue) => String(issue || '').trim()).filter(Boolean)
    : [];
  const issueLines = cleanedIssues.length > 0
    ? cleanedIssues.map((issue) => `- ${issue}`).join('\n')
    : '- Please upload a clear, complete copy that matches the requested document.';

  return [
    greeting,
    '',
    `Thank you for uploading "${docLabel}"${fileNote}. Before we proceed with your filing, please re-upload this document after addressing the following point(s):`,
    issueLines,
    '',
    'Please use the same secure upload link to submit the updated file. Let us know if you need any help.',
  ].join('\n');
}

function getVerificationPresentation(aiVerification) {
  const status = String(aiVerification?.status || '').toUpperCase();
  if (status === 'VERIFIED') {
    return {
      status,
      label: 'AI Verified',
      toneClass: 'border-emerald-300 bg-emerald-50 text-emerald-900',
      iconPath: 'M5 13l4 4L19 7',
      needsAttention: false,
    };
  }
  if (status === 'FLAGGED' || status === 'UNREADABLE') {
    return {
      status,
      label: 'Needs Review',
      toneClass: 'border-amber-300 bg-amber-50 text-amber-950',
      iconPath: 'M12 9v3.75m0 3.75h.008v.008H12v-.008zm9.303-3.376c.866 1.5-.217 3.374-1.948 3.374H4.645c-1.73 0-2.813-1.874-1.948-3.374l7.355-12.75c.866-1.5 3.03-1.5 3.896 0l7.355 12.75z',
      needsAttention: true,
    };
  }
  if (status === 'PENDING') {
    return {
      status,
      label: 'Checking…',
      toneClass: 'border-slate-300 bg-slate-100 text-slate-700',
      iconPath: 'M12 6v6l4 2',
      needsAttention: false,
    };
  }
  return null;
}

export const DocketChecklistPanel = ({ checklist = [], clientName = '', onCopySuccess }) => {
  const baseId = useId();
  const [expandedItems, setExpandedItems] = useState(() => new Set());
  const [copiedItemId, setCopiedItemId] = useState(null);

  if (!Array.isArray(checklist) || checklist.length === 0) {
    return null;
  }

  const toggleExpanded = (itemKey) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  };

  const handleCopyMessage = async (item, itemKey) => {
    const message = buildChecklistReuploadMessage({
      clientName,
      itemTitle: item?.title,
      fileName: item?.uploadedFileName,
      issues: item?.aiVerification?.issues,
    });
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(message);
    }
    setCopiedItemId(itemKey);
    onCopySuccess?.('Re-upload message copied to clipboard.');
    setTimeout(() => {
      setCopiedItemId((current) => (current === itemKey ? null : current));
    }, 2500);
  };

  return (
    <div className="mt-4 rounded-md border border-slate-200 bg-slate-50/60 p-3.5" aria-labelledby={`${baseId}-heading`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-2">
        <div>
          <p className="docket-section-kicker">Client Checklist</p>
          <h3 id={`${baseId}-heading`} className="text-sm font-semibold text-slate-900">
            Requested Documents & Pre-Check
          </h3>
        </div>
        <span className="text-xs font-medium text-slate-600 tabular-nums">
          {checklist.length} {checklist.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      <ul className="mt-3 space-y-2.5">
        {checklist.map((item, index) => {
          const itemKey = String(item?.id || `${item?.title || 'item'}-${index}`);
          const aiVerification = item?.aiVerification || null;
          const badge = getVerificationPresentation(aiVerification);
          const issues = Array.isArray(aiVerification?.issues) ? aiVerification.issues.filter(Boolean) : [];
          const isExpanded = expandedItems.has(itemKey);
          const detailsPanelId = `${baseId}-details-${index}`;

          return (
            <li key={itemKey} className="rounded-md border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 break-words">
                      {item?.title || 'Untitled requirement'}
                    </span>
                    <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                      {item?.required ? 'Required' : 'Optional'}
                    </span>
                    <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium capitalize text-slate-600">
                      {String(item?.status || 'requested').replace(/_/g, ' ')}
                    </span>
                  </div>

                  {item?.uploadedFileName ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-700">
                      <span className="font-medium break-all">{item.uploadedFileName}</span>
                      {badge ? (
                        <span className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${badge.toneClass}`}>
                          <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d={badge.iconPath} />
                          </svg>
                          <span>{badge.label}</span>
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-slate-500">Awaiting client upload</p>
                  )}

                  {item?.submittedAt ? (
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      Submitted {formatDateTime(item.submittedAt)}
                    </p>
                  ) : null}
                </div>

                {badge?.needsAttention ? (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={detailsPanelId}
                    onClick={() => toggleExpanded(itemKey)}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                  >
                    <span>{isExpanded ? 'Hide issues' : `View issues (${issues.length || 1})`}</span>
                  </button>
                ) : null}
              </div>

              {badge?.needsAttention && isExpanded ? (
                <div
                  id={detailsPanelId}
                  className="mt-2.5 rounded border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-800"
                >
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-700">
                    {aiVerification?.status === 'UNREADABLE' ? (
                      <span className="font-semibold text-amber-950">Scan unreadable</span>
                    ) : null}
                    {aiVerification?.detectedDocType ? (
                      <span>
                        Detected: <strong className="font-semibold">{aiVerification.detectedDocType}</strong>
                      </span>
                    ) : null}
                    {typeof aiVerification?.entityMatch === 'boolean' ? (
                      <span>
                        Entity match: <strong className="font-semibold">{aiVerification.entityMatch ? 'Matched' : 'Mismatch'}</strong>
                      </span>
                    ) : null}
                    {typeof aiVerification?.isSigned === 'boolean' ? (
                      <span>
                        Signature: <strong className="font-semibold">{aiVerification.isSigned ? 'Present' : 'Not detected'}</strong>
                      </span>
                    ) : null}
                  </div>

                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-800">
                    {(issues.length > 0 ? issues : ['Please inspect this file manually against the checklist item.']).map((issue, issueIdx) => (
                      <li key={`${itemKey}-issue-${issueIdx}`}>{issue}</li>
                    ))}
                  </ul>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyMessage(item, itemKey)}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                    >
                      {copiedItemId === itemKey ? 'Copied Re-upload Message' : 'Copy Re-upload Message'}
                    </button>
                    <span className="sr-only" role="status">
                      {copiedItemId === itemKey ? 'Re-upload message copied to clipboard.' : ''}
                    </span>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
};
