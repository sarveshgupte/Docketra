import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileText,
  FolderSync,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { precedentsApi } from '../../api/precedents.api';
import { Card, CardContent, CardHeader } from '../common/Card';
import { Button } from '../common/Button';
import { Input } from '../common/Input';
import { Select } from '../common/Select';
import { Badge } from '../common/Badge';

const DOMAIN_OPTIONS = [
  { value: '', label: 'All Statutory Domains' },
  { value: 'Companies Act', label: 'Companies Act' },
  { value: 'SEBI', label: 'SEBI' },
  { value: 'GST', label: 'GST' },
  { value: 'Income Tax', label: 'Income Tax' },
  { value: 'FEMA', label: 'FEMA / RBI' },
  { value: 'IBC', label: 'IBC / Insolvency' },
  { value: 'Labour Law', label: 'Labour & Employment' },
  { value: 'General', label: 'General Corporate' },
];

const DOC_TYPE_OPTIONS = [
  { value: '', label: 'All Document Types' },
  { value: 'Precedent', label: 'Precedent Brief' },
  { value: 'Opinion', label: 'Legal / Tax Opinion' },
  { value: 'Notice Reply', label: 'Notice Reply' },
  { value: 'Board Resolution', label: 'Board Resolution' },
  { value: 'Judicial Order', label: 'Tribunal / Court Order' },
  { value: 'Policy', label: 'Compliance Policy' },
];

const STATUS_BADGE_MAP = {
  INDEXED: { variant: 'success', label: 'Indexed' },
  INDEXING: { variant: 'info', label: 'Indexing' },
  PENDING: { variant: 'warning', label: 'Queued' },
  FAILED: { variant: 'danger', label: 'Failed' },
};

const EMPTY_FORM_STATE = {
  mode: 'upload',
  driveFileId: '',
  title: '',
  statutoryDomain: 'Companies Act',
  docType: 'Precedent',
  fiscalYear: '',
  file: null,
};

