import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Check, Clock, Copy, MessageSquareText } from 'lucide-react';
import SeoHead from '../../components/common/SeoHead';
import ToolsShell from '../../components/marketing/ToolsShell';

const SAMPLE_DATE_KEY = '2026-12-19';

const PRACTICE_SAMPLES = {
  cs: {
    id: 'cs',
    label: 'Company Secretary (PCS)',
    defaultFirm: 'Mehta & Associates PCS',
    scopes: {
      FIRM: {
        metrics: {
          activeTeamMembers: 5,
          totalTeamMembers: 6,
          docketsMoved: 14,
          totalActivityEvents: 27,
          awaitingCheckerReview: 4,
          dueWithin3DaysCount: 2,
          returnedMultipleTimesCount: 1,
        },
        executiveSummary:
          'Five of six team members logged updates across 14 corporate dockets today, clearing two board-meeting packs and moving three MCA V3 filings into partner QC. Two statutory deadlines fall within 3 days and one PAS-3 attachment returned twice needs quick partner review before tomorrow morning.',
        attentionHighlights: [
          'AOC-4 XBRL (Zenith Logistics Pvt Ltd) due in 2 days — awaiting signed balance sheet from client.',
          'PAS-3 share allotment (Vayu Renewable Energy) returned 2x in QC — valuation report date mismatch.',
          'DIR-12 (Bright Foods LLP) queued for partner sign-off since 11:30 AM IST.',
        ],
        activeUsers: [
          { name: 'Priya Nair', xID: 'X104218', readableSummary: 'Drafted AOC-4 & MGT-7A packs for 3 clients and uploaded board minutes to Drive.' },
          { name: 'Rohan Joshi', xID: 'X104224', readableSummary: 'Cleared 2 maker checklists and requested revised DSC confirmation for Kaveri Exports.' },
          { name: 'Sneha Kulkarni', xID: 'X104231', readableSummary: 'Completed DIR-3 KYC follow-ups for 5 directors and moved MSME-1 draft to checker queue.' },
          { name: 'Amit Deshmukh', xID: 'X104239', readableSummary: 'Filed SH-7 SRN receipt and updated statutory register for Orion Textiles.' },
          { name: 'Neha Kapoor', xID: 'X104242', readableSummary: 'Reviewed PAS-3 annexures and flagged missing Form MGT-14 reference.' },
        ],
        zeroActivityUsers: [{ name: 'Karan Shah' }],
      },
      DIRECT: {
        metrics: {
          activeTeamMembers: 3,
          totalTeamMembers: 3,
          docketsMoved: 8,
          totalActivityEvents: 15,
          awaitingCheckerReview: 2,
          dueWithin3DaysCount: 1,
          returnedMultipleTimesCount: 1,
        },
        executiveSummary:
          'All three direct reports logged docket activity today, closing 8 client handoffs with 2 filings ready for your sign-off. Prioritize the PAS-3 attachment returned twice and tomorrow’s AOC-4 client chase.',
        attentionHighlights: [
          'AOC-4 XBRL (Zenith Logistics Pvt Ltd) due in 2 days — awaiting signed balance sheet.',
          'PAS-3 share allotment (Vayu Renewable Energy) returned 2x in QC — valuation report date mismatch.',
        ],
        activeUsers: [
          { name: 'Priya Nair', xID: 'X104218', readableSummary: 'Drafted AOC-4 & MGT-7A packs for 3 clients and uploaded board minutes to Drive.' },
          { name: 'Rohan Joshi', xID: 'X104224', readableSummary: 'Cleared 2 maker checklists and requested revised DSC confirmation for Kaveri Exports.' },
          { name: 'Sneha Kulkarni', xID: 'X104231', readableSummary: 'Completed DIR-3 KYC follow-ups for 5 directors and moved MSME-1 draft to checker queue.' },
        ],
        zeroActivityUsers: [],
      },
    },
  },
  ca: {
    id: 'ca',
    label: 'Chartered Accountant (CA)',
    defaultFirm: 'Kulkarni Shah & Co.',
    scopes: {
      FIRM: {
        metrics: {
          activeTeamMembers: 6,
          totalTeamMembers: 7,
          docketsMoved: 19,
          totalActivityEvents: 38,
          awaitingCheckerReview: 5,
          dueWithin3DaysCount: 3,
          returnedMultipleTimesCount: 1,
        },
        executiveSummary:
          'Six of seven team members updated 19 active GST, TDS, and audit dockets today. Monthly GSTR-3B reconciliation is nearly complete, while three filings fall due within 72 hours and one Form 3CD working paper needs partner resolution.',
        attentionHighlights: [
          'GSTR-3B (Nov 2026) due tomorrow — 3 clients still have ITC mismatch notes open.',
          'GSTR-9C reconciliation (Shakti Pharma) returned 2x — HSN table discrepancy flagged.',
          '5 tax audit checklists waiting in partner review queue.',
        ],
        activeUsers: [
          { name: 'Ananya Verma', xID: 'X201104', readableSummary: 'Reconciled GSTR-2B vs books for 6 monthly clients and escalated 3 vendor mismatches.' },
          { name: 'Siddharth Rao', xID: 'X201119', readableSummary: 'Finalized TDS 26Q draft working papers and verified challan BSR codes.' },
          { name: 'Meera Iyer', xID: 'X201122', readableSummary: 'Prepared GSTR-9 draft for Orion Textiles and sent client drop link for signed financials.' },
          { name: 'Vikram Patel', xID: 'X201135', readableSummary: 'Cleared 4 maker queries on advance tax computation sheets.' },
          { name: 'Divya Menon', xID: 'X201140', readableSummary: 'Updated audit sampling sheet and logged management representation request.' },
          { name: 'Arjun Mehta', xID: 'X201148', readableSummary: 'Closed bank confirmation checklist for Acme Tech Pvt Ltd.' },
        ],
        zeroActivityUsers: [{ name: 'Harsh Gupta' }],
      },
      DIRECT: {
        metrics: {
          activeTeamMembers: 3,
          totalTeamMembers: 3,
          docketsMoved: 10,
          totalActivityEvents: 19,
          awaitingCheckerReview: 2,
          dueWithin3DaysCount: 2,
          returnedMultipleTimesCount: 0,
        },
        executiveSummary:
          'Your GST & TDS pod completed 10 docket transitions today with zero repeat returns. Two GSTR-3B clients need final vendor confirmation before tomorrow’s cutoff.',
        attentionHighlights: [
          'GSTR-3B (Nov 2026) due tomorrow — 2 assigned clients awaiting ITC sign-off.',
          'TDS 26Q working paper ready for quick checker approval.',
        ],
        activeUsers: [
          { name: 'Ananya Verma', xID: 'X201104', readableSummary: 'Reconciled GSTR-2B vs books for 6 monthly clients and escalated 3 vendor mismatches.' },
          { name: 'Siddharth Rao', xID: 'X201119', readableSummary: 'Finalized TDS 26Q draft working papers and verified challan BSR codes.' },
          { name: 'Meera Iyer', xID: 'X201122', readableSummary: 'Prepared GSTR-9 draft for Orion Textiles and sent client drop link for signed financials.' },
        ],
        zeroActivityUsers: [],
      },
    },
  },
  legal: {
    id: 'legal',
    label: 'Corporate Legal',
    defaultFirm: 'Deshmukh Legal Advisory',
    scopes: {
      FIRM: {
        metrics: {
          activeTeamMembers: 4,
          totalTeamMembers: 4,
          docketsMoved: 9,
          totalActivityEvents: 18,
          awaitingCheckerReview: 3,
          dueWithin3DaysCount: 1,
          returnedMultipleTimesCount: 1,
        },
        executiveSummary:
          'Full team engagement across 9 contract and compliance dockets today. Three redlines await senior counsel sign-off, and one NDA reply window closes within 48 hours.',
        attentionHighlights: [
          'Series A SHA redline (Apex Bio-Tech) due in 2 days — pending investor counsel comments.',
          'Master Services Agreement (Zenith Logistics) returned 2x — indemnity cap clause pending partner call.',
          '3 contract dockets waiting in final approval queue.',
        ],
        activeUsers: [
          { name: 'Kavita Rao', xID: 'X305011', readableSummary: 'Completed clause-by-clause review of two vendor MSAs and tagged indemnity risk.' },
          { name: 'Nikhil Jain', xID: 'X305019', readableSummary: 'Filed board-resolution annexures into client Drive vault and updated subsidiary register.' },
          { name: 'Tanvi Kulkarni', xID: 'X305024', readableSummary: 'Drafted legal notice response and queued it for senior counsel QC.' },
          { name: 'Aarav Singh', xID: 'X305031', readableSummary: 'Tracked hearing notes for NCLT matter and logged follow-up tasks.' },
        ],
        zeroActivityUsers: [],
      },
      DIRECT: {
        metrics: {
          activeTeamMembers: 2,
          totalTeamMembers: 2,
          docketsMoved: 5,
          totalActivityEvents: 10,
          awaitingCheckerReview: 1,
          dueWithin3DaysCount: 1,
          returnedMultipleTimesCount: 0,
        },
        executiveSummary:
          'Both associates reporting to you closed 5 contract handoffs today. One MSA redline sits in your review queue for tomorrow morning.',
        attentionHighlights: [
          'Series A SHA redline (Apex Bio-Tech) due in 2 days — pending investor counsel comments.',
        ],
        activeUsers: [
          { name: 'Kavita Rao', xID: 'X305011', readableSummary: 'Completed clause-by-clause review of two vendor MSAs and tagged indemnity risk.' },
          { name: 'Nikhil Jain', xID: 'X305019', readableSummary: 'Filed board-resolution annexures into client Drive vault and updated subsidiary register.' },
        ],
        zeroActivityUsers: [],
      },
    },
  },
};

