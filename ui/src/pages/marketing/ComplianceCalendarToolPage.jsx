import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, CalendarPlus, Check, Clock, Copy } from 'lucide-react';
import SeoHead from '../../components/common/SeoHead';
import ToolsShell from '../../components/marketing/ToolsShell';

const CATEGORIES = ['All', 'MCA / ROC', 'GST', 'TDS / TCS', 'Income Tax'];

const PRACTICE_PRESETS = [
  { id: 'all', label: 'All Filings', categories: null },
  { id: 'cs', label: 'CS / ROC Focus', categories: ['MCA / ROC'] },
  { id: 'ca', label: 'CA / GST, TDS & Tax', categories: ['GST', 'TDS / TCS', 'Income Tax'] },
];

const CATEGORY_BADGES = {
  'MCA / ROC': 'border-amber-300 bg-amber-50 text-amber-900',
  GST: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  'TDS / TCS': 'border-sky-200 bg-sky-50 text-sky-900',
  'Income Tax': 'border-slate-300 bg-slate-100 text-slate-900',
};

const FY_MONTHS = [
  { key: '2026-04', label: 'April 2026', prev: 'Mar 2026' },
  { key: '2026-05', label: 'May 2026', prev: 'Apr 2026' },
  { key: '2026-06', label: 'June 2026', prev: 'May 2026' },
  { key: '2026-07', label: 'July 2026', prev: 'Jun 2026' },
  { key: '2026-08', label: 'August 2026', prev: 'Jul 2026' },
  { key: '2026-09', label: 'September 2026', prev: 'Aug 2026' },
  { key: '2026-10', label: 'October 2026', prev: 'Sep 2026' },
  { key: '2026-11', label: 'November 2026', prev: 'Oct 2026' },
  { key: '2026-12', label: 'December 2026', prev: 'Nov 2026' },
  { key: '2027-01', label: 'January 2027', prev: 'Dec 2026' },
  { key: '2027-02', label: 'February 2027', prev: 'Jan 2027' },
  { key: '2027-03', label: 'March 2027', prev: 'Feb 2027' },
];

const QRMP_MONTHS = new Set(['2026-04', '2026-07', '2026-10', '2027-01']);

