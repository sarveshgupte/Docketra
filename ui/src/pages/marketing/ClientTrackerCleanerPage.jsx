import React, { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  CopyCheck,
  Download,
  FileSpreadsheet,
  GitCompareArrows,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import SeoHead from '../../components/common/SeoHead';
import ToolsShell from '../../components/marketing/ToolsShell';
import {
  DEFAULT_CLEAN_OPTIONS,
  DOCKETSHQ_CLIENT_COLUMNS,
  MAPPABLE_FIELDS,
  SAMPLE_MESSY_TRACKER,
  analyzeAndCleanTracker,
  autoMapHeaders,
  buildDocketshqImportCsv,
  buildIssuesReportCsv,
  buildWhatsAppFollowUpMessage,
  parseTabularText,
} from '../../utils/clientTrackerCleaner';

const TOOL_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'Client Tracker Cleaner & Health Check',
  url: 'https://docketshq.com/tools/client-tracker-cleaner',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description: 'Free browser-only tool for Indian CS & CA firms to audit messy Excel/CSV client trackers: catch GSTIN-PAN mismatches, duplicates, bad dates, and export a DocketsHQ-ready CSV.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
};

const CLEAN_TOGGLE_DEFS = [
  { key: 'trimWhitespace', label: 'Trim extra spaces in names & cells' },
  { key: 'normalizeIds', label: 'Uppercase & clean PAN, CIN, TAN, GSTIN' },
  { key: 'derivePanFromGstin', label: 'Auto-fill blank PAN from valid GSTIN' },
  { key: 'normalizePhones', label: 'Normalize +91 / 0 phone prefixes to 10 digits' },
  { key: 'normalizeDates', label: 'Standardize dates to YYYY-MM-DD' },
  { key: 'deduplicateRows', label: 'Exclude duplicate rows from export' },
];

