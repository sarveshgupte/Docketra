import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { API_BASE_URL } from '../utils/constants';
import { generateUUID } from '../utils/crypto';

const pageStyle = {
  minHeight: '100vh',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--dt-bg-warm)',
  padding: '24px',
};

const cardStyle = {
  width: '100%',
  maxWidth: '480px',
  background: 'var(--dt-surface)',
  border: '1px solid var(--dt-border-whisper)',
  borderRadius: '12px',
  padding: '24px',
  boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
};

export const UploadPage = () => {
  const { token } = useParams();
  const [requiresPin, setRequiresPin] = useState(false);
  const [pin, setPin] = useState('');
  const [files, setFiles] = useState([]);
  const [clientComment, setClientComment] = useState('');
  const [pageStatus, setPageStatus] = useState('loading');
  const [status, setStatus] = useState('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [requestingPin, setRequestingPin] = useState(false);
  const [pinHelpMessage, setPinHelpMessage] = useState('');
  const [requestChecklist, setRequestChecklist] = useState([]);
  const [selectedChecklistItemId, setSelectedChecklistItemId] = useState('');
  const [docketMeta, setDocketMeta] = useState(null);

  const turnstileSiteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const isTurnstileConfigured = Boolean(turnstileSiteKey);
  const turnstileContainerRef = useRef(null);
  const turnstileWidgetIdRef = useRef(null);
  const turnstileTokenRef = useRef('');
  const [turnstileToken, setTurnstileToken] = useState('');

  const uploadEndpoint = useMemo(() => `${API_BASE_URL}/public/upload/${token}`, [token]);

  useEffect(() => {
    let isMounted = true;

    const loadMeta = async () => {
      setPageStatus('loading');
      setStatus('idle');
      setErrorMessage('');
      setPinHelpMessage('');
      setClientComment('');
      setDocketMeta(null);
      try {
        const response = await fetch(`${uploadEndpoint}/meta`);
        const payload = await response.json();

        if (!response.ok || !payload?.success) {
          throw new Error('This upload link is invalid.');
        }

        if (payload?.data?.expired) {
          if (!isMounted) return;
          setPageStatus('error');
          setErrorMessage('This upload link has expired.');
          return;
        }

        if (!isMounted) return;
        setRequiresPin(Boolean(payload?.data?.requiresPin));
        setDocketMeta(payload?.data?.docket || null);
        const checklist = Array.isArray(payload?.data?.checklist) ? payload.data.checklist : [];
        setRequestChecklist(checklist);
        const firstPending = checklist.find((item) => ['requested', 'rejected'].includes(String(item?.status || '').toLowerCase()));
        setSelectedChecklistItemId(firstPending?.id || checklist[0]?.id || '');
        setPageStatus('ready');
      } catch (error) {
        if (!isMounted) return;
        setPageStatus('error');
        setErrorMessage(error?.message || 'Unable to load upload link metadata.');
      }
    };

    if (token) {
      loadMeta();
    } else {
      setPageStatus('error');
      setErrorMessage('Missing upload token.');
    }

    return () => {
      isMounted = false;
    };
  }, [token, uploadEndpoint]);

  useEffect(() => {
    if (!isTurnstileConfigured || pageStatus !== 'ready') return undefined;

    const existingScript = document.querySelector('script[data-turnstile-script="true"]');
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.dataset.turnstileScript = 'true';
      document.body.appendChild(script);
    }

    const renderWidget = () => {
      if (!window.turnstile || !turnstileContainerRef.current || turnstileWidgetIdRef.current) return;
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: turnstileSiteKey,
        callback: (nextToken) => {
          setTurnstileToken(nextToken);
          turnstileTokenRef.current = nextToken;
        },
        'expired-callback': () => {
          setTurnstileToken('');
          turnstileTokenRef.current = '';
        },
        'error-callback': () => {
          setTurnstileToken('');
          turnstileTokenRef.current = '';
        },
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      const checkInterval = setInterval(() => {
        if (window.turnstile) {
          renderWidget();
          clearInterval(checkInterval);
        }
      }, 100);
      return () => clearInterval(checkInterval);
    }
  }, [isTurnstileConfigured, pageStatus, turnstileSiteKey]);

  const ALLOWED_UPLOAD_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
  const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!files.length) {
      setStatus('error');
      setErrorMessage('Please choose at least one file first.');
      return;
    }

    const invalidFile = files.find(
      (file) => (file.type && !ALLOWED_UPLOAD_TYPES.includes(file.type)) || file.size > MAX_UPLOAD_BYTES
    );
    if (invalidFile) {
      setStatus('error');
      setErrorMessage(
        invalidFile.size > MAX_UPLOAD_BYTES
          ? `"${invalidFile.name}" exceeds the 10 MB limit. Upload a smaller file.`
          : `"${invalidFile.name}" is not a supported format. Upload PDF, PNG, or JPG files.`
      );
      return;
    }

    if (requiresPin && !/^\d{4}$/.test(pin)) {
      setStatus('error');
      setErrorMessage('Please enter a valid 4-digit code.');
      return;
    }

    const effectiveTurnstileToken = isTurnstileConfigured ? (turnstileTokenRef.current || turnstileToken) : '';
    if (isTurnstileConfigured && !effectiveTurnstileToken) {
      setStatus('error');
      setErrorMessage('Please complete Turnstile verification before continuing.');
      return;
    }

    setStatus('idle');
    setErrorMessage('');
    setUploading(true);
    setProgress(0);

    try {
      for (const [index, file] of files.entries()) {
        const formData = new FormData();
        formData.append('file', file);
        if (requiresPin) formData.append('pin', pin);
        if (clientComment.trim()) formData.append('comment', clientComment.trim());
        if (selectedChecklistItemId) formData.append('checklistItemId', selectedChecklistItemId);
        if (isTurnstileConfigured) formData.append('turnstileToken', effectiveTurnstileToken);

        const response = await fetch(uploadEndpoint, {
          method: 'POST',
          headers: {
            'Idempotency-Key': generateUUID(),
          },
          body: formData,
        });
        const payload = await response.json().catch(() => null);

        if (!response.ok || !payload?.success) {
          throw new Error(payload?.message || 'Upload failed. Please check the file and try again.');
        }

        setProgress(Math.round(((index + 1) / files.length) * 100));
      }

      setUploading(false);
      setStatus('success');
      setClientComment('');
      if (isTurnstileConfigured && turnstileWidgetIdRef.current != null && window.turnstile?.reset) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken('');
        turnstileTokenRef.current = '';
      }
    } catch (error) {
      setUploading(false);
      setStatus('error');
      setErrorMessage(error?.message || 'Upload failed. Please try again.');
      if (isTurnstileConfigured && turnstileWidgetIdRef.current != null && window.turnstile?.reset) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken('');
        turnstileTokenRef.current = '';
      }
    }
  };

  const handleRequestPin = async () => {
    setRequestingPin(true);
    setPinHelpMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${uploadEndpoint}/request-pin`, {
        method: 'POST',
        headers: {
          'Idempotency-Key': generateUUID(),
        },
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.message || 'Unable to send PIN. Please contact your advisor.');
      }
      setPinHelpMessage('PIN has been sent to your registered email address.');
    } catch (error) {
      setErrorMessage(error?.message || 'Unable to send PIN. Please contact your advisor.');
    } finally {
      setRequestingPin(false);
    }
  };

  return (
    <div style={pageStyle}>
      <main style={cardStyle}>
        {pageStatus === 'loading' ? <p role="status" aria-live="polite">Loading upload link...</p> : null}

        {pageStatus === 'error' ? (
          <p role="alert" style={{ color: 'var(--dt-error)', margin: 0 }}>{errorMessage || 'This upload link has expired.'}</p>
        ) : null}

        {status === 'success' ? (
          <div role="status" aria-live="polite" style={{ color: 'var(--dt-success)', margin: 0 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>Documents received</p>
            <p style={{ marginTop: '8px' }}>Our team will review your documents and get back to you.</p>
          </div>
        ) : null}

        {pageStatus === 'ready' ? (
          <form onSubmit={handleSubmit}>
            {requiresPin ? (
              <div style={{ marginBottom: '16px' }}>
                <label htmlFor="pin" style={{ display: 'block', marginBottom: '6px', fontWeight: 600 }}>
                  Enter 4-digit code
                </label>
                <input
                  id="pin"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={pin}
                  onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="____"
                  style={{ width: '100%', padding: '10px', border: '1px solid var(--dt-border)', borderRadius: '8px' }}
                />
                <button
                  type="button"
                  onClick={handleRequestPin}
                  disabled={requestingPin}
                  style={{
                    marginTop: '8px',
                    fontSize: '13px',
                    color: 'var(--dt-accent)',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: requestingPin ? 'not-allowed' : 'pointer',
                  }}
                >
                  {requestingPin ? 'Sending PIN…' : 'Request PIN on email'}
                </button>
                {pinHelpMessage ? <p role="status" aria-live="polite" style={{ color: 'var(--dt-success)', marginTop: '8px', marginBottom: 0 }}>{pinHelpMessage}</p> : null}
              </div>
            ) : null}

            <div style={{ marginBottom: '16px' }}>
              {requestChecklist.length ? (
                <div style={{ marginBottom: '12px' }}>
                  <label htmlFor="request-item" style={{ display: 'block', marginBottom: '6px', fontWeight: 600 }}>
                    Requested item
                  </label>
                  <select
                    id="request-item"
                    value={selectedChecklistItemId}
                    onChange={(event) => setSelectedChecklistItemId(event.target.value)}
                    style={{ width: '100%', padding: '10px', border: '1px solid var(--dt-border)', borderRadius: '8px' }}
                  >
                    {requestChecklist.map((item) => (
                      <option key={item.id || item.title} value={item.id || ''}>
                        {item.title} {item.required ? '(Required)' : '(Optional)'} - {item.status}
                      </option>
                    ))}
                  </select>
                  <div style={{ marginTop: '8px', color: 'var(--dt-text-muted)', fontSize: '13px' }}>
                    {requestChecklist.map((item) => (
                      <div key={`status-${item.id || item.title}`}>
                        {item.title}: {item.status}{item.dueDate ? ` • Due ${new Date(item.dueDate).toLocaleDateString()}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {docketMeta ? (
                <div style={{ marginBottom: '18px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--dt-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Docket {docketMeta.docketNumber} • {docketMeta.workType}
                  </div>
                  <h1 style={{ fontSize: '20px', margin: '4px 0 6px 0', color: 'var(--dt-text)' }}>
                    Upload documents
                  </h1>
                  <p style={{ margin: 0, color: 'var(--dt-text-secondary)', fontSize: '13px' }}>
                    Prepared for <strong>{docketMeta.clientName}</strong> by <strong>{docketMeta.senderName}</strong>
                  </p>

                  {docketMeta.clientMessage ? (
                    <div style={{
                      marginTop: '14px',
                      background: 'rgba(2, 132, 199, 0.08)',
                      borderLeft: '4px solid #0284c7',
                      borderRadius: '6px',
                      padding: '12px 16px',
                      textAlign: 'left',
                    }}>
                      <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', color: '#0284c7', letterSpacing: '0.05em' }}>
                        Message from {docketMeta.senderName}:
                      </div>
                      <div style={{ marginTop: '4px', fontSize: '14px', lineHeight: 1.5, color: 'var(--dt-text)' }}>
                        "{docketMeta.clientMessage}"
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  <h1 style={{ fontSize: '20px', marginBottom: '10px' }}>Upload documents</h1>
                  <p style={{ marginBottom: '10px', color: 'var(--dt-text-secondary)', fontSize: '14px', fontWeight: 600 }}>
                    Secure upload • No login required
                  </p>
                </>
              )}
              <label
                htmlFor="upload-file-input"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  setFiles([...event.dataTransfer.files]);
                  setStatus('idle');
                  setErrorMessage('');
                }}
                style={{
                  display: 'block',
                  border: '1px dashed var(--dt-border-strong)',
                  borderRadius: '8px',
                  padding: '14px',
                  marginBottom: '10px',
                  cursor: 'pointer',
                }}
              >
                Drag &amp; drop files here, or click to select files
              </label>
              <input
                id="upload-file-input"
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                onChange={(event) => {
                  setFiles([...(event.target.files || [])]);
                  setStatus('idle');
                  setErrorMessage('');
                }}
              />
              <div style={{ marginTop: '6px', color: 'var(--dt-text-muted)', fontSize: '12px' }}>
                Accepted formats: PDF, PNG, JPG (up to 10 MB per file)
              </div>
              <div style={{ marginTop: '8px', color: 'var(--dt-text-muted)', fontSize: '14px' }}>
                {files.length
                  ? files.map((file, index) => <div key={`${file.name}-${index}`}>{file.name}</div>)
                  : 'No files selected'}
              </div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label htmlFor="client-comment" style={{ display: 'block', marginBottom: '6px', fontWeight: 600, color: 'var(--dt-text-secondary)', fontSize: '14px' }}>
                Comments or notes (optional)
              </label>
              <textarea
                id="client-comment"
                placeholder="Write any comments or notes about these documents..."
                value={clientComment}
                onChange={(event) => setClientComment(event.target.value)}
                style={{
                  width: '100%',
                  minHeight: '80px',
                  padding: '10px',
                  border: '1px solid var(--dt-border)',
                  borderRadius: '8px',
                  fontFamily: 'inherit',
                  fontSize: '14px',
                  resize: 'vertical',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
                disabled={uploading}
              />
            </div>

            {isTurnstileConfigured ? (
              <div ref={turnstileContainerRef} className="min-h-[65px]" style={{ marginBottom: '16px' }} />
            ) : null}

            <button
              type="submit"
              disabled={uploading}
              style={{
                background: 'var(--dt-accent)',
                color: 'var(--dt-text-inverse)',
                border: 'none',
                borderRadius: '8px',
                padding: '10px 16px',
                fontWeight: 600,
                cursor: uploading ? 'not-allowed' : 'pointer',
                opacity: uploading ? 0.8 : 1,
              }}
            >
              Upload
            </button>

            {uploading ? (
              <p role="status" aria-live="polite" style={{ color: 'var(--dt-text)', marginTop: '12px' }}>
                Uploading... please wait ({progress}%)
              </p>
            ) : null}

            {status === 'error' ? (
              <p role="alert" style={{ color: 'var(--dt-error)', marginTop: '12px' }}>
                {errorMessage || 'Upload failed. Please try again.'}
              </p>
            ) : null}
          </form>
        ) : null}

        <footer
          style={{
            marginTop: '24px',
            paddingTop: '14px',
            borderTop: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            fontSize: '12px',
            lineHeight: 1.4,
            color: '#475569',
            textAlign: 'center',
          }}
        >
          <ShieldCheck style={{ width: '14px', height: '14px', color: '#047857', flexShrink: 0 }} aria-hidden="true" />
          <span>
            Zero-cloud Google Drive intake · Powered by{' '}
            <a
              href="https://docketshq.com/?ref=drop-link"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="DocketsHQ (opens in a new tab)"
              style={{ color: '#0f172a', fontWeight: 600, textDecoration: 'underline', textUnderlineOffset: '2px' }}
            >
              DocketsHQ
            </a>
          </span>
        </footer>
      </main>
    </div>
  );
};

export default UploadPage;