const buildDeadlines = () => {
  const rows = [];

  for (const m of FY_MONTHS) {
    if (m.key === '2026-04') {
      rows.push({
        date: '2026-04-30',
        category: 'TDS / TCS',
        form: 'TDS / TCS Deposit (Mar)',
        applicability: 'Deductors & collectors for March 2026',
        note: 'Extended deposit date for FY year-end deductions.',
      });
    } else {
      rows.push({
        date: `${m.key}-07`,
        category: 'TDS / TCS',
        form: `TDS / TCS Deposit (${m.prev})`,
        applicability: 'All deductors & collectors',
        note: `Monthly deposit of tax deducted/collected in ${m.prev}.`,
      });
    }

    rows.push({
      date: `${m.key}-11`,
      category: 'GST',
      form: `GSTR-1 (${m.prev})`,
      applicability: 'Monthly filers (turnover > ₹5 Cr or non-QRMP)',
      note: 'Statement of outward supplies.',
    });

    rows.push({
      date: `${m.key}-20`,
      category: 'GST',
      form: `GSTR-3B (${m.prev})`,
      applicability: 'Monthly filers',
      note: 'Monthly summary return and tax payment.',
    });

    if (QRMP_MONTHS.has(m.key)) {
      rows.push({
        date: `${m.key}-13`,
        category: 'GST',
        form: 'GSTR-1 (QRMP Quarterly)',
        applicability: 'QRMP scheme taxpayers',
        note: 'Quarterly outward supplies for the preceding quarter.',
      });
      rows.push({
        date: `${m.key}-22`,
        category: 'GST',
        form: 'GSTR-3B (QRMP — Cat. 1 / Cat. 2 on 24th)',
        applicability: 'QRMP scheme taxpayers',
        note: '22nd or 24th depending on State/UT group.',
      });
    }
  }

  rows.push(
    { date: '2026-04-30', category: 'MCA / ROC', form: 'MSME-1 (Oct–Mar)', applicability: 'Companies with MSME dues > 45 days', note: 'Half-yearly return for October to March.' },
    { date: '2026-05-30', category: 'MCA / ROC', form: 'PAS-6 (Oct–Mar)', applicability: 'Unlisted public & specified companies', note: 'Half-yearly share capital reconciliation audit.' },
    { date: '2026-05-31', category: 'TDS / TCS', form: 'Forms 24Q / 26Q / 27Q (Q4)', applicability: 'All TDS deductors', note: 'Quarterly TDS statement for Jan–Mar 2026.' },
    { date: '2026-06-15', category: 'Income Tax', form: 'Advance Tax — 1st Installment', applicability: 'Assessees with tax liability ≥ ₹10,000', note: 'Minimum 15% cumulative advance tax.' },
    { date: '2026-06-30', category: 'MCA / ROC', form: 'DPT-3', applicability: 'Companies with deposits / exempted receipts', note: 'Annual return as of 31 March 2026.' },
    { date: '2026-06-30', category: 'MCA / ROC', form: 'DIR-3 KYC / Web', applicability: 'Directors due in the triennial KYC cycle', note: 'Late filing attracts flat ₹5,000 penalty.' },
    { date: '2026-07-31', category: 'TDS / TCS', form: 'Forms 24Q / 26Q / 27Q (Q1)', applicability: 'All TDS deductors', note: 'Quarterly TDS statement for Apr–Jun 2026.' },
    { date: '2026-07-31', category: 'Income Tax', form: 'ITR (Non-Audit Individuals / HUFs)', applicability: 'Salaried & non-audit taxpayers', note: 'FY 2025–26 return filing deadline.' },
    { date: '2026-09-15', category: 'Income Tax', form: 'Advance Tax — 2nd Installment', applicability: 'Assessees with tax liability ≥ ₹10,000', note: 'Minimum 45% cumulative advance tax.' },
    { date: '2026-09-30', category: 'MCA / ROC', form: 'AGM Cutoff (FY 2025–26)', applicability: 'Companies (other than first AGM)', note: 'Hold Annual General Meeting within 6 months of FY end.' },
    { date: '2026-09-30', category: 'Income Tax', form: 'Tax Audit Report (Form 3CA/3CB-3CD)', applicability: 'Tax audit assessees', note: 'Statutory audit report due before ITR.' },
    { date: '2026-10-15', category: 'MCA / ROC', form: 'ADT-1 (if AGM on 30 Sep)', applicability: 'Companies appointing/re-appointing auditor', note: 'Due within 15 days of AGM conclusion.' },
    { date: '2026-10-30', category: 'MCA / ROC', form: 'AOC-4 / AOC-4 XBRL (if AGM on 30 Sep)', applicability: 'All registered companies', note: 'Within 30 days of AGM. Late fee: ₹100/day uncapped.' },
    { date: '2026-10-31', category: 'MCA / ROC', form: 'MSME-1 (Apr–Sep)', applicability: 'Companies with MSME dues > 45 days', note: 'Half-yearly return for April to September.' },
    { date: '2026-10-31', category: 'TDS / TCS', form: 'Forms 24Q / 26Q / 27Q (Q2)', applicability: 'All TDS deductors', note: 'Quarterly TDS statement for Jul–Sep 2026.' },
    { date: '2026-10-31', category: 'Income Tax', form: 'ITR (Audit / Companies) & Form 3CEB', applicability: 'Companies, audit & transfer pricing cases', note: 'ITR for audit cases; Form 3CEB for TP cases.' },
    { date: '2026-11-29', category: 'MCA / ROC', form: 'MGT-7 / MGT-7A (if AGM on 30 Sep)', applicability: 'All companies (MGT-7A for Small/OPC)', note: 'Within 60 days of AGM. Late fee: ₹100/day uncapped.' },
    { date: '2026-11-29', category: 'MCA / ROC', form: 'PAS-6 (Apr–Sep)', applicability: 'Unlisted public & specified companies', note: 'Half-yearly share capital reconciliation audit.' },
    { date: '2026-11-30', category: 'Income Tax', form: 'ITR (Transfer Pricing Cases)', applicability: 'Assessees required to file Form 3CEB', note: 'Final ITR deadline for TP assessees.' },
    { date: '2026-12-15', category: 'Income Tax', form: 'Advance Tax — 3rd Installment', applicability: 'Assessees with tax liability ≥ ₹10,000', note: 'Minimum 75% cumulative advance tax.' },
    { date: '2026-12-31', category: 'GST', form: 'GSTR-9 & GSTR-9C (FY 2025–26)', applicability: 'Turnover > ₹2 Cr (9) / > ₹5 Cr (9C)', note: 'Annual GST return and reconciliation statement.' },
    { date: '2026-12-31', category: 'Income Tax', form: 'Belated ITR Deadline', applicability: 'Missed original ITR filing window', note: 'Subject to statutory late fee & interest.' },
    { date: '2027-01-31', category: 'TDS / TCS', form: 'Forms 24Q / 26Q / 27Q (Q3)', applicability: 'All TDS deductors', note: 'Quarterly TDS statement for Oct–Dec 2026.' },
    { date: '2027-03-15', category: 'Income Tax', form: 'Advance Tax — 4th Installment', applicability: 'Assessees with tax liability ≥ ₹10,000', note: '100% of estimated annual tax liability.' },
    { date: '2027-03-31', category: 'Income Tax', form: 'Revised ITR Deadline', applicability: 'Taxpayers revising FY 2025–26 returns', note: 'Last date to submit revised return.' },
  );

  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.category.localeCompare(b.category));
};