const STATUS_META = {
  ready: {
    label: 'Ready',
    Icon: CheckCircle2,
    classes: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  warning: {
    label: 'Needs review',
    Icon: AlertTriangle,
    classes: 'border-amber-300 bg-amber-50 text-amber-900',
  },
  error: {
    label: 'Action required',
    Icon: XCircle,
    classes: 'border-rose-200 bg-rose-50 text-rose-900',
  },
  duplicate: {
    label: 'Duplicate',
    Icon: GitCompareArrows,
    classes: 'border-slate-300 bg-slate-100 text-slate-900',
  },
};

const triggerCsvDownload = (content, filename) => {
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

const getHealthTone = (score) => {
  if (score >= 85) {
    return { label: 'Import ready', badge: 'border-emerald-200 bg-emerald-50 text-emerald-900', bar: 'bg-emerald-600' };
  }
  if (score >= 60) {
    return { label: 'Needs cleanup', badge: 'border-amber-300 bg-amber-50 text-amber-900', bar: 'bg-amber-500' };
  }
  return { label: 'High filing risk', badge: 'border-rose-200 bg-rose-50 text-rose-900', bar: 'bg-rose-600' };
};

export const ClientTrackerCleanerPage = () => {
  const fileInputRef = useRef(null);
  const [pasteText, setPasteText] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [headers, setHeaders] = useState([]);
  const [rawRows, setRawRows] = useState([]);
  const [mapping, setMapping] = useState({});
  const [options, setOptions] = useState(DEFAULT_CLEAN_OPTIONS);
  const [activeFilter, setActiveFilter] = useState('all');
  const [showMapping, setShowMapping] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [copiedWa, setCopiedWa] = useState(false);

  const loadRawText = (text, label) => {
    setErrorMsg('');
    const parsed = parseTabularText(text);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      setErrorMsg('No data rows detected. Include a header row plus at least one client row (CSV or copied directly from Excel).');
      return;
    }
    const nextMapping = autoMapHeaders(parsed.headers);
    setHeaders(parsed.headers);
    setRawRows(parsed.rows);
    setMapping(nextMapping);
    setSourceLabel(label);
    setActiveFilter('all');
    setShowMapping(!nextMapping.businessName);
    setStatusMessage(`Loaded ${parsed.rows.length} rows from ${label}. Processing stayed 100% local in your browser.`);
  };

  const handleFile = (file) => {
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      setErrorMsg('For zero-upload privacy, save the workbook as CSV (File → Save As → CSV UTF-8) or select your rows in Excel, copy (Ctrl+C), and paste directly into the box on the right.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadRawText(String(reader.result || ''), file.name);
    reader.onerror = () => setErrorMsg('Could not read that file. Try saving as CSV UTF-8 or pasting cells from Excel.');
    reader.readAsText(file, 'utf-8');
  };

  const handleDrop = (event) => {
    event.preventDefault();
    setIsDragging(false);
    handleFile(event.dataTransfer?.files?.[0]);
  };

  const handleReset = () => {
    setHeaders([]);
    setRawRows([]);
    setMapping({});
    setPasteText('');
    setSourceLabel('');
    setErrorMsg('');
    setShowMapping(false);
    setActiveFilter('all');
    setCopiedWa(false);
    setStatusMessage('Cleared tracker from memory.');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const audit = useMemo(
    () => analyzeAndCleanTracker(rawRows, mapping, options),
    [rawRows, mapping, options],
  );

  const mappedCount = useMemo(
    () => MAPPABLE_FIELDS.filter((f) => Boolean(mapping[f.key])).length,
    [mapping],
  );

  const filteredRows = useMemo(() => {
    switch (activeFilter) {
      case 'attention':
        return audit.rows.filter((r) => r.issues.length > 0);
      case 'mismatch':
        return audit.rows.filter((r) => r.issues.some((i) => i.code === 'gst_pan_mismatch'));
      case 'duplicates':
        return audit.rows.filter((r) => r.isDuplicate);
      case 'ready':
        return audit.rows.filter((r) => r.status === 'ready');
      default:
        return audit.rows;
    }
  }, [audit.rows, activeFilter]);

  const handleDownloadCleanCsv = () => {
    triggerCsvDownload(buildDocketshqImportCsv(audit.exportableRows), 'docketshq-clients-cleaned.csv');
    setStatusMessage(`Downloaded ${audit.exportableRows.length} cleaned client rows matching DocketsHQ import schema.`);
  };

  const handleDownloadIssuesCsv = () => {
    triggerCsvDownload(buildIssuesReportCsv(audit.rows), 'client-tracker-issues-report.csv');
    setStatusMessage(`Downloaded issues report for ${audit.summary.attentionCount} flagged rows.`);
  };

  const handleCopyWhatsApp = async () => {
    const message = buildWhatsAppFollowUpMessage(audit.rows, audit.summary);
    try {
      await navigator.clipboard.writeText(message);
      setCopiedWa(true);
      setStatusMessage('Copied WhatsApp follow-up list to clipboard.');
      window.setTimeout(() => setCopiedWa(false), 2200);
    } catch {
      setErrorMsg('Clipboard access was blocked by your browser. Download the Issues CSV instead.');
    }
  };

  const healthTone = getHealthTone(audit.summary.healthScore);
  const hasLoadedData = rawRows.length > 0;

  return (
    <ToolsShell
      eyebrow="Free Tool · Zero Upload"
      title="Client Tracker Cleaner"
      accentTitle="& Health Check."
      subtitle="Turn a chaotic CS/CA Excel tracker into an audit-flagged, DocketsHQ-ready client sheet. Catch GSTIN-PAN mismatches, duplicate entities, broken dates, and ownerless rows in seconds."
      trustNote="Client PANs, CINs & emails never leave your browser tab"
    >
      <SeoHead
        canonicalPath="/tools/client-tracker-cleaner"
        title="Free Client Tracker Cleaner for CS & CA Firms | DocketsHQ"
        description="Clean messy Excel/CSV client trackers 100% locally in your browser: catch GSTIN-PAN mismatches, duplicates, bad dates, and export a DocketsHQ-ready CSV."
        jsonLd={TOOL_SCHEMA}
      />

      {/* Stable live region for screen-reader announcements */}
      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {!hasLoadedData ? (
        <div className="space-y-8">
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Lane 1: CSV / TSV Dropzone */}
            <section
              aria-labelledby="dropzone-heading"
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`flex flex-col justify-between rounded-xl border-2 border-dashed bg-white p-6 transition-colors sm:p-8 ${
                isDragging ? 'border-amber-500 bg-amber-50/40' : 'border-slate-300 hover:border-slate-400'
              }`}
            >
              <div>
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-900">
                  <Upload className="h-5 w-5" aria-hidden="true" />
                </div>
                <h2 id="dropzone-heading" className="mt-4 text-[18px] font-bold tracking-[-0.01em] text-slate-950">
                  Drop a CSV or TSV file
                </h2>
                <p className="mt-1.5 max-w-md text-[14px] leading-[1.55] text-slate-600">
                  Parsed locally with the browser File API. Nothing is sent to DocketsHQ servers.
                </p>

                <input
                  ref={fileInputRef}
                  id="tracker-file-input"
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                  onChange={(e) => handleFile(e.target.files?.[0])}
                  className="sr-only"
                />
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-slate-800 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  <FileSpreadsheet className="h-4 w-4 text-amber-400" aria-hidden="true" />
                  Choose CSV file
                </button>
                <button
                  type="button"
                  onClick={() => loadRawText(SAMPLE_MESSY_TRACKER, 'Sample messy tracker (8 clients)')}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-[14px] font-semibold text-slate-800 transition-colors hover:bg-slate-50 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  <Sparkles className="h-4 w-4 text-amber-600" aria-hidden="true" />
                  Load messy sample (8 clients)
                </button>
              </div>
            </section>

            {/* Lane 2: Direct Excel / Sheets Paste */}
            <section
              aria-labelledby="paste-heading"
              className="flex flex-col rounded-xl border border-slate-200 bg-white p-6 sm:p-8"
            >
              <label htmlFor="tracker-paste-input" id="paste-heading" className="text-[18px] font-bold tracking-[-0.01em] text-slate-950">
                Or paste directly from Excel / Google Sheets
              </label>
              <p className="mt-1.5 text-[14px] leading-[1.55] text-slate-600">
                Select your table including the header row, press Ctrl+C / Cmd+C, and paste here. Tab-separated columns are auto-detected.
              </p>

              <textarea
                id="tracker-paste-input"
                rows={5}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'Party Name\tPAN No\tGSTIN\tEmail ID\tMobile\nAcme Tech Pvt Ltd\tAABCA1234F\t27AABCA1234F1Z5\taccounts@acme.in\t+91 98200-11223'}
                className="mt-4 w-full flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 font-mono text-[16px] leading-[1.5] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[13px]"
              />

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-[12px] text-slate-500">
                  Works best with headers like Client, PAN, CIN, GSTIN, Email, Mobile, Due Date.
                </p>
                <button
                  type="button"
                  onClick={() => loadRawText(pasteText, 'Pasted sheet')}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-950 bg-white px-4 py-2 text-[14px] font-semibold text-slate-950 transition-colors hover:bg-slate-950 hover:text-white enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  Audit pasted rows
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </section>
          </div>

          {errorMsg && (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] leading-[1.5] text-rose-900">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
              <p>{errorMsg}</p>
            </div>
          )}

          {/* What gets caught — concise, grounded capabilities */}
          <section aria-labelledby="checks-heading" className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
            <h2 id="checks-heading" className="text-[18px] font-bold tracking-[-0.01em] text-slate-950">
              Built for Indian CS &amp; CA trackers — not generic CSV cleanup
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  title: 'GSTIN ↔ PAN cross-check',
                  body: 'Flags when chars 3–12 of a client’s GSTIN don’t match the PAN column, and auto-fills blank PANs from valid GSTINs.',
                },
                {
                  title: 'Duplicate entity detection',
                  body: 'Matches duplicates across casing and suffixes (“Pvt Ltd” vs “Pvt. Ltd.”), PAN, and CIN / LLPIN.',
                },
                {
                  title: 'Indian date & phone cleanup',
                  body: 'Normalizes DD/MM/YYYY, DD-MMM-YYYY, and +91/0 phone prefixes while flagging impossible dates like 31-13-2026.',
                },
                {
                  title: 'DocketsHQ-ready export',
                  body: `Outputs the exact ${DOCKETSHQ_CLIENT_COLUMNS.length}-column schema accepted by DocketsHQ bulk client import, plus a team follow-up list.`,
                },
              ].map((item) => (
                <div key={item.title} className="space-y-1.5">
                  <h3 className="text-[14px] font-bold text-slate-950">{item.title}</h3>
                  <p className="text-[13px] leading-[1.55] text-slate-600">{item.body}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <div className="space-y-6">
          {errorMsg && (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] leading-[1.5] text-rose-900">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
              <p>{errorMsg}</p>
            </div>
          )}

          {/* Health Score + Action Bar */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
            <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex items-center gap-4">
                <div className="min-w-[84px]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                    Health score
                  </p>
                  <p className="mt-0.5 text-[32px] font-extrabold leading-none tracking-[-0.02em] text-slate-950 tabular-nums">
                    {audit.summary.healthScore}
                    <span className="text-[16px] font-semibold text-slate-400">/100</span>
                  </p>
                  <div className="mt-2 h-1.5 w-20 overflow-hidden rounded-full bg-slate-200" aria-hidden="true">
                    <div
                      className={`h-full transition-colors ${healthTone.bar}`}
                      style={{ width: `${audit.summary.healthScore}%` }}
                    />
                  </div>
                </div>

                <div className="border-l border-slate-200 pl-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center rounded-sm border px-2 py-0.5 text-[12px] font-semibold ${healthTone.badge}`}>
                      {healthTone.label}
                    </span>
                    <span className="text-[13px] font-medium text-slate-600">
                      {sourceLabel}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] text-slate-700 tabular-nums">
                    {`${audit.summary.totalRows} rows scanned · ${audit.summary.fixedCount} auto-fixes applied${audit.summary.derivedPanCount > 0 ? ` · ${audit.summary.derivedPanCount} PAN${audit.summary.derivedPanCount === 1 ? '' : 's'} derived from GSTIN` : ''}`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDownloadCleanCsv}
                  className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2.5 text-[13px] font-semibold text-amber-300 transition-colors hover:bg-slate-800 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Download DocketsHQ CSV ({audit.exportableRows.length})
                </button>
                <button
                  type="button"
                  onClick={handleDownloadIssuesCsv}
                  disabled={audit.summary.attentionCount === 0}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[13px] font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  Issues CSV ({audit.summary.attentionCount})
                </button>
                <button
                  type="button"
                  onClick={handleCopyWhatsApp}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[13px] font-semibold text-slate-800 transition-colors hover:bg-slate-50 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                >
                  {copiedWa ? <CopyCheck className="h-4 w-4 text-emerald-700" aria-hidden="true" /> : <Copy className="h-4 w-4 text-slate-500" aria-hidden="true" />}
                  {copiedWa ? 'Copied list' : 'Copy WhatsApp follow-up'}
                </button>
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1.5 rounded-md border border-transparent px-3 py-2.5 text-[13px] font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  New file
                </button>
              </div>
            </div>

            {/* Key Findings Strip */}
            <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-200 pt-5 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: 'Ready rows', value: audit.summary.readyCount, tone: 'text-emerald-800' },
                { label: 'GST ↔ PAN mismatch', value: audit.summary.mismatchCount, tone: audit.summary.mismatchCount ? 'text-rose-700' : 'text-slate-950' },
                { label: 'Duplicates', value: audit.summary.duplicateCount, tone: audit.summary.duplicateCount ? 'text-amber-800' : 'text-slate-950' },
                { label: 'Invalid IDs', value: audit.summary.invalidIdCount, tone: audit.summary.invalidIdCount ? 'text-rose-700' : 'text-slate-950' },
                { label: 'Invalid dates', value: audit.summary.invalidDateCount, tone: audit.summary.invalidDateCount ? 'text-rose-700' : 'text-slate-950' },
                { label: 'Unassigned', value: audit.summary.hasAssigneeMapping ? audit.summary.ownerlessCount : '—', tone: 'text-slate-950' },
              ].map((stat) => (
                <div key={stat.label} className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <dt className="text-[11px] font-medium text-slate-600">{stat.label}</dt>
                  <dd className={`mt-0.5 text-[20px] font-bold leading-tight tabular-nums ${stat.tone}`}>{stat.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          {/* Auto-Clean Controls + Collapsible Column Mapper */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
                {CLEAN_TOGGLE_DEFS.map(({ key, label }) => (
                  <label key={key} className="inline-flex cursor-pointer items-center gap-2 text-[13px] font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={options[key]}
                      onChange={(e) => setOptions((prev) => ({ ...prev, [key]: e.target.checked }))}
                      className="h-4 w-4 rounded-sm border-slate-300 text-slate-950 focus:ring-2 focus:ring-amber-500"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <button
                type="button"
                aria-expanded={showMapping}
                onClick={() => setShowMapping((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                {showMapping ? 'Hide mapping' : `Column mapping (${mappedCount}/${MAPPABLE_FIELDS.length})`}
              </button>
            </div>

            {showMapping && (
              <div className="mt-5 grid gap-3 border-t border-slate-200 pt-5 sm:grid-cols-2 lg:grid-cols-4">
                {MAPPABLE_FIELDS.map((field) => (
                  <div key={field.key}>
                    <label htmlFor={`map-${field.key}`} className="block text-[12px] font-semibold text-slate-800">
                      {field.label}
                      {field.required && <span className="ml-1 text-rose-700">*</span>}
                    </label>
                    <select
                      id={`map-${field.key}`}
                      value={mapping[field.key] || ''}
                      onChange={(e) => setMapping((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-[16px] text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[13px]"
                    >
                      <option value="">Not mapped</option>
                      {headers.map((header) => (
                        <option key={header} value={header}>{header}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Filter Pills + Review Table */}
          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Filter tracker rows">
                {[
                  { id: 'all', label: `All (${audit.summary.totalRows})` },
                  { id: 'attention', label: `Needs attention (${audit.summary.attentionCount})` },
                  { id: 'mismatch', label: `GST ↔ PAN mismatch (${audit.summary.mismatchCount})` },
                  { id: 'duplicates', label: `Duplicates (${audit.summary.duplicateCount})` },
                  { id: 'ready', label: `Ready (${audit.summary.readyCount})` },
                ].map((tab) => {
                  const active = activeFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveFilter(tab.id)}
                      className={`rounded-md border px-3 py-1.5 text-[12px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                        active
                          ? 'border-slate-950 bg-slate-950 text-white'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <p className="text-[12px] text-slate-500 tabular-nums">
                Showing {filteredRows.length} of {audit.summary.totalRows} rows
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-[13px]">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-600">
                  <tr>
                    <th className="w-12 px-4 py-3">#</th>
                    <th className="w-36 px-4 py-3">Status</th>
                    <th className="px-4 py-3">Client / Entity</th>
                    <th className="px-4 py-3">PAN · CIN · GSTIN</th>
                    <th className="px-4 py-3">Contact &amp; Owner</th>
                    <th className="px-4 py-3">Findings &amp; Auto-Fixes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-[14px] text-slate-600">
                        No rows match this filter.{' '}
                        <button
                          type="button"
                          onClick={() => setActiveFilter('all')}
                          className="font-semibold text-slate-950 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        >
                          Show all rows
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => {
                      const meta = STATUS_META[row.status];
                      const StatusIcon = meta.Icon;
                      return (
                        <tr
                          key={row.rowNumber}
                          className={`align-top ${row.excludedFromExport ? 'bg-slate-50/80 opacity-80' : 'hover:bg-slate-50/60'}`}
                        >
                          <td className="px-4 py-3.5 font-mono text-[12px] text-slate-500 tabular-nums">
                            {row.rowNumber}
                          </td>
                          <td className="px-4 py-3.5">
                            <span className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${meta.classes}`}>
                              <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              {meta.label}
                            </span>
                            {row.excludedFromExport && (
                              <p className="mt-1 text-[11px] font-medium text-slate-500">Skipped on export</p>
                            )}
                          </td>
                          <td className="px-4 py-3.5 font-medium text-slate-950">
                            <p className="font-semibold text-slate-950">
                              {row.cleaned.businessName || <span className="text-rose-700">Unnamed entity</span>}
                            </p>
                            {(row.cleaned.city || row.cleaned.state) && (
                              <p className="mt-0.5 text-[12px] text-slate-600">
                                {[row.cleaned.city, row.cleaned.state, row.cleaned.pincode].filter(Boolean).join(', ')}
                              </p>
                            )}
                            {row.cleaned.dueDate && (
                              <p className="mt-0.5 text-[12px] text-slate-500 tabular-nums">
                                Due: <span className="font-medium text-slate-800">{row.cleaned.dueDate}</span>
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-[12px] leading-[1.6] text-slate-800 whitespace-nowrap">
                            <div><span className="text-slate-500">PAN:</span> {row.cleaned.PAN || '—'}</div>
                            <div><span className="text-slate-500">CIN:</span> {row.cleaned.CIN || '—'}</div>
                            <div><span className="text-slate-500">GST:</span> {row.cleaned.GST || '—'}</div>
                          </td>
                          <td className="px-4 py-3.5 text-[12px] leading-[1.55] text-slate-700">
                            <div className="break-words">{row.cleaned.businessEmail || '—'}</div>
                            <div className="tabular-nums">{row.cleaned.primaryContactNumber || '—'}</div>
                            {audit.summary.hasAssigneeMapping && (
                              <div className="mt-0.5 text-slate-500">
                                Owner: <span className="font-medium text-slate-800">{row.cleaned.assignee || 'Unassigned'}</span>
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-[12px] leading-[1.5]">
                            {row.issues.length === 0 && row.fixes.length === 0 && (
                              <span className="text-emerald-800 font-medium">Clean — ready for DocketsHQ import</span>
                            )}
                            {row.issues.length > 0 && (
                              <ul className="space-y-1">
                                {row.issues.map((issue, idx) => (
                                  <li
                                    key={`${issue.code}-${idx}`}
                                    className={`font-medium ${issue.severity === 'error' ? 'text-rose-800' : 'text-amber-900'}`}
                                  >
                                    • {issue.message}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {row.fixes.length > 0 && (
                              <p className="mt-1.5 text-[11px] font-medium text-emerald-800">
                                Auto-fixed: {row.fixes.join(' · ')}
                              </p>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Pilot Bridge CTA */}
          <section className="rounded-xl border border-slate-800 bg-[#0b1120] px-6 py-7 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:px-8">
            <div className="max-w-2xl">
              <h2 className="text-[20px] font-bold tracking-[-0.01em]">
                Ready to retire this Excel tracker for good?
              </h2>
              <p className="mt-1.5 text-[14px] leading-[1.55] text-slate-300">
                Upload <code className="rounded-sm bg-slate-800 px-1.5 py-0.5 text-[12px] text-amber-300">docketshq-clients-cleaned.csv</code> straight into DocketsHQ for live deadlines, maker-checker QC gates, and Google Drive BYOS — free for 1 full year under the 26-firm pilot.
              </p>
            </div>
            <Link
              to="/signup"
              className="mt-4 inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-amber-400 px-5 py-2.5 text-[14px] font-semibold text-slate-950 transition-colors hover:bg-amber-300 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120] sm:mt-0"
            >
              Create free workspace
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </section>
        </div>
      )}
    </ToolsShell>
  );
};

export default ClientTrackerCleanerPage;