const formatDigestForWhatsapp = (digest, firmName, scope) => {
  const safeFirm = String(firmName || '').trim() || 'DocketsHQ';
  const metrics = digest?.metrics || {};
  const lines = [
    `*${safeFirm} — EOD Digest (${SAMPLE_DATE_KEY})*`,
    scope === 'FIRM' ? '_Scope: Entire Firm_' : '_Scope: Direct Reports_',
    '',
    `*Team Active:* ${metrics.activeTeamMembers ?? 0}/${metrics.totalTeamMembers ?? 0}`,
    `*Dockets Moved:* ${metrics.docketsMoved ?? 0} (${metrics.totalActivityEvents ?? 0} updates)`,
    `*Awaiting Checker:* ${metrics.awaitingCheckerReview ?? 0}`,
    `*Due <= 3 Days:* ${metrics.dueWithin3DaysCount ?? 0} | *Returned 2+x:* ${metrics.returnedMultipleTimesCount ?? 0}`,
    '',
    '*Summary*',
    digest.executiveSummary,
  ];

  if (digest.attentionHighlights?.length) {
    lines.push('', '*Needs Attention*');
    digest.attentionHighlights.forEach((item) => lines.push(`- ${item}`));
  }

  if (digest.activeUsers?.length) {
    lines.push('', '*Team Activity*');
    digest.activeUsers.forEach((user) => {
      lines.push(`*${user.name}* (${user.xID}): ${user.readableSummary}`);
    });
  }

  if (digest.zeroActivityUsers?.length) {
    lines.push(
      '',
      `*No Docket Updates Logged Today (${digest.zeroActivityUsers.length})*: ${digest.zeroActivityUsers.map((u) => u.name).join(', ')}`,
    );
  }

  return lines.join('\n');
};