export const STATUTORY_DEADLINES = buildDeadlines();

const TOOL_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'FY 2026-27 Indian Statutory Compliance Calendar',
  url: 'https://docketshq.com/tools/compliance-calendar',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description: 'Free filterable FY 2026-27 compliance calendar covering MCA/ROC, GST, TDS/TCS, and Income Tax due dates for Indian CS and CA firms with practice presets and .ics export.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
};

const formatDisplayDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

const toUtcMs = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

const getMonthLabel = (monthKey) => FY_MONTHS.find((m) => m.key === monthKey)?.label || monthKey;

const buildIcs = (items) => {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DocketsHQ//FY 2026-27 Compliance Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];
  items.forEach((item, idx) => {
    const dt = item.date.replace(/-/g, '');
    const safeSummary = `${item.category}: ${item.form}`.replace(/[,;]/g, ' ');
    const safeDesc = `${item.applicability} — ${item.note}`.replace(/[,;]/g, ' ');
    lines.push(
      'BEGIN:VEVENT',
      `UID:docketshq-${dt}-${idx}@docketshq.com`,
      `DTSTART;VALUE=DATE:${dt}`,
      `SUMMARY:${safeSummary}`,
      `DESCRIPTION:${safeDesc}`,
      'END:VEVENT',
    );
  });
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
};

