import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CalendarDays, Calculator, FileSpreadsheet, MessageSquareText, ShieldCheck } from 'lucide-react';
import PublicMarketingHeader from './PublicMarketingHeader';
import { MarketingFooter } from '../landing/LandingPageContent';
import Container from '../layout/Container';

const FREE_TOOLS = [
  {
    to: '/tools/client-tracker-cleaner',
    label: 'Client Tracker Cleaner',
    meta: 'Zero-upload CSV / Excel',
    Icon: FileSpreadsheet,
  },
  {
    to: '/tools/mca-late-fee-calculator',
    label: 'MCA Late-Fee Checker',
    meta: 'Combo & batch estimator',
    Icon: Calculator,
  },
  {
    to: '/tools/compliance-calendar',
    label: 'FY 2026–27 Calendar',
    meta: 'ROC, GST, TDS & .ics',
    Icon: CalendarDays,
  },
  {
    to: '/tools/eod-digest-preview',
    label: 'EOD Digest Preview',
    meta: 'Sample 7 PM WhatsApp',
    Icon: MessageSquareText,
  },
];

export const ToolsShell = ({
  eyebrow = 'Free Practice Utility',
  title,
  accentTitle,
  subtitle,
  trustNote = 'Runs 100% in your browser — no login, no server upload',
  children,
}) => {
  const { pathname } = useLocation();
  const normalizedPath = (pathname || '').replace(/\/+$/, '');

  return (
    <div className="min-h-screen w-full scroll-pt-20 bg-slate-50 text-slate-900 antialiased selection:bg-amber-500/25">
      <a
        href="#tool-workspace"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-slate-950 focus:px-4 focus:py-2 focus:text-[14px] focus:font-semibold focus:text-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400"
      >
        Skip to tool workspace
      </a>

      <PublicMarketingHeader />

      {/* Brand-matched compact dark editorial header */}
      <header className="border-b border-slate-800 bg-[#0b1120] text-white">
        <Container size="7xl" className="py-10 sm:py-12">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-3xl">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] font-medium">
                <span className="inline-flex items-center gap-1.5 rounded-sm border border-amber-400/35 bg-amber-400/10 px-2.5 py-1 font-mono font-semibold uppercase tracking-[0.06em] text-amber-300">
                  {eyebrow}
                </span>
                <span className="inline-flex items-center gap-1.5 text-slate-300">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  {trustNote}
                </span>
              </div>

              <h1 className="mt-4 text-[30px] font-extrabold leading-[1.12] tracking-[-0.02em] text-white sm:text-[40px] lg:text-[46px] [text-wrap:balance]">
                <span>{title}</span>
                {accentTitle && (
                  <span className="ml-2 inline font-display font-normal italic text-amber-300">
                    {accentTitle}
                  </span>
                )}
              </h1>

              <p className="mt-3 max-w-2xl text-[15px] leading-[1.6] text-slate-300 sm:text-[16px] [text-wrap:pretty]">
                {subtitle}
              </p>
            </div>
          </div>

          {/* Persistent Free Tools Switcher */}
          <nav
            aria-label="Free DocketsHQ tools"
            className="mt-8 flex flex-wrap gap-2 border-t border-slate-800 pt-5"
          >
            {FREE_TOOLS.map(({ to, label, meta, Icon }) => {
              const isActive = normalizedPath === to;
              return (
                <Link
                  key={to}
                  to={to}
                  aria-current={isActive ? 'page' : undefined}
                  className={`inline-flex items-center gap-2.5 rounded-md border px-3.5 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b1120] ${
                    isActive
                      ? 'border-amber-400 bg-amber-400/15 text-white'
                      : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${isActive ? 'text-amber-300' : 'text-slate-400'}`}
                    aria-hidden="true"
                  />
                  <span className="flex flex-col leading-tight">
                    <span className="text-[13px] font-semibold whitespace-nowrap">{label}</span>
                    <span className={`mt-0.5 text-[11px] whitespace-nowrap ${isActive ? 'text-amber-200/90' : 'text-slate-400'}`}>
                      {meta}
                    </span>
                  </span>
                </Link>
              );
            })}
          </nav>
        </Container>
      </header>

      <main id="tool-workspace" className="scroll-mt-24 py-10 sm:py-12">
        <Container size="7xl">{children}</Container>
      </main>

      <MarketingFooter />
    </div>
  );
};

export default ToolsShell;
