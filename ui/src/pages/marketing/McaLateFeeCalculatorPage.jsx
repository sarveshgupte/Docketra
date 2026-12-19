import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Copy, CopyCheck, Flame } from 'lucide-react';
import SeoHead from '../../components/common/SeoHead';
import ToolsShell from '../../components/marketing/ToolsShell';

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
    id: 'annual_combo',
    label: 'Annual Pair (AOC-4 + MGT-7 / 7A together)',
    rule: 'Flat ₹200/day combined (₹100/day per form, uncapped)',
    formsCount: 2,
  },
  {
    id: 'annual',
    label: 'Single Annual (AOC-4 or MGT-7/7A)',
    rule: 'Flat ₹100 per day of delay per form (uncapped)',
    formsCount: 1,
  },
  {
    id: 'event',
    label: 'Event-Based Forms (DIR-12, INC-22, MGT-14, PAS-3, ADT-1, DPT-3)',
    rule: '2× to 12× normal fee multiplier based on delay slab',
    formsCount: 1,
  },
  {
    id: 'dir3kyc',
    label: 'Director KYC (DIR-3 KYC / Web)',
    rule: 'Flat ₹5,000 penalty per director after due date',
    formsCount: 1,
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
  name: 'MCA / ROC Late-Fee Checker (Batch & Combo)',
  url: 'https://docketshq.com/tools/mca-late-fee-calculator',
  applicationCategory: 'FinanceApplication',
  operatingSystem: 'Web',
  description: 'Free MCA V3 late-fee estimator for Indian CS & CA firms: calculate AOC-4 + MGT-7 combo exposure, batch client groups, event-based 2×–12× slabs, and DIR-3 KYC penalties.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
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

export const calculateMcaLateFee = ({ formType, capitalSlabId, dueDate, filingDate, entityCount = 1 }) => {
  const safeCount = Math.max(1, Math.min(500, Number(entityCount) || 1));
  const daysDelayed = getDaysDelayed(dueDate, filingDate);
  const slab = CAPITAL_SLABS.find((item) => item.id === capitalSlabId) || CAPITAL_SLABS[1];

  if (formType === 'dir3kyc') {
    const unitAdditional = daysDelayed > 0 ? 5000 : 0;
    return {
      normalFee: 0,
      additionalFee: unitAdditional * safeCount,
      totalFee: unitAdditional * safeCount,
      unitTotal: unitAdditional,
      dailyBurnRate: 0,
      activeMultiplier: null,
      daysDelayed,
      entityCount: safeCount,
      slabLabel: daysDelayed > 0 ? 'Flat ₹5,000 penalty / director' : 'Filed on time',
    };
  }

  const formsCount = formType === 'annual_combo' ? 2 : 1;
  const unitNormal = slab.fee * formsCount;

  if (daysDelayed === 0) {
    return {
      normalFee: unitNormal * safeCount,
      additionalFee: 0,
      totalFee: unitNormal * safeCount,
      unitTotal: unitNormal,
      dailyBurnRate: 0,
      activeMultiplier: null,
      daysDelayed: 0,
      entityCount: safeCount,
      slabLabel: 'Filed on time',
    };
  }

  if (formType === 'annual' || formType === 'annual_combo') {
    const perDayPerEntity = 100 * formsCount;
    const unitAdditional = daysDelayed * perDayPerEntity;
    return {
      normalFee: unitNormal * safeCount,
      additionalFee: unitAdditional * safeCount,
      totalFee: (unitNormal + unitAdditional) * safeCount,
      unitTotal: unitNormal + unitAdditional,
      dailyBurnRate: perDayPerEntity * safeCount,
      activeMultiplier: null,
      daysDelayed,
      entityCount: safeCount,
      slabLabel: `₹${perDayPerEntity}/day × ${daysDelayed} day${daysDelayed === 1 ? '' : 's'} (uncapped)`,
    };
  }

  const tier = EVENT_MULTIPLIERS.find((row) => daysDelayed <= row.maxDays) || EVENT_MULTIPLIERS[EVENT_MULTIPLIERS.length - 1];
  const unitAdditional = unitNormal * tier.multiplier;
  return {
    normalFee: unitNormal * safeCount,
    additionalFee: unitAdditional * safeCount,
    totalFee: (unitNormal + unitAdditional) * safeCount,
    unitTotal: unitNormal + unitAdditional,
    dailyBurnRate: 0,
    activeMultiplier: tier.multiplier,
    daysDelayed,
    entityCount: safeCount,
    slabLabel: `${tier.multiplier}× normal fee (${tier.label})`,
  };
};

const formatInr = (amount) => new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
}).format(amount);