export const ComplianceCalendarToolPage = () => {
  const [category, setCategory] = useState('All');
  const [preset, setPreset] = useState('all');
  const [month, setMonth] = useState('All');
  const [dateWindow, setDateWindow] = useState('all'); // 'all' | 'upcoming' | 'next30'
  const [query, setQuery] = useState('');
  const [todayUtcMs, setTodayUtcMs] = useState(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  // Compute relative countdown strictly in real browsers after hydration (skip during build-time prerender).
  useEffect(() => {
    if (typeof navigator !== 'undefined' && navigator.userAgent.includes('PrerenderBot')) return;
    const now = new Date();
    setTodayUtcMs(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }, []);

  const activePreset = PRACTICE_PRESETS.find((p) => p.id === preset) || PRACTICE_PRESETS[0];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return STATUTORY_DEADLINES.filter((item) => {
      if (activePreset.categories && !activePreset.categories.includes(item.category)) return false;
      if (category !== 'All' && item.category !== category) return false;
      if (month !== 'All' && !item.date.startsWith(month)) return false;
      if (dateWindow !== 'all' && todayUtcMs !== null) {
        const diffDays = Math.round((toUtcMs(item.date) - todayUtcMs) / 86400000);
        if (diffDays < 0) return false;
        if (dateWindow === 'next30' && diffDays > 30) return false;
      }
      if (!q) return true;
      return item.form.toLowerCase().includes(q)
        || item.category.toLowerCase().includes(q)
        || item.applicability.toLowerCase().includes(q)
        || item.note.toLowerCase().includes(q);
    });
  }, [activePreset, category, month, dateWindow, todayUtcMs, query]);

  const groupedByMonth = useMemo(() => {
    const groups = new Map();
    filtered.forEach((item) => {
      const key = item.date.slice(0, 7);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    return Array.from(groups.entries());
  }, [filtered]);

  const handleDownloadIcs = () => {
    if (!filtered.length) return;
    const blob = new Blob([buildIcs(filtered)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'docketshq-compliance-calendar-fy26-27.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMessage(`Exported ${filtered.length} deadlines to .ics calendar file.`);
  };

  const handleCopyText = async (text, key, announcement) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setStatusMessage(announcement);
      window.setTimeout(() => setCopiedKey(''), 2000);
    } catch {
      setStatusMessage('Clipboard access blocked. Select text manually to copy.');
    }
  };

  const renderUrgencyBadge = (iso) => {
    if (todayUtcMs === null) return null;
    const diffDays = Math.round((toUtcMs(iso) - todayUtcMs) / 86400000);
    if (diffDays < 0) {
      return (
        <span className="mt-1 inline-flex items-center gap-1 rounded-sm border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
          Past ({Math.abs(diffDays)}d ago)
        </span>
      );
    }
    if (diffDays <= 7) {
      return (
        <span className="mt-1 inline-flex items-center gap-1 rounded-sm border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-800">
          <AlertCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
          {diffDays === 0 ? 'Due today' : `In ${diffDays}d`}
        </span>
      );
    }
    if (diffDays <= 30) {
      return (
        <span className="mt-1 inline-flex items-center gap-1 rounded-sm border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          In {diffDays}d
        </span>
      );
    }
    return null;
  };

  return (
    <ToolsShell
      eyebrow="Free Tool · FY 2026–27 Radar"
      title="Statutory Compliance"
      accentTitle="Calendar."
      subtitle="Filter MCA/ROC, GST, TDS/TCS, and Income Tax due dates by practice focus, isolate the next 30 days, copy client reminders, or export directly to Google Calendar & Outlook (.ics)."
      trustNote="69 reference dates · Apr 2026 – Mar 2027"
    >
      <SeoHead
        canonicalPath="/tools/compliance-calendar"
        title="FY 2026-27 Compliance Calendar (ROC, GST, TDS) | DocketsHQ"
        description="Free FY 2026-27 statutory compliance calendar for Indian CS & CA firms: filter by practice focus, next 30 days, copy WhatsApp reminders, and export .ics calendar."
        jsonLd={TOOL_SCHEMA}
      />

      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {/* Filter Toolbar */}
      <section aria-label="Calendar filters" className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Practice presets">
            {PRACTICE_PRESETS.map((item) => {
              const active = preset === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setPreset(item.id);
                    setCategory('All');
                  }}
                  className={`rounded-md border px-3 py-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    active
                      ? 'border-slate-950 bg-slate-950 text-white'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}

            <button
              type="button"
              aria-pressed={dateWindow === 'upcoming'}
              onClick={() => setDateWindow((prev) => (prev === 'upcoming' ? 'all' : 'upcoming'))}
              className={`rounded-md border px-3 py-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                dateWindow === 'upcoming'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              Upcoming only
            </button>

            <button
              type="button"
              aria-pressed={dateWindow === 'next30'}
              onClick={() => setDateWindow((prev) => (prev === 'next30' ? 'all' : 'next30'))}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                dateWindow === 'next30'
                  ? 'border-amber-500 bg-amber-50 text-amber-950'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Next 30 days
            </button>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div>
              <label htmlFor="cal-month" className="sr-only">Filter by month</label>
              <select
                id="cal-month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[16px] font-medium text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:w-auto sm:text-[13px]"
              >
                <option value="All">All months (FY 2026–27)</option>
                {FY_MONTHS.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="cal-search" className="sr-only">Search forms or deadlines</label>
              <input
                id="cal-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search AOC-4, GSTR-3B, 3CD…"
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:w-64 sm:text-[13px]"
              />
            </div>
          </div>
        </div>

        {/* Category refinement + Export Row */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by category">
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setCategory(cat);
                    setPreset('all');
                  }}
                  className={`rounded-sm border px-2.5 py-1 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    active
                      ? 'border-slate-800 bg-slate-100 text-slate-950'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
            <span className="ml-2 text-[12px] font-medium text-slate-500 tabular-nums">
              {`${filtered.length} due date${filtered.length === 1 ? '' : 's'}`}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!filtered.length}
              onClick={() => handleCopyText(
                filtered.map((item) => `${formatDisplayDate(item.date)} — [${item.category}] ${item.form} (${item.applicability})`).join('\n'),
                '__all__',
                `Copied ${filtered.length} deadlines to clipboard.`,
              )}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              {copiedKey === '__all__' ? <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />}
              {copiedKey === '__all__' ? 'Copied list' : 'Copy filtered list'}
            </button>
            <button
              type="button"
              disabled={!filtered.length}
              onClick={handleDownloadIcs}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-950 px-3.5 py-2 text-[13px] font-semibold text-amber-300 transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              {`Export .ics (${filtered.length})`}
            </button>
          </div>
        </div>
      </section>

      {/* Month-grouped Deadline Ledger */}
      <div className="mt-6 space-y-5">
        {groupedByMonth.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
            <p className="text-[15px] font-semibold text-slate-900">No due dates match the current filters</p>
            <p className="mt-1 text-[13px] text-slate-600">
              Try clearing your search, switching off date filters, or resetting back to all filings.
            </p>
            <button
              type="button"
              onClick={() => {
                setCategory('All');
                setPreset('all');
                setMonth('All');
                setDateWindow('all');
                setQuery('');
              }}
              className="mt-4 rounded-md bg-slate-950 px-4 py-2 text-[13px] font-semibold text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              Reset filters
            </button>
          </div>
        ) : (
          groupedByMonth.map(([monthKey, items]) => (
            <section key={monthKey} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
                <h2 className="text-[14px] font-bold text-slate-950">{getMonthLabel(monthKey)}</h2>
                <span className="text-[12px] font-medium text-slate-600 tabular-nums">
                  {`${items.length} filing${items.length === 1 ? '' : 's'}`}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-[13px]">
                  <thead className="sr-only">
                    <tr>
                      <th>Due Date</th>
                      <th>Category</th>
                      <th>Form</th>
                      <th>Applicability &amp; Notes</th>
                      <th>Copy reminder</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {items.map((item, idx) => {
                      const rowKey = `${item.date}-${item.form}-${idx}`;
                      const isCopied = copiedKey === rowKey;
                      const reminder = `Reminder: *${item.form}* (${item.category}) is due on *${formatDisplayDate(item.date)}*. ${item.note}`;
                      return (
                        <tr key={rowKey} className="align-top hover:bg-slate-50/70">
                          <td className="w-36 whitespace-nowrap px-5 py-3.5 tabular-nums">
                            <div className="font-semibold text-slate-950">{formatDisplayDate(item.date)}</div>
                            {renderUrgencyBadge(item.date)}
                          </td>
                          <td className="w-32 whitespace-nowrap px-4 py-3.5">
                            <span className={`inline-flex rounded-sm border px-2 py-0.5 text-[11px] font-semibold ${CATEGORY_BADGES[item.category] || 'border-slate-200 bg-slate-100 text-slate-800'}`}>
                              {item.category}
                            </span>
                          </td>
                          <td className="w-64 px-4 py-3.5 font-semibold text-slate-950">{item.form}</td>
                          <td className="px-4 py-3.5 text-[13px] leading-[1.5] text-slate-600">
                            <p className="font-medium text-slate-800">{item.applicability}</p>
                            <p className="mt-0.5 text-[12px]">{item.note}</p>
                          </td>
                          <td className="w-24 px-4 py-3.5 text-right">
                            <button
                              type="button"
                              aria-label={`Copy WhatsApp reminder for ${item.form}`}
                              onClick={() => handleCopyText(reminder, rowKey, `Copied reminder for ${item.form}.`)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-slate-400 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                            >
                              {isCopied ? <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                              <span>{isCopied ? 'Copied' : 'Copy'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          ))
        )}
      </div>

      <p className="mt-4 text-[12px] leading-[1.55] text-slate-500">
        Statutory reference dates for FY 2026–27 (Apr 2026 – Mar 2027). Always verify official MCA, CBIC, and Income Tax circulars for extensions, state-wise QRMP groups, or one-time reliefs.
      </p>

      <section className="mt-10 rounded-xl border border-slate-800 bg-[#0b1120] px-6 py-7 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:px-8">
        <div className="max-w-2xl">
          <h2 className="text-[20px] font-bold tracking-[-0.01em]">
            Turn these dates into live client-wise dockets
          </h2>
          <p className="mt-1.5 text-[14px] leading-[1.55] text-slate-300">
            DocketsHQ tracks every client’s deadline, maker-checker review gate, and Google Drive files — free for 1 full year under the 26-firm pilot.
          </p>
        </div>
        <Link
          to="/signup"
          className="mt-4 inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-amber-400 px-5 py-2.5 text-[14px] font-semibold text-slate-950 transition-colors hover:bg-amber-300 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120] sm:mt-0"
        >
          Start free pilot
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </section>
    </ToolsShell>
  );
};

export default ComplianceCalendarToolPage;
