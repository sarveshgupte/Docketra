import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PlatformShell } from '../../components/platform/PlatformShell';
import { Card } from '../../components/common/Card';
import { Button } from '../../components/common/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { precedentBriefApi } from '../../api/precedentBrief.api';
import { extractErrorMessage } from '../../services/apiResponse';
import { ROUTES } from '../../constants/routes';
import { formatDateTime } from '../../utils/formatDateTime';
import { formatDocketId } from '../../utils/formatters';

const CATEGORY_FILTERS = ['ALL', 'MCA', 'SEBI', 'GST', 'Income Tax', 'General'];

const CATEGORY_STYLES = {
  MCA: 'border-blue-200 bg-blue-50 text-blue-800',
  SEBI: 'border-violet-200 bg-violet-50 text-violet-800',
  GST: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  'Income Tax': 'border-amber-200 bg-amber-50 text-amber-800',
  General: 'border-slate-200 bg-slate-100 text-slate-700',
};

export const PrecedentsPage = () => {
  const { firmSlug } = useParams();
  const [searchInput, setSearchInput] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [category, setCategory] = useState('ALL');
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState('');

  const loadPrecedents = useCallback(async (page = 1) => {
    setLoading(true);
    setError('');
    try {
      const response = await precedentBriefApi.list({
        q: appliedQuery,
        category,
        page,
        limit: 20,
      });
      setItems(Array.isArray(response?.data) ? response.data : []);
      if (response?.pagination) {
        setPagination(response.pagination);
      }
    } catch (err) {
      setError(extractErrorMessage(err) || 'Failed to load precedent briefs');
    } finally {
      setLoading(false);
    }
  }, [appliedQuery, category]);

  useEffect(() => {
    loadPrecedents(1);
  }, [loadPrecedents]);

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    setAppliedQuery(searchInput.trim());
  };

  return (
    <PlatformShell
      moduleLabel="Institutional Memory"
      title="Precedents"
      subtitle="Search approved docket briefs, checker lessons, and referenced Drive files before handling similar filings."
    >
      <div className="space-y-4">
        <Card className="border border-slate-200 bg-white p-4 shadow-none">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <form onSubmit={handleSearchSubmit} className="flex flex-1 items-center gap-2">
              <label htmlFor="precedents-search" className="sr-only">
                Search precedent briefs
              </label>
              <input
                id="precedents-search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by docket title, form, step, or checker remark..."
                className="w-full max-w-md rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
              <Button type="submit" variant="primary" size="sm">
                Search
              </Button>
              {(appliedQuery || searchInput) ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedQuery('');
                  }}
                >
                  Clear
                </Button>
              ) : null}
            </form>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by statutory category">
              {CATEGORY_FILTERS.map((cat) => {
                const active = category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(cat)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {cat === 'ALL' ? 'All Categories' : cat}
                  </button>
                );
              })}
            </div>
          </div>
        </Card>

        {loading ? (
          <div className="space-y-3" aria-busy="true">
            {[1, 2, 3].map((idx) => (
              <Card key={idx} className="border border-slate-200 bg-white p-5 shadow-none">
                <div className="h-4 w-1/3 animate-pulse rounded bg-slate-100" />
                <div className="mt-2 h-3 w-full animate-pulse rounded bg-slate-100" />
                <div className="mt-1.5 h-3 w-2/3 animate-pulse rounded bg-slate-100" />
              </Card>
            ))}
          </div>
        ) : error ? (
          <Card className="border border-red-200 bg-red-50 p-4 text-xs text-red-800 shadow-none">
            <p className="font-semibold">{error}</p>
            <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => loadPrecedents(pagination.page)}>
              Retry
            </Button>
          </Card>
        ) : items.length === 0 ? (
          <Card className="border border-slate-200 bg-white p-6 shadow-none">
            <EmptyState
              title="No matching precedent briefs"
              description={
                appliedQuery || category !== 'ALL'
                  ? 'Try clearing your keyword search or switching statutory category filters.'
                  : 'Precedent briefs are created automatically whenever a checker approves a docket.'
              }
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const itemKey = String(item._id || item.docketId);
              const isExpanded = expandedId === itemKey;
              const badgeStyle = CATEGORY_STYLES[item.category] || CATEGORY_STYLES.General;
              return (
                <Card key={itemKey} className="border border-slate-200 bg-white p-5 shadow-none">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${badgeStyle}`}>
                          {item.category || 'General'}
                        </span>
                        <Link
                          to={ROUTES.CASE_DETAIL(firmSlug, item.docketId)}
                          className="font-mono text-xs font-semibold text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                        >
                          {formatDocketId(item.caseNumber || item.docketId)}
                        </Link>
                        <span className="text-[11px] text-slate-500">
                          {item.createdAt ? formatDateTime(item.createdAt) : ''}
                        </span>
                      </div>
                      <h2 className="mt-1.5 text-sm font-semibold text-slate-900">{item.title}</h2>
                      <p className="mt-1 max-w-[75ch] text-xs leading-relaxed text-slate-700">{item.summary}</p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedId(isExpanded ? '' : itemKey)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                      >
                        {isExpanded ? 'Hide details' : 'View steps & files'}
                      </button>
                      <Link
                        to={ROUTES.CASE_DETAIL(firmSlug, item.docketId)}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                      >
                        Open Docket
                      </Link>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3">
                          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                            Execution Steps
                          </h3>
                          {Array.isArray(item.executionSteps) && item.executionSteps.length > 0 ? (
                            <ol className="list-decimal space-y-1 pl-4 text-xs text-slate-800">
                              {item.executionSteps.map((step, i) => (
                                <li key={`${i}-${step.slice(0, 20)}`}>{step}</li>
                              ))}
                            </ol>
                          ) : (
                            <p className="text-xs italic text-slate-500">None recorded.</p>
                          )}
                        </div>

                        <div className="rounded-md border border-amber-200 bg-amber-50/60 p-3">
                          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-900">
                            Checker Takeaways
                          </h3>
                          {Array.isArray(item.checkerLessons) && item.checkerLessons.length > 0 ? (
                            <ul className="list-disc space-y-1 pl-4 text-xs text-amber-950">
                              {item.checkerLessons.map((lesson, i) => (
                                <li key={`${i}-${lesson.slice(0, 20)}`}>{lesson}</li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-xs italic text-amber-900/70">None recorded.</p>
                          )}
                        </div>
                      </div>

                      {Array.isArray(item.keyDocuments) && item.keyDocuments.length > 0 ? (
                        <div>
                          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                            Key Google Drive Files
                          </h3>
                          <ul className="flex flex-wrap gap-2">
                            {item.keyDocuments.map((doc, i) => (
                              <li
                                key={`${doc.driveFileId || doc.name}-${i}`}
                                className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs"
                              >
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600">
                                  {doc.docType || 'File'}
                                </span>
                                <span className="font-medium text-slate-800">{doc.name}</span>
                                {doc.driveUrl ? (
                                  <a
                                    href={doc.driveUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-semibold text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
                                  >
                                    Open
                                  </a>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              );
            })}

            {pagination.pages > 1 ? (
              <div className="flex items-center justify-between pt-2 text-xs text-slate-600">
                <span>
                  Page {pagination.page} of {pagination.pages} ({pagination.total} briefs)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={pagination.page <= 1}
                    onClick={() => loadPrecedents(pagination.page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={pagination.page >= pagination.pages}
                    onClick={() => loadPrecedents(pagination.page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </PlatformShell>
  );
};

export default PrecedentsPage;