const getTodayIso = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const McaLateFeeCalculatorPage = () => {
  const [formType, setFormType] = useState('annual_combo');
  const [capitalSlabId, setCapitalSlabId] = useState('1l_5l');
  const [dueDate, setDueDate] = useState('2026-10-29');
  const [filingDate, setFilingDate] = useState('2026-11-28');
  const [entityCount, setEntityCount] = useState(1);
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  const result = useMemo(
    () => calculateMcaLateFee({ formType, capitalSlabId, dueDate, filingDate, entityCount }),
    [formType, capitalSlabId, dueDate, filingDate, entityCount],
  );

  const selectedForm = FORM_TYPES.find((item) => item.id === formType) || FORM_TYPES[0];
  const selectedCapital = CAPITAL_SLABS.find((item) => item.id === capitalSlabId) || CAPITAL_SLABS[1];
  const hasInvalidOrder = parseUtcDate(dueDate) !== null
    && parseUtcDate(filingDate) !== null
    && parseUtcDate(filingDate) < parseUtcDate(dueDate);

  const handleCopy = async () => {
    const unitWord = formType === 'dir3kyc' ? 'director' : 'company';
    const summary = [
      `*MCA Late-Fee Estimate* — ${selectedForm.label}`,
      formType === 'dir3kyc' ? null : `Authorized capital: ${selectedCapital.label}`,
      `Due: ${dueDate} | Filing: ${filingDate} (${result.daysDelayed} day${result.daysDelayed === 1 ? '' : 's'} late)`,
      result.entityCount > 1 ? `Batch size: ${result.entityCount} ${unitWord}${result.entityCount === 1 ? '' : 's'} (${formatInr(result.unitTotal)} each)` : null,
      `Normal fee: ${formatInr(result.normalFee)}`,
      `Additional fee: ${formatInr(result.additionalFee)} (${result.slabLabel})`,
      `*Estimated total: ${formatInr(result.totalFee)}*`,
      result.dailyBurnRate > 0 ? `Delay exposure grows by ${formatInr(result.dailyBurnRate)}/day until filed.` : null,
      'Indicative estimate — verify final challan on MCA V3.',
    ].filter(Boolean).join('\n');

    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setStatusMessage('Copied WhatsApp and email estimate to clipboard.');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
      setStatusMessage('Clipboard access blocked. Select and copy the fee breakdown manually.');
    }
  };

  return (
    <ToolsShell
      eyebrow="Free Tool · MCA V3 Rules"
      title="MCA / ROC Late-Fee"
      accentTitle="Checker."
      subtitle="Model AOC-4 + MGT-7 combined exposure, batch multiple companies or directors, and copy a clean WhatsApp-ready client fee note."
      trustNote="Companies (Registration Offices and Fees) Rules, 2014"
    >
      <SeoHead
        canonicalPath="/tools/mca-late-fee-calculator"
        title="MCA / ROC Late-Fee Checker (AOC-4 + MGT-7 Combo) | DocketsHQ"
        description="Free MCA late-fee estimator for Indian CS & CA firms: calculate AOC-4 + MGT-7 combo fees, batch client exposure, event-based 2x–12x slabs, and DIR-3 KYC penalties."
        jsonLd={TOOL_SCHEMA}
      />

      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start">
        <section aria-label="Filing inputs" className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="space-y-6">
            <div>
              <span className="block text-[14px] font-bold text-slate-950">
                Filing scenario
              </span>
              <div className="mt-2.5 grid gap-2 sm:grid-cols-2" role="group" aria-label="Select filing scenario">
                {FORM_TYPES.map((item) => {
                  const active = formType === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFormType(item.id)}
                      className={`rounded-lg border px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                        active
                          ? 'border-slate-950 bg-slate-950 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-slate-400 hover:bg-white'
                      }`}
                    >
                      <span className="block text-[13px] font-semibold leading-snug">{item.label}</span>
                      <span className={`mt-1 block text-[11px] leading-snug ${active ? 'text-amber-300' : 'text-slate-500'}`}>
                        {item.rule}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_160px]">
              {formType !== 'dir3kyc' ? (
                <div>
                  <label htmlFor="mca-capital-slab" className="block text-[14px] font-semibold text-slate-900">
                    Authorized (nominal) share capital
                  </label>
                  <select
                    id="mca-capital-slab"
                    value={capitalSlabId}
                    onChange={(e) => setCapitalSlabId(e.target.value)}
                    className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[16px] text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[14px]"
                  >
                    {CAPITAL_SLABS.map((slab) => (
                      <option key={slab.id} value={slab.id}>
                        {`${slab.label} (${formatInr(slab.fee)} / form)`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-slate-700">
                  DIR-3 KYC carries a flat <strong className="text-slate-950">₹5,000</strong> late penalty per director irrespective of company share capital.
                </div>
              )}

              <div>
                <label htmlFor="mca-entity-count" className="block text-[14px] font-semibold text-slate-900">
                  {formType === 'dir3kyc' ? 'Directors' : 'Companies'}
                </label>
                <input
                  id="mca-entity-count"
                  type="number"
                  min={1}
                  max={500}
                  inputMode="numeric"
                  value={entityCount}
                  onChange={(e) => setEntityCount(e.target.value)}
                  className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[16px] text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[14px]"
                />
              </div>
            </div>

            <div className="grid gap-5 sm:grid-cols-2">
              <div>
                <label htmlFor="mca-due-date" className="block text-[14px] font-semibold text-slate-900">
                  Statutory due date
                </label>
                <input
                  id="mca-due-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[16px] text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[14px]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="mca-filing-date" className="block text-[14px] font-semibold text-slate-900">
                    Actual / planned filing date
                  </label>
                  <button
                    type="button"
                    onClick={() => setFilingDate(getTodayIso())}
                    className="text-[12px] font-semibold text-amber-800 underline underline-offset-2 hover:text-amber-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    Set today
                  </button>
                </div>
                <input
                  id="mca-filing-date"
                  type="date"
                  value={filingDate}
                  onChange={(e) => setFilingDate(e.target.value)}
                  className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-[16px] text-slate-900 tabular-nums focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[14px]"
                />
              </div>
            </div>

            {hasInvalidOrder && (
              <p className="inline-flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[13px] font-medium text-emerald-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                Planned filing date is before the due date — delay is counted as 0 days (no additional fee).
              </p>
            )}
          </div>
        </section>

        <aside
          aria-live="polite"
          className="rounded-xl border border-slate-800 bg-[#0b1120] p-6 text-white sm:p-7"
        >
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-amber-300">
            Estimated MCA Fee Exposure
          </p>
          <p className="mt-2.5 text-[40px] font-extrabold leading-none tracking-[-0.02em] tabular-nums">
            {formatInr(result.totalFee)}
          </p>
          <p className="mt-2 text-[13px] leading-[1.5] text-slate-300 tabular-nums">
            {`${result.daysDelayed} day${result.daysDelayed === 1 ? '' : 's'} late · ${result.slabLabel}`}
          </p>

          {result.dailyBurnRate > 0 && (
            <div className="mt-4 flex items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[12px] font-semibold text-amber-200 tabular-nums">
              <Flame className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              {`Adding ${formatInr(result.dailyBurnRate)} every extra day unfiled`}
            </div>
          )}

          <dl className="mt-5 space-y-3 border-t border-slate-800 pt-5 text-[14px]">
            {result.entityCount > 1 && (
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-300">{`Per ${formType === 'dir3kyc' ? 'director' : 'company'}`}</dt>
                <dd className="font-semibold tabular-nums">{formatInr(result.unitTotal)}</dd>
              </div>
            )}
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
              className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:border-slate-500 hover:bg-slate-800 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120]"
            >
              {copied ? <CopyCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              {copied ? 'Copied client summary' : 'Copy WhatsApp / email note'}
            </button>
            <Link
              to="/signup"
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-amber-400 px-4 py-2.5 text-[14px] font-semibold text-slate-950 transition-colors hover:bg-amber-300 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120]"
            >
              Stop late fees — try pilot free
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          <p className="mt-4 text-[11px] leading-[1.55] text-slate-400">
            Indicative estimate only. Verify final challan on MCA V3; excludes adjudication penalties, stamp duty, OPC/Small Company concessions, LLP rules, and condonation fees.
          </p>
        </aside>
      </div>

      {/* Reference Tables with Active Slab Highlight */}
      <section className="mt-10 grid gap-6 lg:grid-cols-2" aria-labelledby="mca-reference-heading">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 id="mca-reference-heading" className="text-[16px] font-bold text-slate-950">
              Normal MCA E-Form Fee Slabs
            </h2>
            <p className="mt-1 text-[13px] text-slate-600">
              Standard filing fee per form based on authorized share capital.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-600">
                <tr>
                  <th className="px-5 py-2.5">Authorized Share Capital</th>
                  <th className="px-5 py-2.5 text-right">Normal Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {CAPITAL_SLABS.map((slab) => {
                  const isActive = formType !== 'dir3kyc' && slab.id === capitalSlabId;
                  return (
                    <tr key={slab.id} className={isActive ? 'bg-amber-50/80' : ''}>
                      <td className="px-5 py-3 text-slate-900">
                        <span className="inline-flex items-center gap-2 font-medium">
                          {isActive && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />}
                          {slab.label}
                          {isActive && <span className="rounded-sm border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-900">Selected</span>}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right font-semibold text-slate-950 tabular-nums">{formatInr(slab.fee)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-[16px] font-bold text-slate-950">
              Event-Based Additional Fee Multipliers
            </h2>
            <p className="mt-1 text-[13px] text-slate-600">
              Non-annual forms scale 2×–12×; annual forms accrue flat ₹100/day uncapped.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-600">
                <tr>
                  <th className="px-5 py-2.5">Delay Period</th>
                  <th className="px-5 py-2.5 text-right">Additional Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {EVENT_MULTIPLIERS.map((row) => {
                  const isActive = formType === 'event' && result.activeMultiplier === row.multiplier;
                  return (
                    <tr key={row.label} className={isActive ? 'bg-amber-50/80' : ''}>
                      <td className="px-5 py-3 text-slate-900">
                        <span className="inline-flex items-center gap-2 font-medium">
                          {isActive && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />}
                          {row.label}
                          {isActive && <span className="rounded-sm border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-900">Active slab</span>}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right font-semibold text-slate-950 tabular-nums">{`${row.multiplier}× normal fee`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </ToolsShell>
  );
};

export default McaLateFeeCalculatorPage;
