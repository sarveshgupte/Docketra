import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Section } from '../../components/layout/Section';
import SeoHead from '../../components/common/SeoHead';

const CATEGORIES = ['All', 'MCA / ROC', 'GST', 'TDS / TCS', 'Income Tax'];

const CATEGORY_BADGES = {
  'MCA / ROC': 'border-amber-200 bg-amber-50 text-amber-900',
  GST: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  'TDS / TCS': 'border-sky-200 bg-sky-50 text-sky-900',
  'Income Tax': 'border-slate-300 bg-slate-100 text-slate-900',
};

const FY_MONTHS = [
  { key: '2026-04', label: 'Apr 2026', prev: 'Mar 2026' },
  { key: '2026-05', label: 'May 2026', prev: 'Apr 2026' },
  { key: '2026-06', label: 'Jun 2026', prev: 'May 2026' },
  { key: '2026-07', label: 'Jul 2026', prev: 'Jun 2026' },
  { key: '2026-08', label: 'Aug 2026', prev: 'Jul 2026' },
  { key: '2026-09', label: 'Sep 2026', prev: 'Aug 2026' },
  { key: '2026-10', label: 'Oct 2026', prev: 'Sep 2026' },
  { key: '2026-11', label: 'Nov 2026', prev: 'Oct 2026' },
  { key: '2026-12', label: 'Dec 2026', prev: 'Nov 2026' },
  { key: '2027-01', label: 'Jan 2027', prev: 'Dec 2026' },
  { key: '2027-02', label: 'Feb 2027', prev: 'Jan 2027' },
  { key: '2027-03', label: 'Mar 2027', prev: 'Feb 2027' },
];

const QRMP_MONTHS = new Set(['2026-04', '2026-07', '2026-10', '2027-01']);

const buildDeadlines = () => {
  const rows = [];

  for (const m of FY_MONTHS) {
    // Monthly TDS/TCS deposit (March deduction due Apr 30 instead of Apr 7)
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
  description: 'Free filterable FY 2026-27 compliance calendar covering MCA/ROC, GST, TDS/TCS, and Income Tax due dates for Indian CS and CA firms.',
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
  const [month, setMonth] = useState('All');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return STATUTORY_DEADLINES.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (month !== 'All' && !item.date.startsWith(month)) return false;
      if (!q) return true;
      return item.form.toLowerCase().includes(q)
        || item.category.toLowerCase().includes(q)
        || item.applicability.toLowerCase().includes(q)
        || item.note.toLowerCase().includes(q);
    });
  }, [category, month, query]);

  const handleDownloadIcs = () => {
    if (!filtered.length) return;
    const blob = new Blob([buildIcs(filtered)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `docketshq-compliance-calendar-fy26-27.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopy = async () => {
    const text = filtered
      .map((item) => `${formatDisplayDate(item.date)} — [${item.category}] ${item.form} (${item.applicability})`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Section>
      <SeoHead
        canonicalPath="/tools/compliance-calendar"
        title="Compliance Calendar FY 2026-27 (ROC, GST, TDS) | DocketsHQ"
        description="Free FY 2026-27 statutory compliance calendar for Indian CS & CA firms: filter MCA/ROC, GST, TDS, and Income Tax due dates and export .ics reminders."
        jsonLd={TOOL_SCHEMA}
      />

      <header className="mx-auto max-w-3xl text-center">
        <p className="inline-flex items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
          Free Tool · FY 2026–27 (Apr 2026 – Mar 2027)
        </p>
        <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl lg:text-5xl [text-wrap:balance]">
          Indian Statutory Compliance Calendar
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600 sm:text-lg [text-wrap:pretty]">
          Filter MCA/ROC, GST, TDS/TCS, and Income Tax due dates for FY 2026–27, copy summaries for your team, or export directly to Google Calendar and Outlook (.ics).
        </p>
      </header>

      <div className="mt-10 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by compliance category">
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCategory(cat)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    active
                      ? 'border-slate-950 bg-slate-950 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <label htmlFor="cal-month" className="sr-only">Filter by month</label>
            <select
              id="cal-month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
            >
              <option value="All">All months (FY 2026–27)</option>
              {FY_MONTHS.map((m) => (
                <option key={m.key} value={m.key}>{m.label}</option>
              ))}
            </select>

            <label htmlFor="cal-search" className="sr-only">Search forms or deadlines</label>
            <input
              id="cal-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search AOC-4, GSTR-3B, 3CD…"
              className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:w-52"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <p aria-live="polite" className="text-xs font-medium text-slate-600 tabular-nums">
            Showing <strong className="text-slate-950">{filtered.length}</strong> due date{filtered.length === 1 ? '' : 's'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleCopy}
              disabled={!filtered.length}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              {copied ? 'Copied list' : 'Copy list'}
            </button>
            <button
              type="button"
              onClick={handleDownloadIcs}
              disabled={!filtered.length}
              className="rounded-md bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              Export .ics calendar
            </button>
          </div>
        </div>
      </div>

      <div className="mt-6 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-4 py-3">Due Date</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3">Form / Filing</th>
              <th className="px-4 py-3">Applicability &amp; Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-600">
                  No due dates match the current filter. Clear your search or switch back to <strong>All</strong>.
                </td>
              </tr>
            ) : (
              filtered.map((item, idx) => (
                <tr key={`${item.date}-${item.form}-${idx}`} className="align-top hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-950 tabular-nums">
                    {formatDisplayDate(item.date)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className={`inline-flex rounded-sm border px-2 py-0.5 text-[11px] font-semibold ${CATEGORY_BADGES[item.category] || 'border-slate-200 bg-slate-100 text-slate-800'}`}>
                      {item.category}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-semibold text-slate-900">{item.form}</td>
                  <td className="px-4 py-3 text-xs leading-relaxed text-slate-600">
                    <p className="font-medium text-slate-800">{item.applicability}</p>
                    <p className="mt-0.5">{item.note}</p>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
        Statutory reference dates for FY 2026–27 (Apr 2026 – Mar 2027). Always verify official MCA, CBIC, and Income Tax circulars for extensions, state-wise QRMP groups, or one-time fee reliefs.
      </p>

      <section className="mt-12 rounded-2xl border border-slate-200 bg-slate-950 px-6 py-8 text-white sm:flex sm:items-center sm:justify-between sm:gap-6 sm:px-8">
        <div className="max-w-2xl">
          <h2 className="text-xl font-bold tracking-tight sm:text-2xl">
            Stop tracking client deadlines in spreadsheets
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">
            DocketsHQ turns these statutory dates into client-wise checklists, maker-checker QC gates, and automated alerts — free for 1 full year under the 26-firm founding pilot.
          </p>
        </div>
        <div className="mt-5 flex shrink-0 flex-wrap gap-3 sm:mt-0">
          <Link
            to="/tools/mca-late-fee-calculator"
            className="inline-flex items-center justify-center rounded-md border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-100 transition-colors hover:border-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            MCA Late-Fee Calculator
          </Link>
          <Link
            to="/signup"
            className="inline-flex items-center justify-center rounded-md bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            Start free pilot
          </Link>
        </div>
      </section>
    </Section>
  );
};

export default ComplianceCalendarToolPage;