export const PrecedentSearchPanel = ({ firmId, isAdmin = false }) => {
  const [vaultState, setVaultState] = useState({
    loading: true,
    error: null,
    settings: null,
    counts: { total: 0, PENDING: 0, INDEXING: 0, INDEXED: 0, FAILED: 0 },
    documents: [],
  });

  const [query, setQuery] = useState('');
  const [statutoryDomain, setStatutoryDomain] = useState('');
  const [docType, setDocType] = useState('');

  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const [searchResult, setSearchResult] = useState(null);

  const [syncing, setSyncing] = useState(false);
  const [bannerMessage, setBannerMessage] = useState(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_FORM_STATE);
  const [submittingDoc, setSubmittingDoc] = useState(false);
  const [busyDocId, setBusyDocId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const loadVaultStatus = useCallback(async () => {
    if (!firmId) return;
    setVaultState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const response = await precedentsApi.getStatus(firmId);
      const data = response?.data || {};
      setVaultState({
        loading: false,
        error: null,
        settings: data.settings || null,
        counts: data.counts || { total: 0, PENDING: 0, INDEXING: 0, INDEXED: 0, FAILED: 0 },
        documents: Array.isArray(data.documents) ? data.documents : [],
      });
    } catch (error) {
      setVaultState((prev) => ({
        ...prev,
        loading: false,
        error: error?.message || 'Unable to load Precedent Vault status',
      }));
    }
  }, [firmId]);

  useEffect(() => {
    loadVaultStatus();
  }, [loadVaultStatus]);

  const handleSearch = async (event) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSearchError('Enter at least 2 characters to search firm precedents.');
      return;
    }

    setSearching(true);
    setSearchError(null);
    try {
      const response = await precedentsApi.ask(firmId, {
        query: trimmed,
        statutoryDomain: statutoryDomain || undefined,
        docType: docType || undefined,
      });
      setSearchResult(response?.data || null);
    } catch (error) {
      setSearchError(error?.message || 'Precedent search failed. Please retry.');
    } finally {
      setSearching(false);
    }
  };

  const handleSyncFolder = async () => {
    setSyncing(true);
    setBannerMessage(null);
    try {
      const res = await precedentsApi.syncFolder(firmId);
      const d = res?.data || {};
      setBannerMessage({
        tone: 'success',
        text: `Folder sync scanned ${d.scannedFiles ?? 0} files (${d.enqueuedCount ?? 0} queued, ${d.removedCount ?? 0} removed).`,
      });
      await loadVaultStatus();
    } catch (error) {
      setBannerMessage({
        tone: 'error',
        text: error?.message || 'Could not sync Google Drive folder.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleAddDocument = async (event) => {
    event.preventDefault();
    setSubmittingDoc(true);
    setBannerMessage(null);
    try {
      if (addForm.mode === 'upload') {
        if (!addForm.file) {
          setBannerMessage({ tone: 'error', text: 'Select a PDF, Word, or text document to upload.' });
          setSubmittingDoc(false);
          return;
        }
        const formData = new FormData();
        formData.append('file', addForm.file);
        if (addForm.title.trim()) formData.append('title', addForm.title.trim());
        formData.append('statutoryDomain', addForm.statutoryDomain || 'General');
        formData.append('docType', addForm.docType || 'Precedent');
        if (addForm.fiscalYear.trim()) formData.append('fiscalYear', addForm.fiscalYear.trim());
        await precedentsApi.uploadDocument(firmId, formData);
      } else {
        if (!addForm.driveFileId.trim()) {
          setBannerMessage({ tone: 'error', text: 'Google Drive File ID is required.' });
          setSubmittingDoc(false);
          return;
        }
        await precedentsApi.addDriveDocument(firmId, {
          driveFileId: addForm.driveFileId.trim(),
          title: addForm.title.trim() || undefined,
          statutoryDomain: addForm.statutoryDomain || 'General',
          docType: addForm.docType || 'Precedent',
          fiscalYear: addForm.fiscalYear.trim() || undefined,
        });
      }

      setBannerMessage({
        tone: 'success',
        text: 'Precedent registered and queued for Gemini File Search indexing.',
      });
      setAddForm(EMPTY_FORM_STATE);
      setShowAddForm(false);
      await loadVaultStatus();
    } catch (error) {
      setBannerMessage({
        tone: 'error',
        text: error?.message || 'Failed to add precedent document.',
      });
    } finally {
      setSubmittingDoc(false);
    }
  };

  const handleReindex = async (documentId) => {
    setBusyDocId(documentId);
    setBannerMessage(null);
    try {
      await precedentsApi.reindexDocument(firmId, documentId);
      setBannerMessage({ tone: 'success', text: 'Re-indexing queued for precedent document.' });
      await loadVaultStatus();
    } catch (error) {
      setBannerMessage({ tone: 'error', text: error?.message || 'Failed to queue re-index.' });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleDelete = async (documentId) => {
    setBusyDocId(documentId);
    setBannerMessage(null);
    try {
      await precedentsApi.deleteDocument(firmId, documentId);
      setConfirmDeleteId(null);
      setBannerMessage({ tone: 'success', text: 'Precedent removed from search index and vault.' });
      await loadVaultStatus();
    } catch (error) {
      setBannerMessage({ tone: 'error', text: error?.message || 'Failed to delete precedent.' });
    } finally {
      setBusyDocId(null);
    }
  };

  const filteredDocuments = useMemo(() => {
    return vaultState.documents.filter((doc) => {
      if (statutoryDomain && doc.statutoryDomain !== statutoryDomain) return false;
      if (docType && doc.docType !== docType) return false;
      return true;
    });
  }, [vaultState.documents, statutoryDomain, docType]);

  return (
    <div className="space-y-4">
      {bannerMessage && (
        <div
          role={bannerMessage.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`flex items-center justify-between gap-3 rounded-[var(--dt-radius-card,6px)] border px-3 py-2 text-xs ${
            bannerMessage.tone === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {bannerMessage.tone === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">{bannerMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-xs font-medium underline underline-offset-2 shrink-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 rounded"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left/Main Column: Precedent Query + Grounded Answer & Citations */}
        <div className="lg:col-span-8 space-y-4">
          <Card>
            <CardHeader
              title="Citation-Backed Precedent Search"
              action={(
                <div className="flex items-center gap-2">
                  <Badge variant={vaultState.counts.INDEXED > 0 ? 'success' : 'neutral'} className="tabular-nums">
                    {vaultState.counts.INDEXED} Indexed
                  </Badge>
                  {vaultState.settings?.geminiFileSearchStoreId && (
                    <Badge variant="info">Isolated Tenant Store</Badge>
                  )}
                </div>
              )}
            />
            <CardContent className="space-y-4">
              <form onSubmit={handleSearch} className="space-y-3" aria-label="Search firm precedents">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Select
                    label="Statutory Domain"
                    name="statutoryDomain"
                    value={statutoryDomain}
                    onChange={(e) => setStatutoryDomain(e.target.value)}
                    options={DOMAIN_OPTIONS}
                  />
                  <Select
                    label="Document Type"
                    name="docType"
                    value={docType}
                    onChange={(e) => setDocType(e.target.value)}
                    options={DOC_TYPE_OPTIONS}
                  />
                </div>

                <div>
                  <label
                    htmlFor="precedent-search-query"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Ask across your firm&apos;s Google Drive precedents
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400"
                        aria-hidden="true"
                      />
                      <input
                        id="precedent-search-query"
                        name="query"
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="e.g., Prior reply strategy for Section 148A notice or MGT-7 late fee waiver precedent..."
                        className="w-full min-h-9 rounded-[var(--dt-radius-control,2px)] border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 hover:border-slate-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 focus-visible:border-slate-900"
                        disabled={searching}
                      />
                    </div>
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      disabled={searching}
                      className="sm:w-auto w-full shrink-0"
                    >
                      {searching ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          Searching…
                        </>
                      ) : (
                        <>
                          <Search className="h-3.5 w-3.5" aria-hidden="true" />
                          Search Vault
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </form>

              {searchError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--dt-radius-control,2px)] border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{searchError}</span>
                </div>
              )}

              <div aria-live="polite" className="space-y-4">
                {searching && (
                  <div className="space-y-2 rounded-[var(--dt-radius-card,6px)] border border-slate-200/80 bg-slate-50/70 p-4">
                    <div className="h-3 w-40 rounded bg-slate-200 animate-pulse" />
                    <div className="h-3 w-full rounded bg-slate-200 animate-pulse" />
                    <div className="h-3 w-5/6 rounded bg-slate-200 animate-pulse" />
                  </div>
                )}

                {!searching && !searchResult && (
                  <div className="rounded-[var(--dt-radius-card,6px)] border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center">
                    <BookOpen className="h-6 w-6 text-slate-400 mx-auto mb-2" aria-hidden="true" />
                    <p className="text-xs font-medium text-slate-800">
                      Query your firm&apos;s precedent briefs with source citations
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Answers are strictly grounded in documents synced from your firm&apos;s Google Drive and return direct links to every cited source.
                    </p>
                  </div>
                )}

                {!searching && searchResult && (
                  <div className="space-y-3">
                    <div
                      className={`rounded-[var(--dt-radius-card,6px)] border p-4 ${
                        searchResult.grounded
                          ? 'border-slate-200 bg-white'
                          : 'border-amber-200 bg-amber-50/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          {searchResult.grounded ? 'Grounded Answer' : 'No Matching Precedent Found'}
                        </span>
                        {searchResult.metadataFilterApplied && (
                          <Badge variant="neutral">Filter: {searchResult.metadataFilterApplied}</Badge>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-slate-800 whitespace-pre-line">
                        {searchResult.answer}
                      </p>
                      {!searchResult.grounded && (
                        <p className="mt-2 text-xs text-amber-900">
                          Try broadening the Statutory Domain or Document Type filters, or index additional files in your firm&apos;s Precedent Vault.
                        </p>
                      )}
                    </div>

                    {Array.isArray(searchResult.citations) && searchResult.citations.length > 0 && (
                      <section aria-label="Grounded Google Drive citations" className="space-y-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          Cited Google Drive Sources ({searchResult.citations.length})
                        </h3>
                        <ul className="space-y-2">
                          {searchResult.citations.map((citation, index) => (
                            <li
                              key={citation.precedentDocumentId || citation.driveFileId || index}
                              className="rounded-[var(--dt-radius-card,6px)] border border-slate-200 bg-white p-3 hover:border-slate-300 transition-colors"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-slate-900 text-[10px] font-semibold text-white tabular-nums">
                                      {index + 1}
                                    </span>
                                    <a
                                      href={citation.driveWebViewLink}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`Open ${citation.title} in Google Drive (opens in new tab)`}
                                      className="inline-flex items-center gap-1 text-xs font-semibold text-slate-900 hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 rounded"
                                    >
                                      <span className="truncate">{citation.title}</span>
                                      <ExternalLink className="h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
                                    </a>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant="neutral">{citation.statutoryDomain}</Badge>
                                    <Badge variant="neutral">{citation.docType}</Badge>
                                    {citation.fiscalYear && (
                                      <Badge variant="neutral" className="tabular-nums">
                                        {citation.fiscalYear}
                                      </Badge>
                                    )}
                                  </div>
                                </div>
                              </div>
                              {citation.excerpt && (
                                <p className="mt-2 text-xs text-slate-600 leading-relaxed border-l-2 border-slate-200 pl-2.5">
                                  {citation.excerpt}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Firm Precedent Vault & Sync Controls */}
        <div className="lg:col-span-4 space-y-4">
          <Card>
            <CardHeader
              title="Firm Precedent Vault"
              action={isAdmin ? (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setShowAddForm((prev) => !prev)}
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Add
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={handleSyncFolder}
                    disabled={syncing}
                  >
                    <FolderSync className={`h-3 w-3 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {syncing ? 'Syncing…' : 'Sync'}
                  </Button>
                </div>
              ) : null}
            />
            <CardContent className="space-y-3">
              {showAddForm && isAdmin && (
                <form
                  onSubmit={handleAddDocument}
                  className="space-y-2.5 rounded-[var(--dt-radius-card,6px)] border border-slate-200 bg-slate-50/70 p-3"
                >
                  <div className="flex items-center gap-1.5" role="group" aria-label="Add precedent source mode">
                    <button
                      type="button"
                      onClick={() => setAddForm((prev) => ({ ...prev, mode: 'upload' }))}
                      className={`flex-1 rounded-[var(--dt-radius-control,2px)] px-2 py-1 text-xs font-medium border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 ${
                        addForm.mode === 'upload'
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Upload className="h-3 w-3 inline-block mr-1" aria-hidden="true" />
                      Upload Brief
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddForm((prev) => ({ ...prev, mode: 'drive' }))}
                      className={`flex-1 rounded-[var(--dt-radius-control,2px)] px-2 py-1 text-xs font-medium border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 ${
                        addForm.mode === 'drive'
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <FileText className="h-3 w-3 inline-block mr-1" aria-hidden="true" />
                      Drive File ID
                    </button>
                  </div>

                  {addForm.mode === 'upload' ? (
                    <div>
                      <label htmlFor="precedent-file-input" className="block text-xs font-medium text-slate-700 mb-1">
                        Document File (PDF, DOCX, TXT)
                      </label>
                      <input
                        id="precedent-file-input"
                        type="file"
                        accept=".pdf,.doc,.docx,.txt,.md"
                        onChange={(e) => setAddForm((prev) => ({ ...prev, file: e.target.files?.[0] || null }))}
                        className="block w-full text-xs text-slate-700 file:mr-2 file:rounded-[var(--dt-radius-control,2px)] file:border file:border-slate-200 file:bg-white file:px-2 file:py-1 file:text-xs file:font-medium"
                      />
                    </div>
                  ) : (
                    <Input
                      label="Google Drive File ID"
                      required
                      value={addForm.driveFileId}
                      onChange={(e) => setAddForm((prev) => ({ ...prev, driveFileId: e.target.value }))}
                      placeholder="1aBcD..."
                    />
                  )}

                  <Input
                    label="Title (optional)"
                    value={addForm.title}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, title: e.target.value }))}
                    placeholder="Section 148A Reply Precedent"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Select
                      label="Domain"
                      value={addForm.statutoryDomain}
                      onChange={(e) => setAddForm((prev) => ({ ...prev, statutoryDomain: e.target.value }))}
                      options={DOMAIN_OPTIONS.filter((o) => o.value !== '')}
                    />
                    <Select
                      label="Doc Type"
                      value={addForm.docType}
                      onChange={(e) => setAddForm((prev) => ({ ...prev, docType: e.target.value }))}
                      options={DOC_TYPE_OPTIONS.filter((o) => o.value !== '')}
                    />
                  </div>

                  <Input
                    label="Fiscal Year (optional)"
                    value={addForm.fiscalYear}
                    onChange={(e) => setAddForm((prev) => ({ ...prev, fiscalYear: e.target.value }))}
                    placeholder="FY 2025-26"
                  />

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setShowAddForm(false)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="xs" disabled={submittingDoc}>
                      {submittingDoc ? 'Queueing…' : 'Queue for Indexing'}
                    </Button>
                  </div>
                </form>
              )}

              {vaultState.loading ? (
                <div className="space-y-2">
                  <div className="h-12 rounded bg-slate-100 animate-pulse" />
                  <div className="h-12 rounded bg-slate-100 animate-pulse" />
                </div>
              ) : vaultState.error ? (
                <div role="alert" className="rounded border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-2">
                  <p>{vaultState.error}</p>
                  <Button type="button" variant="outline" size="xs" onClick={loadVaultStatus}>
                    Retry
                  </Button>
                </div>
              ) : filteredDocuments.length === 0 ? (
                <div className="rounded border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                  No precedents in this vault yet.
                  {isAdmin ? ' Use Add or Sync to index Google Drive documents.' : ' Ask an admin to sync precedents.'}
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto pr-1">
                  {filteredDocuments.map((doc) => {
                    const statusBadge = STATUS_BADGE_MAP[doc.syncStatus] || STATUS_BADGE_MAP.PENDING;
                    const isBusy = busyDocId === doc._id;
                    return (
                      <li key={doc._id} className="py-2.5 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            {doc.driveWebViewLink ? (
                              <a
                                href={doc.driveWebViewLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-900 hover:underline underline-offset-2 max-w-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 rounded"
                              >
                                <span className="truncate">{doc.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                              </a>
                            ) : (
                              <p className="text-xs font-medium text-slate-900 truncate">{doc.title}</p>
                            )}
                            <p className="text-[11px] text-slate-500">
                              {doc.statutoryDomain} · {doc.docType}
                              {doc.fiscalYear ? ` · ${doc.fiscalYear}` : ''}
                            </p>
                          </div>
                          <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
                        </div>

                        {doc.lastError && doc.syncStatus === 'FAILED' && (
                          <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded px-2 py-1">
                            {doc.lastError}
                          </p>
                        )}

                        {isAdmin && (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleReindex(doc._id)}
                              className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 rounded px-1 py-0.5"
                            >
                              <RefreshCw className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                              Re-index
                            </button>
                            {confirmDeleteId === doc._id ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDelete(doc._id)}
                                  className="text-[11px] font-medium text-rose-700 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rose-600 rounded px-1 py-0.5"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="text-[11px] text-slate-500 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-900 rounded px-1 py-0.5"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteId(doc._id)}
                                aria-label={`Delete precedent ${doc.title}`}
                                className="inline-flex items-center gap-1 text-[11px] text-rose-600 hover:text-rose-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rose-600 rounded px-1 py-0.5"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                Remove
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
};
