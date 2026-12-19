import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Section } from '../../components/layout/Section';
import SeoHead from '../../components/common/SeoHead';

const CAPITAL_SLABS = [
  { id: 'less_1l', label: 'Less than ₹1,00,000', fee: 200 },
  { id: '1l_5l', label: '₹1,00,000 to ₹4,99,999', fee: 300 },
  { id: '5l_25l', label: '₹5,00,000 to ₹24,99,999', fee: 400 },
  { id: '25l_1cr', label: '₹25,00,000 to ₹99,99,999', fee: 500 },
  { id: '1cr_plus', label: '₹1,00,00,000 or more', fee: 600 },
  { id: 'no_capital', label: 'Company without share capital', fee: 200 },
];

const FORM_TYPES = [
  {
    id: 'annual',
    label: 'Annual Filings (AOC-4, MGT-7, MGT-7A)',
    rule: 'Flat ₹100 per day of delay per form (uncapped)',
  },
  {
    id: 'event',
    label: 'Event-Based Forms (DIR-12, INC-22, MGT-14, PAS-3, ADT-1, DPT-3)',
    rule: '2× to 12× normal fee multiplier based on delay slab',
  },
  {
    id: 'dir3kyc',
    label: 'Director KYC (DIR-3 KYC / Web)',
    rule: 'Flat ₹5,000 penalty after due date',
  },
];

const EVENT_MULTIPLIERS = [
  { maxDays: 30, multiplier: 2, label: 'Up to 30 days' },
  { maxDays: 60, multiplier: 4, label: '31 to 60 days' },
  { maxDays: 90, multiplier: 6, label: '61 to 90 days' },
  { maxDays: 180, multiplier: 10, label: '91 to 180 days' },
  { maxDays: Infinity, multiplier: 12, label: 'Beyond 180 days' },
];

const TOOL_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'MCA / ROC Late-Fee Calculator',
  url: 'https://docketshq.com/tools/mca-late-fee-calculator',
  applicationCategory: 'FinanceApplication',
  operatingSystem: 'Web',
  description: 'Free calculator to estimate MCA V3 additional filing fees for Indian companies under the Companies (Registration Offices and Fees) Rules, 2014.',
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'INR',
  },
};

const MS_PER_DAY = 86400000;

const parseUtcDate = (value) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

export const getDaysDelayed = (dueDate, filingDate) => {
  const dueMs = parseUtcDate(dueDate);
  const filingMs = parseUtcDate(filingDate);
  if (dueMs === null || filingMs === null || filingMs <= dueMs) return 0;
  return Math.round((filingMs - dueMs) / MS_PER_DAY);
};

export const calculateMcaLateFee = ({ formType, capitalSlabId, dueDate, filingDate }) => {
  const daysDelayed = getDaysDelayed(dueDate, filingDate);
  const slab = CAPITAL_SLABS.find((item) => item.id === capitalSlabId) || CAPITAL_SLABS[1];

  if (formType === 'dir3kyc') {
    const additionalFee = daysDelayed > 0 ? 5000 : 0;
    return {
      normalFee: 0,
      additionalFee,
      totalFee: additionalFee,
      daysDelayed,
      slabLabel: daysDelayed > 0 ? 'Flat ₹5,000 penalty' : 'Filed on time',
    };
  }

  const normalFee = slab.fee;
  if (daysDelayed === 0) {
    return {
      normalFee,
      additionalFee: 0,
      totalFee: normalFee,
      daysDelayed: 0,
      slabLabel: 'Filed on time',
    };
  }

  if (formType === 'annual') {
    const additionalFee = daysDelayed * 100;
    return {
      normalFee,
      additionalFee,
      totalFee: normalFee + additionalFee,
      daysDelayed,
      slabLabel: `₹100 × ${daysDelayed} day${daysDelayed === 1 ? '' : 's'} (uncapped)`,
    };
  }

  const tier = EVENT_MULTIPLIERS.find((row) => daysDelayed <= row.maxDays) || EVENT_MULTIPLIERS[EVENT_MULTIPLIERS.length - 1];
  const additionalFee = normalFee * tier.multiplier;
  return {
    normalFee,
    additionalFee,
    totalFee: normalFee + additionalFee,
    daysDelayed,
    slabLabel: `${tier.multiplier}× normal fee (${tier.label})`,
  };
};