const TOOL_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'WhatsApp EOD Digest Preview for CS, CA & Legal Firms',
  url: 'https://docketshq.com/tools/eod-digest-preview',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description: 'Preview and copy the exact 7:00 PM IST WhatsApp EOD Manager Digest format generated by DocketsHQ for Indian CS, CA, and legal firms.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
};

export const EodDigestPreviewPage = () => {
  const [practiceId, setPracticeId] = useState('cs');
  const [scope, setScope] = useState('FIRM');
  const [firmName, setFirmName] = useState(PRACTICE_SAMPLES.cs.defaultFirm);
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  const activePractice = PRACTICE_SAMPLES[practiceId] || PRACTICE_SAMPLES.cs;
  const activeDigest = activePractice.scopes[scope] || activePractice.scopes.FIRM;

  const whatsappText = useMemo(
    () => formatDigestForWhatsapp(activeDigest, firmName, scope),
    [activeDigest, firmName, scope],
  );

  const handlePracticeChange = (nextId) => {
    setPracticeId(nextId);
    setFirmName(PRACTICE_SAMPLES[nextId].defaultFirm);
    setCopied(false);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(whatsappText);
      setCopied(true);
      setStatusMessage('Copied sample WhatsApp EOD digest to clipboard.');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
      setStatusMessage('Clipboard access blocked. Select the message preview and copy manually.');
    }
  };

  const kpis = [
    {
      label: 'Active Team Today',
      value: `${activeDigest.metrics.activeTeamMembers} / ${activeDigest.metrics.totalTeamMembers}`,
    },
    {
      label: 'Dockets Moved',
      value: String(activeDigest.metrics.docketsMoved),
    },
    {
      label: 'Awaiting Checker',
      value: String(activeDigest.metrics.awaitingCheckerReview),
    },
    {
      label: 'Due ≤ 3d / Returned 2+×',
      value: `${activeDigest.metrics.dueWithin3DaysCount} / ${activeDigest.metrics.returnedMultipleTimesCount}`,
    },
  ];

  return (
    <ToolsShell
      eyebrow="Live Format Preview · 7:00 PM IST"
      title="WhatsApp EOD Digest"
      accentTitle="Preview."
      subtitle="See the exact automated evening brief managing partners receive from DocketsHQ — customize it with your firm name and copy a sample straight into your partner WhatsApp group."
      trustNote="Exact output format used inside DocketsHQ · Sample data only"
    >
      <SeoHead
        canonicalPath="/tools/eod-digest-preview"
        title="WhatsApp EOD Digest Preview for CS, CA & Legal Firms | DocketsHQ"
        description="Preview the exact 7:00 PM IST WhatsApp EOD Manager Digest format DocketsHQ sends to Indian CS, CA, and legal firm partners. Customize and copy a sample."
        jsonLd={TOOL_SCHEMA}
      />

      <div role="status" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {/* Controls Bar */}
      <section aria-label="Customize preview" className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto_260px] lg:items-end">
          <div>
            <span className="block text-[12px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              Practice type
            </span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Select practice type">
              {Object.values(PRACTICE_SAMPLES).map((item) => {
                const active = practiceId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handlePracticeChange(item.id)}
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
            </div>
          </div>

          <div>
            <span className="block text-[12px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              Manager scope
            </span>
            <div className="mt-2 inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Select digest scope">
              {[
                { id: 'FIRM', label: 'Entire Firm' },
                { id: 'DIRECT', label: 'Direct Reports' },
              ].map((option) => {
                const active = scope === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setScope(option.id)}
                    className={`rounded-sm px-3 py-1.5 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                      active ? 'bg-slate-950 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="eod-firm-name" className="block text-[12px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              Your firm name
            </label>
            <input
              id="eod-firm-name"
              type="text"
              value={firmName}
              onChange={(e) => setFirmName(e.target.value)}
              placeholder="e.g. Sharma & Associates"
              className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 sm:text-[14px]"
            />
          </div>
        </div>
      </section>

      {/* Main Split: In-App Snapshot vs WhatsApp Formatted Message */}
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_420px] lg:items-start">
        <section aria-label="In-app dashboard snapshot" className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {kpis.map((item) => (
              <div key={item.label} className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
                <p className="text-[11px] font-medium text-slate-600">{item.label}</p>
                <p className="mt-1 text-[22px] font-extrabold leading-tight text-slate-950 tabular-nums">
                  {item.value}
                </p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[16px] font-bold text-slate-950">
                {`Executive Summary (${SAMPLE_DATE_KEY} IST)`}
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-sm border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700">
                <Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                Auto-sent at 7:00 PM IST
              </span>
            </div>
            <p className="mt-3 text-[14px] leading-[1.6] text-slate-700">
              {activeDigest.executiveSummary}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="flex items-center gap-2 text-[16px] font-bold text-slate-950">
              <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />
              Needs Your Attention
            </h2>
            <ul className="mt-3 space-y-2 text-[14px] leading-[1.55] text-slate-800">
              {activeDigest.attentionHighlights.map((item) => (
                <li key={item} className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5">
                  {item}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-[16px] font-bold text-slate-950">Team Activity</h2>
            <ul className="mt-3 divide-y divide-slate-200 text-[13px]">
              {activeDigest.activeUsers.map((user) => (
                <li key={user.xID} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold text-slate-950">{user.name}</span>
                    <span className="font-mono text-[11px] text-slate-500">{user.xID}</span>
                  </div>
                  <p className="mt-0.5 leading-[1.55] text-slate-600">{user.readableSummary}</p>
                </li>
              ))}
            </ul>
            {activeDigest.zeroActivityUsers.length > 0 && (
              <p className="mt-4 border-t border-slate-200 pt-3 text-[12px] text-slate-600">
                {`No docket updates logged today: ${activeDigest.zeroActivityUsers.map((u) => u.name).join(', ')}`}
              </p>
            )}
          </div>
        </section>

        {/* Right: Copy-ready WhatsApp Format Preview */}
        <aside aria-label="WhatsApp formatted message" className="rounded-xl border border-slate-800 bg-[#0b1120] p-6 text-white">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageSquareText className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-emerald-300">
                WhatsApp Markdown Output
              </span>
            </div>
            <span className="text-[11px] text-slate-400">19:00 IST</span>
          </div>

          <pre className="mt-4 max-h-[460px] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-700 bg-slate-900/90 p-4 font-sans text-[13px] leading-[1.55] text-slate-100 [overscroll-behavior:contain]">
            {whatsappText}
          </pre>

          <div className="mt-5 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-amber-400 px-4 py-2.5 text-[14px] font-semibold text-slate-950 transition-colors hover:bg-amber-300 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120]"
            >
              {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              {copied ? 'Copied for WhatsApp' : 'Copy for WhatsApp'}
            </button>
            <Link
              to="/signup"
              className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:border-slate-500 hover:bg-slate-800 enabled:active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120]"
            >
              Get real 7 PM digests free
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>

          <p className="mt-4 text-[11px] leading-[1.55] text-slate-400">
            Sample data shown above. In DocketsHQ, exact counts come straight from your firm’s live audit logs and fall back deterministically if AI narrative is unavailable.
          </p>
        </aside>
      </div>
    </ToolsShell>
  );
};

export default EodDigestPreviewPage;
