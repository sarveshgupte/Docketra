import React from 'react';
import { Link } from 'react-router-dom';
import { Section } from '../../components/layout/Section';
import SeoHead from '../../components/common/SeoHead';

const FEATURE_GROUPS = [
  {
    id: 'intake-memory',
    eyebrow: '01 · Intake & Memory',
    heading: 'Capture client work cleanly and keep permanent entity memory',
    summary: 'Replace scattered email attachments and WhatsApp threads with structured client dossiers bound to your firm’s storage.',
    items: [
      {
        title: 'Persistent Client Dossiers',
        description: 'Every resolution, challan, SRN, KYC record, and partner note stays indexed to the client entity — surviving staff and article clerk rotation.',
      },
      {
        title: '1-Click Client Drop Links',
        description: 'Share secure upload links tied directly to docket checklists so clients submit required files without creating a portal account.',
      },
      {
        title: 'WhatsApp Forwarding Bridge',
        description: 'Clients still text files on WhatsApp? Forward or drop media straight into the active docket with automatic Google Drive filing.',
      },
    ],
  },
  {
    id: 'execution-compliance',
    eyebrow: '02 · Statutory Execution',
    heading: 'Standardize recurring MCA, ROC, GST, and tax workflows',
    summary: 'Move work from intake to completion through predictable checklists, team workbaskets, and deadline-aware queues.',
    items: [
      {
        title: 'MCA, ROC & Tax Compliance Calendar',
        description: 'Track statutory due dates across clients with escalating countdown alerts to prevent late fees on filings such as AOC-4, MGT-7, DIR-3 KYC, and Form 3CD.',
      },
      {
        title: 'Ready-Made Statutory Blueprints',
        description: 'Launch standardized checklists from Day 1 so junior staff and trainees know every required document and step before submission.',
      },
      {
        title: 'SLA-Aware Workbaskets & Routing',
        description: 'Route dockets across teams, monitor pending client dependencies, and see queue bottlenecks with working-day SLA tracking.',
      },
    ],
  },
  {
    id: 'review-oversight',
    eyebrow: '03 · Review & Oversight',
    heading: 'Catch issues early before a filing reaches the portal',
    summary: 'Combine structured partner sign-offs with automated pre-checks and daily team summaries.',
    items: [
      {
        title: 'Maker-Checker QC Review Gates',
        description: 'Enforce trainee-prepare and partner-sign-off workflows with clear revision notes and timestamped quality-control approvals.',
      },
      {
        title: 'AI Document Pre-Check',
        description: 'Run asynchronous zero-disk verification on client uploads against legal name, PAN/CIN, and checklist requirements, with a 1-click re-upload note when flagged.',
      },
      {
        title: 'EOD Manager Digest & Hierarchy',
        description: 'Deliver exact daily activity counts plus readable summaries to each manager for their direct reports, with WhatsApp-ready formatting.',
      },
    ],
  },
  {
    id: 'security-custody',
    eyebrow: '04 · Custody & Auditability',
    heading: 'Keep 100% file ownership inside your firm’s own Google Drive',
    summary: 'Built for professional confidentiality, peer-review accountability, and zero vendor lock-in.',
    items: [
      {
        title: 'Google Drive BYOS (drive.file Scope)',
        description: 'Files save directly into your firm’s private Google Drive folder. DocketsHQ cannot read, search, or access any pre-existing archives.',
      },
      {
        title: 'Trainee Laptop Shield',
        description: 'Restrict junior staff from downloading raw client files onto personal laptops while keeping authorized workflow execution fast.',
      },
      {
        title: 'Immutable Audit Trails & Tamper Guard',
        description: 'Every status change, upload, and approval is logged with timestamps and user IDs, while Folder Tamper Guard detects moved or trashed Drive folders.',
      },
    ],
  },
];