const formatInr = (amount) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
}).format(amount);

export const McaLateFeeCalculatorPage = () => {
  const [formType, setFormType] = useState('annual');
  const [capitalSlabId, setCapitalSlabId] = useState('1l_5l');
  const [dueDate, setDueDate] = useState('2026-10-29');
  const [filingDate, setFilingDate] = useState('2026-11-28');
  const [copied, setCopied] = useState(false);

  const result = useMemo(
    () => calculateMcaLateFee({ formType, capitalSlabId, dueDate, filingDate }),
    [formType, capitalSlabId, dueDate, filingDate],
  );

  const selectedForm = FORM_TYPES.find((item) => item.id === formType) || FORM_TYPES[0];
  const selectedCapital = CAPITAL_SLABS.find((item) => item.id === capitalSlabId) || CAPITAL_SLABS[1];
  const hasInvalidOrder = parseUtcDate(dueDate) !== null
    && parseUtcDate(filingDate) !== null
    && parseUtcDate(filingDate) < parseUtcDate(dueDate);

  const handleCopy = async () => {
    const summary = [
      `MCA Late-Fee Estimate (${selectedForm.label})`,
      formType === 'dir3kyc' ? null : `Authorized capital: ${selectedCapital.label}`,
      `Due date: ${dueDate} | Filing date: ${filingDate} (${result.daysDelayed} day${result.daysDelayed === 1 ? '' : 's'} late)`,
      `Normal fee: ${formatInr(result.normalFee)}`,
      `Additional fee: ${formatInr(result.additionalFee)} (${result.slabLabel})`,
      `Estimated total: ${formatInr(result.totalFee)}`,
      'Indicative estimate — verify final challan on MCA V3.',
    ].filter(Boolean).join('\n');

    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Section>
      <SeoHead
        canonicalPath="/tools/mca-late-fee-calculator"
        title="MCA / ROC Late-Fee Calculator (AOC-4, MGT-7) | DocketsHQ"
        description="Free MCA late-fee calculator for Indian CS & CA firms: estimate AOC-4/MGT-7 ₹100/day fees, event-based 2x–12x slabs, and DIR-3 KYC ₹5,000 penalties."
        jsonLd={TOOL_SCHEMA}
      />

      <header className="mx-auto max-w-3xl text-center">
        <p className="inline-flex items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
          Free Tool · Companies (Registration Offices and Fees) Rules, 2014
        </p>
        <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl lg:text-5xl [text-wrap:balance]">
          MCA / ROC Late-Fee Calculator
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600 sm:text-lg [text-wrap:pretty]">
          Quickly estimate normal and additional MCA V3 filing fees for annual returns (AOC-4, MGT-7/7A), event-based e-forms, and delayed DIR-3 KYC filings.
        </p>
      </header>

      <div className="mt-12 grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="space-y-6">
            <div>
              <label htmlFor="mca-form-type" className="block text-sm font-semibold text-slate-900">
                Filing category
              </label>
              <select
                id="mca-form-type"
                value={formType}
                onChange={(e) => setFormType(e.target.value)}
                className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
              >
                {FORM_TYPES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-slate-600">{selectedForm.rule}</p>
            </div>

            {formType !== 'dir3kyc' && (
              <div>
                <label htmlFor="mca-capital-slab" className="block text-sm font-semibold text-slate-900">
                  Authorized (nominal) share capital
                </label>
                <select
                  id="mca-capital-slab"
                  value={capitalSlabId}
                  onChange={(e) => setCapitalSlabId(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                >
                  {CAPITAL_SLABS.map((slab) => (
                    <option key={slab.id} value={slab.id}>
                      {slab.label} ({formatInr(slab.fee)} normal fee)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="mca-due-date" className="block text-sm font-semibold text-slate-900">
                  Statutory due date
                </label>
                <input
                  id="mca-due-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                />
              </div>

              <div>
                <label htmlFor="mca-filing-date" className="block text-sm font-semibold text-slate-900">
                  Actual / planned filing date
                </label>
                <input
                  id="mca-filing-date"
                  type="date"
                  value={filingDate}
                  onChange={(e) => setFilingDate(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30"
                />
              </div>
            </div>

            {hasInvalidOrder && (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                Planned filing date is before the due date — delay is counted as 0 days (no additional fee).
              </p>
            )}
          </div>
        </div>

        <aside
          aria-live="polite"
          className="rounded-2xl border border-slate-200 bg-slate-950 p-6 text-white sm:p-7"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-400">
            Estimated MCA Fee Breakdown
          </p>
          <p className="mt-3 text-4xl font-extrabold tracking-tight tabular-nums">
            {formatInr(result.totalFee)}
          </p>
          <p className="mt-1 text-xs text-slate-300">
            {result.daysDelayed} day{result.daysDelayed === 1 ? '' : 's'} past due date · {result.slabLabel}
          </p>

          <dl className="mt-6 space-y-3 border-t border-slate-800 pt-5 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-300">Normal filing fee</dt>
              <dd className="font-semibold tabular-nums">{formatInr(result.normalFee)}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-300">Additional (late) fee</dt>
              <dd className="font-semibold text-amber-300 tabular-nums">{formatInr(result.additionalFee)}</dd>
            </div>
          </dl>

          <div className="mt-6 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex w-full items-center justify-center rounded-md border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:border-slate-500 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              {copied ? 'Copied client summary' : 'Copy summary for WhatsApp / email'}
            </button>
            <Link
              to="/signup"
              className="inline-flex w-full items-center justify-center rounded-md bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              Stop late fees — try DocketsHQ free
            </Link>
          </div>
          <p className="mt-4 text-[11px] leading-relaxed text-slate-400">
            Indicative estimate only. Verify final challan on MCA V3 before filing; excludes adjudication penalties, stamp duty, OPC/Small Company concessions, LLP rules, and condonation fees.
          </p>
        </aside>
      </div>

      <section className="mt-16 grid gap-8 border-t border-slate-200 pt-10 lg:grid-cols-2" aria-labelledby="mca-reference-heading">
        <div>
          <h2 id="mca-reference-heading" className="text-xl font-bold text-slate-950 sm:text-2xl">
            Normal MCA E-Form Fee Slabs
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Standard filing fee based on nominal (authorized) share capital under the Companies (Registration Offices and Fees) Rules, 2014.
          </p>
          <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Authorized Share Capital</th>
                  <th className="px-4 py-3 text-right">Normal Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {CAPITAL_SLABS.map((slab) => (
                  <tr key={slab.id}>
                    <td className="px-4 py-2.5 text-slate-800">{slab.label}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-slate-950 tabular-nums">{formatInr(slab.fee)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <h2 className="text-xl font-bold text-slate-950 sm:text-2xl">
            Event-Based Additional Fee Multipliers
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Applies to non-annual forms (e.g., DIR-12, INC-22, MGT-14, PAS-3, ADT-1). Annual filings (AOC-4, MGT-7/7A) accrue a flat ₹100/day with no cap.
          </p>
          <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Delay Period</th>
                  <th className="px-4 py-3 text-right">Additional Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {EVENT_MULTIPLIERS.map((row) => (
                  <tr key={row.label}>
                    <td className="px-4 py-2.5 text-slate-800">{row.label}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-slate-950 tabular-nums">{row.multiplier}× normal fee</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="mt-12 rounded-xl border border-slate-200 bg-slate-50 p-6 sm:flex sm:items-center sm:justify-between sm:gap-6">
        <div className="max-w-2xl">
          <h2 className="text-lg font-bold text-slate-950">
            Track every AOC-4, MGT-7, and DIR-3 KYC deadline automatically
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
            DocketsHQ gives Indian CS, CA, and legal firms compliance calendars, maker-checker QC gates, and Google Drive BYOS — free for 1 full year under the 26-firm pilot.
          </p>
        </div>
        <div className="mt-4 flex shrink-0 flex-wrap gap-3 sm:mt-0">
          <Link
            to="/tools/compliance-calendar"
            className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            FY 2026–27 Calendar
          </Link>
          <Link
            to="/solutions/company-secretaries"
            className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            See CS workflow
          </Link>
          <Link
            to="/signup"
            className="inline-flex items-center justify-center rounded-md bg-slate-950 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            Start free pilot
          </Link>
        </div>
      </section>
    </Section>
  );
};

export default McaLateFeeCalculatorPage;