const RELATED_LINKS = [
  {
    to: '/solutions/company-secretaries',
    title: 'For Company Secretaries',
    desc: 'MCA V3 filings, DSC tracking, SS-1/SS-2 governance.',
  },
  {
    to: '/solutions/chartered-accountants',
    title: 'For Chartered Accountants',
    desc: 'Form 3CD, GSTR-9C, audits, and SQC-1 readiness.',
  },
  {
    to: '/solutions/corporate-legal-teams',
    title: 'For Corporate Legal Teams',
    desc: 'Matter intake, contract QC, and subsidiary compliance.',
  },
  {
    to: '/compare/docketshq-vs-excel-whatsapp',
    title: 'DocketsHQ vs Excel & WhatsApp',
    desc: 'Side-by-side comparison and migration checklist.',
  },
  {
    to: '/security',
    title: 'Security & BYOS Overview',
    desc: 'Zero-access Drive isolation and RBAC details.',
  },
  {
    to: '/pricing',
    title: 'Pilot Access & Plan Limits',
    desc: '26-firm 1-year unlimited pilot terms.',
  },
  {
    to: '/tools/mca-late-fee-calculator',
    title: 'Free MCA Late-Fee Calculator',
    desc: 'Estimate AOC-4, MGT-7, event-based, and DIR-3 KYC fees.',
  },
  {
    to: '/tools/compliance-calendar',
    title: 'FY 2026–27 Compliance Calendar',
    desc: 'Filter ROC, GST, TDS, and Income Tax due dates + .ics export.',
  },
];

export const FeaturesPage = () => (
  <Section>
    <SeoHead
      canonicalPath="/features"
      title="Platform Features | DocketsHQ - The Company Brain"
      description="Explore DocketsHQ features: client dossiers, MCA compliance calendars, AI document pre-check, EOD digests, QC review, and Google Drive BYOS."
    />

    <header className="mx-auto w-full max-w-3xl text-center">
      <p className="inline-flex items-center gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
        26-Firm Founding Pilot · 1 Year Free Unlimited Access
      </p>
      <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl lg:text-5xl [text-wrap:balance]">
        Operational discipline for Indian compliance, audit, and legal teams.
      </h1>
      <p className="mt-5 text-base leading-relaxed text-slate-600 sm:text-lg [text-wrap:pretty]">
        Everything your firm needs to capture client documents, execute statutory filings on time, enforce partner QC sign-offs, and keep complete data custody in your own Google Drive.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link
          to="/signup"
          className="inline-flex items-center justify-center rounded-md bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
        >
          Start 1-year free pilot
        </Link>
        <Link
          to="/security"
          className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
        >
          Review BYOS security
        </Link>
      </div>
    </header>

    <div className="mt-16 space-y-16">
      {FEATURE_GROUPS.map((group) => (
        <section
          key={group.id}
          id={group.id}
          className="border-t border-slate-200 pt-10"
          aria-labelledby={`${group.id}-heading`}
        >
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">
              {group.eyebrow}
            </p>
            <h2
              id={`${group.id}-heading`}
              className="mt-2 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl"
            >
              {group.heading}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600 sm:text-base">
              {group.summary}
            </p>
          </div>
          <div className="mt-8 grid gap-6 md:grid-cols-3">
            {group.items.map(({ title, description }) => (
              <article
                key={title}
                className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-6"
              >
                <h3 className="text-base font-bold text-slate-950">{title}</h3>
                <p className="mt-2.5 flex-1 text-sm leading-relaxed text-slate-600">
                  {description}
                </p>
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>

    <section
      className="mt-16 border-t border-slate-200 pt-10"
      aria-labelledby="explore-more-heading"
    >
      <h2 id="explore-more-heading" className="text-xl font-bold text-slate-950 sm:text-2xl">
        Explore DocketsHQ by workflow
      </h2>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {RELATED_LINKS.map((link) => (
          <Link
            key={link.to}
            to={link.to}
            className="group rounded-xl border border-slate-200 bg-slate-50/70 p-5 transition-colors hover:border-slate-300 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
          >
            <h3 className="text-sm font-bold text-slate-950 group-hover:text-amber-800">
              {link.title} →
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              {link.desc}
            </p>
          </Link>
        ))}
      </div>
    </section>

    <section className="mt-16 rounded-2xl border border-slate-200 bg-slate-950 px-6 py-10 text-center text-white sm:px-10">
      <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
        Ready to run your firm from one workspace?
      </h2>
      <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
        Join the 26-firm founding pilot with unlimited users, clients, and dockets free for 1 year — no credit card required and full Google Drive ownership.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Link
          to="/signup"
          className="inline-flex items-center justify-center rounded-md bg-amber-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
        >
          Create free workspace
        </Link>
        <Link
          to="/contact"
          className="inline-flex items-center justify-center rounded-md border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-100 transition-colors hover:border-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
        >
          Talk to us
        </Link>
      </div>
    </section>
  </Section>
);
