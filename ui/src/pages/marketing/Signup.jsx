import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Input } from '../../components/common/Input';
import { Card } from '../../components/common/Card';
import { Button } from '../../components/common/Button';
import { useAuth } from '../../hooks/useAuth';
import { STRONG_PASSWORD_MESSAGE, validateStrongPassword } from '../../utils/validators';
import { spacingClasses } from '../../theme/tokens';
import { PilotAgreementModal, PILOT_TERMS_VERSION } from '../../components/marketing/PilotAgreementModal';
import { SeoHead } from '../../components/common/SeoHead';
import { DocketraLogo } from '../../components/common/DocketraLogo';
import { API_BASE_URL } from '../../utils/constants';
import { getWorkspaceSlugPreview } from '../../utils/workspaceSlug';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\d{10}$/;
const getOrigin = () => (typeof window !== 'undefined' ? window.location.origin : '');
const buildFallbackFirmLoginUrl = (firmSlug) => (firmSlug ? `${getOrigin()}/${firmSlug}/login` : '');

const SETUP_PROMISES = [
  'Company Brain starts with clean firm identity',
  'OTP verification before workspace activation',
  'Admin access, firm URL, and xID stay explicit',
];

const TRUST_BADGES = ['No card required', 'Role-safe setup', 'Email verified'];

const SETUP_STEPS = [
  { step: '01', title: 'Firm identity', copy: 'Name the workspace and primary admin.' },
  { step: '02', title: 'Email OTP', copy: 'Confirm the admin inbox before activation.' },
  { step: '03', title: 'First login', copy: 'Use the firm URL and xID we generate.' },
];

const SignupStepDots = ({ step }) => (
  <div className="mt-5 flex items-center justify-center gap-2" role="group" aria-label={`Signup progress: step ${step} of 2`}>
    {[1, 2].map((item) => (
      <span
        key={item}
        aria-hidden="true"
        className={`h-1.5 rounded transition-all duration-200 ${
          item === step ? 'w-8 bg-slate-950' : 'w-4 bg-slate-200'
        }`}
      />
    ))}
  </div>
);

const SignupShell = ({ children, mode = 'default' }) => (
  <div className="auth-wrapper min-h-screen bg-[linear-gradient(135deg,#fff8eb_0%,#ffffff_42%,#e0f2fe_100%)] px-4 sm:px-6 lg:px-8 py-6 md:py-10">
    <div className={`grid w-full max-w-7xl items-center gap-6 ${mode === 'success' ? 'lg:grid-cols-[0.85fr_1.15fr]' : 'lg:grid-cols-[0.92fr_1.08fr]'}`}>
      {children}
    </div>
  </div>
);

const getErrorStatus = (error) => (
  error?.status ?? error?.response?.status ?? error?.originalError?.response?.status
);

const mapSafeError = (error, fallback) => {
  const status = getErrorStatus(error);
  if (status === 429) return 'Too many attempts. Please wait and try again.';
  if (status === 409) return 'This email or phone may already be registered. Use login or password recovery.';
  if (status === 400 || status === 401) return error?.message || 'Please check your details and try again.';
  return fallback;
};

export default function Signup() {
  const turnstileSiteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
  const isTurnstileConfigured = Boolean(turnstileSiteKey);
  const navigate = useNavigate();
  const { signup, verifySignup, resendSignupOtp, resendCredentials, fetchProfile, isAuthenticated, user } = useAuth();
  const [previewHost, setPreviewHost] = useState('docketshq.com');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1);
  const [apiError, setApiError] = useState('');
  const [errors, setErrors] = useState({});
  const [otp, setOtp] = useState('');
  const [otpInfo, setOtpInfo] = useState('');
  const [cooldown, setCooldown] = useState(30);
  const [signupSuccessData, setSignupSuccessData] = useState(null);
  const [emailStatus, setEmailStatus] = useState('');
  const [agreedToPilotTerms, setAgreedToPilotTerms] = useState(false);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalModalTab, setLegalModalTab] = useState('pilot');
  const [copiedField, setCopiedField] = useState(null);

  const handleCopy = (text, field) => {
    if (!text) return;
    navigator.clipboard?.writeText?.(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const openLegalModal = (tab = 'pilot') => {
    setLegalModalTab(tab);
    setLegalModalOpen(true);
  };
  const otpInputRef = useRef(null);
  const turnstileContainerRef = useRef(null);
  const turnstileWidgetIdRef = useRef(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const getEffectiveTurnstileToken = () => {
    const stateToken = String(turnstileToken || '').trim();
    if (stateToken) return stateToken;
    const widgetId = turnstileWidgetIdRef.current;
    const tokenFromWidget = widgetId != null && window.turnstile?.getResponse
      ? String(window.turnstile.getResponse(widgetId) || '').trim()
      : '';
    if (import.meta.env.MODE !== 'production' && isTurnstileConfigured) {
      // safe debug: never log raw token values
      // eslint-disable-next-line no-console
      console.debug('Signup Turnstile token resolution', { hasStateToken: Boolean(stateToken), hasWidgetToken: Boolean(tokenFromWidget) });
    }
    return tokenFromWidget;
  };
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    firmName: '',
    phone: '',
  });

  const passwordCriteria = {
    minLength: (form.password || '').length >= 8,
    hasCase: /[a-z]/.test(form.password || '') && /[A-Z]/.test(form.password || ''),
    hasNumber: /\d/.test(form.password || ''),
    hasSpecial: /[^A-Za-z\d]/.test(form.password || ''),
  };

  const onFormChange = (event) => {
    const { name, value } = event.target;
    if (name === 'phone') {
      let digits = value.replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) {
        digits = digits.slice(2);
      }
      digits = digits.slice(0, 10);
      setForm((prev) => ({ ...prev, phone: digits }));
      setErrors((prev) => ({ ...prev, phone: '' }));
      setApiError('');
      return;
    }
    setForm((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => ({ ...prev, [name]: '' }));
    setApiError('');
  };

  useEffect(() => {
    if (step === 2) {
      otpInputRef.current?.focus();
      setCooldown(30);
    }
    setErrors({});
    setApiError('');
  }, [step]);

  useEffect(() => {
    if (step !== 2 || cooldown <= 0) return undefined;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [step, cooldown]);

  useEffect(() => {
    if (step === 2 && !form.email.trim()) {
      setStep(1);
    }
  }, [form.email, step]);

  useEffect(() => {
    if (!isTurnstileConfigured || step !== 1) return undefined;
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
        callback: (token) => setTurnstileToken(String(token || '')),
        'expired-callback': () => setTurnstileToken(''),
        'error-callback': () => setTurnstileToken(''),
      });
    };
    const timer = window.setInterval(renderWidget, 200);
    renderWidget();
    return () => window.clearInterval(timer);
  }, [isTurnstileConfigured, step, turnstileSiteKey]);


  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.host && !window.location.hostname.startsWith('localhost')) {
      setPreviewHost(window.location.host);
    }
  }, []);

  const handleGoogleSignup = () => {
    if (loading) return;
    if (!agreedToPilotTerms) {
      setErrors((prev) => ({
        ...prev,
        agreedToPilotTerms: 'You must agree to the Pilot Evaluation Terms and Privacy Policy before continuing with Google.',
      }));
      setApiError('Please review and agree to the Pilot Evaluation Terms and Privacy Policy first.');
      return;
    }

    const params = new URLSearchParams({
      intent: 'signup',
      agreedToPilotTerms: 'true',
    });
    if (form.firmName.trim()) {
      params.set('firmName', form.firmName.trim());
    }
    if (form.phone.trim()) {
      params.set('phone', form.phone.trim());
    }
    params.set('returnTo', window.location.origin);

    const targetUrl = new URL(`${API_BASE_URL}/auth/google/start?${params.toString()}`, window.location.origin).toString();
    window.location.assign(targetUrl);
  };

  const submitStepOne = async (event) => {
    event.preventDefault();
    if (loading) return;
    const nextErrors = {};
    if (!form.name.trim()) nextErrors.name = 'Name is required';
    if (!form.email.trim()) nextErrors.email = 'Email is required';
    else if (!emailPattern.test(form.email.trim())) nextErrors.email = 'Enter a valid email address';
    if (!form.password) nextErrors.password = 'Password is required';
    else if (!validateStrongPassword(form.password)) nextErrors.password = STRONG_PASSWORD_MESSAGE;
    if (!form.firmName.trim()) nextErrors.firmName = 'Firm name is required';
    if (!phonePattern.test(form.phone.trim())) nextErrors.phone = 'Phone must be 10 digits';
    if (!agreedToPilotTerms) {
      nextErrors.agreedToPilotTerms = 'You must agree to the DocketsHQ Pilot Evaluation Terms to proceed.';
    }

    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      return;
    }

    setLoading(true);
    setApiError('');
    const effectiveTurnstileToken = isTurnstileConfigured ? getEffectiveTurnstileToken() : '';
    if (isTurnstileConfigured && !effectiveTurnstileToken) {
      setLoading(false);
      setApiError('We could not verify this signup attempt. Please try again.');
      return;
    }
    try {
      await signup({
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        firmName: form.firmName.trim(),
        phone: form.phone.trim(),
        turnstileToken: isTurnstileConfigured ? effectiveTurnstileToken : undefined,
        agreedToPilotTerms: true,
        agreedToTerms: true,
        termsVersion: PILOT_TERMS_VERSION,
        privacyVersion: PILOT_TERMS_VERSION,
      });
      setStep(2);
      setOtp('');
      setOtpInfo(`OTP sent to ${form.email.trim().toLowerCase()}`);
    } catch (error) {
      const status = getErrorStatus(error);
      if (status === 400 || status === 403) {
        setApiError(error?.message || 'We could not verify this signup attempt. Please try again.');
        if (isTurnstileConfigured && turnstileWidgetIdRef.current != null && window.turnstile?.reset) {
          window.turnstile.reset(turnstileWidgetIdRef.current);
        }
        setTurnstileToken('');
      } else setApiError(mapSafeError(error, 'Unable to start signup right now.'));
    } finally {
      setLoading(false);
    }
  };

  const submitOtp = async (event) => {
    event.preventDefault();
    if (loading) return;
    setErrors({});
    if (!/^\d{6}$/.test(otp.trim())) {
      setErrors({ otp: 'Enter the 6-digit OTP.' });
      return;
    }

    setLoading(true);
    setApiError('');
    try {
      const response = await verifySignup({
        email: form.email.trim().toLowerCase(),
        otp: otp.trim(),
      });
      const responseData = response?.data || {};
      const resolvedFirmSlug = responseData?.firmSlug || '';
      const resolvedRedirectPath = responseData?.redirectPath || '';
      const setupPath = resolvedFirmSlug
        ? `/app/firm/${resolvedFirmSlug}/setup`
        : (resolvedRedirectPath || '/find-workspace');
      const resolvedFirmUrl = responseData?.firmUrl
        || (resolvedRedirectPath ? `${getOrigin()}${resolvedRedirectPath}` : buildFallbackFirmLoginUrl(resolvedFirmSlug));

      if (responseData?.autoSignedIn && typeof fetchProfile === 'function') {
        try {
          const profileResult = await fetchProfile({ force: true });
          if (profileResult?.success && profileResult.data) {
            navigate(setupPath, {
              replace: true,
              state: {
                justSignedUp: true,
                xid: responseData?.xid || '',
                emailWarning: responseData?.emailWarning || null,
              },
            });
            return;
          }
        } catch (_profileErr) {
          // Fallback to success summary screen below if session hydration fails
        }
      }

      setEmailStatus(responseData?.emailWarning || '');
      setSignupSuccessData({
        firmSlug: resolvedFirmSlug,
        firmUrl: resolvedFirmUrl,
        redirectPath: setupPath,
        xid: responseData?.xid || '',
      });
    } catch (error) {
      const status = getErrorStatus(error);
      if (status === 400 || status === 401) setApiError('Invalid or expired OTP');
      else setApiError(mapSafeError(error, 'Unable to verify OTP right now.'));
    } finally {
      setLoading(false);
    }
  };

  const resendOtp = async () => {
    if (loading || cooldown > 0) return;
    setLoading(true);
    setApiError('');
    try {
      const response = await resendSignupOtp(form.email.trim().toLowerCase());
      setOtpInfo(response?.data?.message || 'OTP sent.');
      setOtp('');
      setCooldown(30);
    } catch (error) {
      setApiError(mapSafeError(error, 'Unable to resend OTP right now.'));
    } finally {
      setLoading(false);
    }
  };


  const handleResendWelcomeEmail = async () => {
    if (loading) return;
    const email = form.email.trim().toLowerCase();
    if (!emailPattern.test(email)) {
      setEmailStatus('Unable to resend welcome email because the signup email is missing.');
      return;
    }

    setLoading(true);
    setApiError('');
    setEmailStatus('');
    try {
      const response = await resendCredentials(email);
      setEmailStatus(response?.message || 'If an account exists, credentials have been sent to your email.');
    } catch (error) {
      setEmailStatus(mapSafeError(error, 'Unable to resend welcome email right now.'));
    } finally {
      setLoading(false);
    }
  };

  const handleLoginRedirect = () => {
    const slug = signupSuccessData?.firmSlug;
    if (slug) {
      navigate(`/app/firm/${slug}/setup`, { replace: true });
      return;
    }
    const redirectPath = signupSuccessData?.redirectPath;
    const firmUrl = signupSuccessData?.firmUrl;

    if (redirectPath) {
      navigate(redirectPath, { replace: true });
      return;
    }

    if (firmUrl) {
      window.location.assign(firmUrl);
      return;
    }
    navigate('/', { replace: true });
  };


  if (signupSuccessData) {
    return (
      <SignupShell mode="success">
          <SeoHead
            title="Start Free 1-Year Pilot | Create DocketsHQ Workspace"
            description="Create your firm's DocketsHQ workspace in 2 minutes. Free 1-year pilot for 26 founding firms, no credit card required."
            canonicalPath="/signup"
          />
          <section className="hidden lg:block" aria-label="Workspace signup success">
            <Link to="/" className="inline-block">
              <DocketraLogo />
            </Link>
            <p className="mt-10 text-sm font-bold uppercase text-amber-700">Workspace created</p>
            <h2 className="mt-3 max-w-xl text-5xl font-black leading-[0.98] tracking-normal text-slate-950">
              Welcome to your firm&apos;s new command center.
            </h2>
            <p className="mt-4 max-w-lg text-base leading-7 text-slate-600">
              Your workspace is ready. Save the first-login details and continue to onboarding when you are ready.
            </p>
            <div className="mt-8 grid gap-3">
              {['Firm workspace is active', 'Primary admin identity verified', 'Welcome credentials can be resent anytime'].map((item) => (
                <div key={item} className="rounded-2xl border border-white/80 bg-white/75 px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm">
                  {item}
                </div>
              ))}
            </div>
          </section>

          <Card className="auth-card w-full max-w-none rounded-[2rem] border border-white/80 bg-white/90 p-5 shadow-[0_30px_90px_-45px_rgba(15,23,42,0.45)] backdrop-blur md:p-8">
            <div className="auth-header text-center">
              <p className="auth-kicker">DocketsHQ · Workspace ready</p>
              <h1 className="text-3xl font-black text-slate-950">Workspace created successfully</h1>
              <p className="mt-2 text-sm text-slate-600">Save these details for your first login.</p>
            </div>
            <div className="mt-6 grid gap-3 md:grid-cols-2">
              <div className="relative rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase text-slate-500">Firm URL</p>
                  <button
                    type="button"
                    onClick={() => handleCopy(signupSuccessData.firmUrl || buildFallbackFirmLoginUrl(signupSuccessData.firmSlug), 'firmUrl')}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-950"
                    aria-label="Copy firm URL"
                  >
                    {copiedField === 'firmUrl' ? (
                      <span className="font-bold text-emerald-600">✓ Copied</span>
                    ) : (
                      <span>Copy</span>
                    )}
                  </button>
                </div>
                <p className="mt-2 break-words font-semibold text-slate-950">{signupSuccessData.firmUrl || buildFallbackFirmLoginUrl(signupSuccessData.firmSlug)}</p>
              </div>
              <div className="relative rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold uppercase text-emerald-700">Your xID</p>
                  <button
                    type="button"
                    onClick={() => handleCopy(signupSuccessData.xid, 'xid')}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-0.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 focus:outline-none focus:ring-1 focus:ring-emerald-700"
                    aria-label="Copy admin xID"
                  >
                    {copiedField === 'xid' ? (
                      <span className="font-bold text-emerald-700">✓ Copied</span>
                    ) : (
                      <span>Copy</span>
                    )}
                  </button>
                </div>
                <p className="mt-2 font-mono text-xl font-black tracking-wider text-emerald-950">{signupSuccessData.xid}</p>
              </div>
            </div>
            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              Keep this URL and xID with your onboarding notes. Your team will use the firm URL for future logins.
            </div>
            <div className={`mt-6 ${spacingClasses.formFieldSpacing}`}>
              <Button type="button" variant="primary" fullWidth onClick={handleLoginRedirect}>
                Continue to Workspace Setup →
              </Button>
              <Button type="button" variant="outline" fullWidth onClick={handleResendWelcomeEmail} disabled={loading}>
                {loading ? 'Sending...' : 'Resend welcome email'}
              </Button>
              {emailStatus ? <p className="text-center text-sm text-slate-600">{emailStatus}</p> : null}
            </div>
          </Card>
      </SignupShell>
    );
  }

  const workspaceSlugPreview = getWorkspaceSlugPreview(form.firmName);

  return (
    <SignupShell>
        <SeoHead
          title="Start Free 1-Year Pilot | Create DocketsHQ Workspace"
          description="Create your firm's DocketsHQ workspace in 2 minutes. Free 1-year pilot for 26 founding firms, no credit card required."
          canonicalPath="/signup"
        />
        <section className="hidden lg:block" aria-label="Workspace signup context">
          <Link to="/" className="inline-block">
            <DocketraLogo />
          </Link>
          <p className="mt-10 text-sm font-bold uppercase text-amber-700">Workspace signup</p>
          <h2 className="mt-3 max-w-xl text-5xl font-black leading-[0.98] tracking-normal text-slate-950">
            Create the command center your firm will grow into.
          </h2>
          <p className="mt-4 max-w-lg text-base leading-7 text-slate-600">
            Start with secure firm identity, primary admin verification, and a workspace URL your team can remember.
          </p>
          <ul className="mt-8 grid gap-3">
            {SETUP_PROMISES.map((item) => (
              <li key={item} className="rounded-2xl border border-white/80 bg-white/75 px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm">
                {item}
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-wrap gap-2">
            {TRUST_BADGES.map((badge) => (
              <span key={badge} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/80 px-2.5 py-1 text-xs font-bold text-slate-600">
                <span className="h-1.5 w-1.5 rounded bg-slate-400" />
                {badge}
              </span>
            ))}
          </div>
          <div className="mt-8 rounded-[1.75rem] border border-slate-200 bg-slate-950 p-5 text-white shadow-2xl">
            <p className="text-sm font-semibold text-sky-200">Setup path</p>
            <div className="mt-4 grid gap-3">
              {SETUP_STEPS.map((item) => (
                <div key={item.step} className="grid grid-cols-[44px_1fr] gap-3 rounded-2xl border border-white/10 bg-white/10 p-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-sm font-black text-slate-950">{item.step}</span>
                  <span>
                    <span className="block text-sm font-bold">{item.title}</span>
                    <span className="mt-1 block text-xs leading-5 text-slate-300">{item.copy}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <Card className="auth-card w-full max-w-none rounded-[2rem] border border-white/80 bg-white/90 p-5 shadow-[0_30px_90px_-45px_rgba(15,23,42,0.45)] backdrop-blur md:p-7">
          <Link to="/" className="mb-5 inline-block lg:hidden">
            <DocketraLogo size="sm" />
          </Link>
          <div className="auth-header text-center">
            <p className="auth-kicker">DocketsHQ · Secure workspace setup</p>
            <h1 className="text-3xl font-black text-slate-950 md:text-4xl">{step === 1 ? 'Create your workspace' : 'Verify your email OTP'}</h1>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-600">
              {step === 1 ? 'Set up your firm identity, primary admin, and secure workspace handoff in one flow.' : 'Enter the 6-digit code sent to your email so we can activate the workspace.'}
            </p>
            <SignupStepDots step={step} />
          </div>

        {isAuthenticated && !signupSuccessData && (
          <div role="status" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
            Signed in as <span className="font-mono font-bold">{user?.xid || user?.email || 'active session'}</span>. You can still create a separate firm workspace below.
          </div>
        )}

        {apiError && <div role="alert" className="auth-public-page__error auth-alert">{apiError}</div>}

        {step === 1 ? (
          <>
            <div className="google-container mt-6 w-full">
              <Button
                type="button"
                variant="outline"
                fullWidth
                disabled={loading}
                onClick={handleGoogleSignup}
                className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50 hover:border-slate-300 hover:text-slate-900 focus:ring-2 focus:ring-slate-950 focus:ring-offset-1"
              >
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" width="16" height="16" xmlns="http://www.w3.org/2000/svg">
                  <g transform="matrix(1, 0, 0, 1, 0, 0)">
                    <path d="M21.35,11.1H12v2.7h5.38c-0.24,1.28 -0.96,2.37 -2.04,3.1v2.6h3.3c1.93,-1.78 3.04,-4.4 3.04,-7.4c0,-0.74 -0.07,-1.4 -0.33,-2z" fill="#4285F4" />
                    <path d="M12,20.6c2.43,0 4.47,-0.8 5.96,-2.2l-3.3,-2.6c-0.9,0.6 -2.07,0.98 -3.3,0.98 -2.34,0 -4.33,-1.58 -5.04,-3.7H3v2.6c1.5,3 4.5,4.92 8,4.92z" fill="#34A853" />
                    <path d="M6.96,13.08a5.1,5.1 0 0,1 0,-2.16V8.32H3a8.6,8.6 0 0,0 0,7.36l3.96,-2.6z" fill="#FBBC05" />
                    <path d="M12,7.2c1.32,0 2.5,0.45 3.44,1.35l2.58,-2.58C16.46,4.4 14.43,3.6 12,3.6c-3.5,0 -6.5,1.92 -8,4.92l3.96,3.08c0.71,-2.12 2.7,-3.7 5.04,-3.7z" fill="#EA4335" />
                  </g>
                </svg>
                Create account with Google
              </Button>
            </div>

            <div className="flex items-center gap-3 my-5 w-full">
              <div className="h-px flex-1 bg-slate-200" />
              <span className="text-xs font-bold tracking-wider text-slate-500 uppercase">or set up with credentials</span>
              <div className="h-px flex-1 bg-slate-200" />
            </div>

            <form className={`${spacingClasses.formFieldSpacing} w-full`} onSubmit={submitStepOne} noValidate>
            <div className="grid gap-4 rounded-3xl border border-slate-200 bg-slate-50/80 p-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <p className="text-sm font-black text-slate-950">Primary admin</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">This person receives OTP, xID, and first-login instructions.</p>
              </div>
              <Input
                id="signup-name"
                type="text"
                name="name"
                label="Primary Admin Name"
                placeholder="Full name"
                className="w-full"
                value={form.name}
                onChange={onFormChange}
                disabled={loading}
                error={errors.name}
                required
                autoComplete="name"
              />
              <Input
                id="signup-email"
                type="email"
                name="email"
                label="Primary Admin Email"
                placeholder="name@firm.com"
                className="w-full"
                value={form.email}
                onChange={onFormChange}
                disabled={loading}
                error={errors.email}
                required
                autoComplete="email username"
              />
              <Input
                id="signup-phone"
                type="tel"
                name="phone"
                label="Primary Admin Mobile (+91)"
                placeholder="98765 43210"
                className="w-full font-mono"
                value={form.phone}
                onChange={onFormChange}
                disabled={loading}
                error={errors.phone}
                required
                inputMode="numeric"
                autoComplete="tel-national"
              />
              <div>
                <Input
                  id="signup-password"
                  type="password"
                  name="password"
                  label="Password"
                  placeholder="Min. 8 characters"
                  className="w-full"
                  value={form.password}
                  onChange={onFormChange}
                  disabled={loading}
                  error={errors.password}
                  required
                  autoComplete="new-password"
                />
                {form.password ? (
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]" aria-label="Password requirements">
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors ${passwordCriteria.minLength ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                      {passwordCriteria.minLength ? '✓' : '○'} 8+ chars
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors ${passwordCriteria.hasCase ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                      {passwordCriteria.hasCase ? '✓' : '○'} Upper &amp; lower
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors ${passwordCriteria.hasNumber ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                      {passwordCriteria.hasNumber ? '✓' : '○'} Number
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors ${passwordCriteria.hasSpecial ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'}`}>
                      {passwordCriteria.hasSpecial ? '✓' : '○'} Symbol
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="grid gap-4 rounded-3xl border border-slate-200 bg-white p-4 md:grid-cols-[1fr_220px]">
              <div>
                <p className="text-sm font-black text-slate-950">Firm workspace</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">Your firm name becomes the memorable workspace URL.</p>
                <div className="mt-4">
                  <Input id="signup-firm" type="text" name="firmName" label="Firm Name" className="w-full" value={form.firmName} onChange={onFormChange} disabled={loading} error={errors.firmName} required />
                </div>
              </div>
              <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
                <p className="text-xs font-bold uppercase text-sky-700">URL preview</p>
                <p className="mt-2 break-words font-black">{`${previewHost}/${workspaceSlugPreview}`}</p>
                <p className="mt-3 text-xs leading-5 text-sky-700">Final URL is confirmed after verification.</p>
              </div>
            </div>
            {isTurnstileConfigured ? <div ref={turnstileContainerRef} className="min-h-[65px]" /> : null}
            {!form.password ? (
              <p className="text-center text-xs text-slate-500">
                {STRONG_PASSWORD_MESSAGE}
              </p>
            ) : null}
            <div className={`rounded-2xl border ${errors.agreedToPilotTerms ? 'border-rose-400 bg-rose-50/80' : 'border-slate-200 bg-slate-50'} p-4 transition-colors`}>
              <div className="flex items-start gap-3">
                <input
                  id="signup-terms-consent"
                  type="checkbox"
                  name="agreedToPilotTerms"
                  checked={agreedToPilotTerms}
                  onChange={(e) => {
                    setAgreedToPilotTerms(e.target.checked);
                    if (errors.agreedToPilotTerms) {
                      setErrors((prev) => ({ ...prev, agreedToPilotTerms: '' }));
                    }
                  }}
                  disabled={loading}
                  aria-invalid={errors.agreedToPilotTerms ? 'true' : undefined}
                  aria-describedby={errors.agreedToPilotTerms ? 'signup-terms-error' : undefined}
                  className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-slate-950 focus:ring-slate-950 accent-slate-950 cursor-pointer"
                  required
                />
                <div className="text-xs leading-5 text-slate-700">
                  <label htmlFor="signup-terms-consent" className="cursor-pointer">
                    I agree to the{' '}
                  </label>
                  <button
                    type="button"
                    onClick={() => openLegalModal('pilot')}
                    className="font-bold text-slate-950 underline underline-offset-2 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 rounded-xs"
                  >
                    Pilot Evaluation Agreement
                  </button>, <button
                    type="button"
                    onClick={() => openLegalModal('terms')}
                    className="font-bold text-slate-950 underline underline-offset-2 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 rounded-xs"
                  >
                    Terms of Service &amp; Disclaimers
                  </button>, and <button
                    type="button"
                    onClick={() => openLegalModal('privacy')}
                    className="font-bold text-slate-950 underline underline-offset-2 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-950 rounded-xs"
                  >
                    Privacy Policy
                  </button>{' '}
                  <label htmlFor="signup-terms-consent" className="cursor-pointer">
                    (Operator: Sarvesh Gupte, Maharashtra, India). I acknowledge that DocketsHQ is an evaluation workflow tool and does not provide legal, tax, or statutory compliance advice.
                  </label>
                </div>
              </div>
              {errors.agreedToPilotTerms && (
                <p id="signup-terms-error" role="alert" className="mt-2 text-xs font-semibold text-rose-700">
                  {errors.agreedToPilotTerms}
                </p>
              )}
            </div>
            <Button
              type="submit"
              variant="primary"
              fullWidth
              disabled={loading || !agreedToPilotTerms || (isTurnstileConfigured && !getEffectiveTurnstileToken())}
              loading={loading}
            >
              {loading ? 'Creating workspace...' : 'Create workspace →'}
            </Button>
          </form>
        </>
        ) : (
          <form className={`mt-6 ${spacingClasses.formFieldSpacing} w-full`} onSubmit={submitOtp} noValidate>
            <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
              {otpInfo && <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">{otpInfo}</p>}
              <div className="mt-4">
                <Input
                  ref={otpInputRef}
                  id="signup-otp"
                  type="text"
                  name="otp"
                  label="Email OTP (6 digits)"
                  className="w-full text-center font-mono text-xl tracking-[0.4em] sm:tracking-[0.5em] font-black"
                  placeholder="······"
                  value={otp}
                  onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '').slice(0, 6)); setErrors((prev) => ({ ...prev, otp: '' })); }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
                    if (pasted.length === 6) {
                      e.preventDefault();
                      setOtp(pasted);
                    }
                  }}
                  disabled={loading}
                  error={errors.otp}
                  required
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]*"
                />
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-500">Tip: paste the 6-digit verification code from your email.</p>
            </div>
            <Button type="submit" variant="primary" fullWidth disabled={loading} loading={loading}>
              {loading ? 'Activating workspace...' : 'Verify & activate workspace →'}
            </Button>
            <Button
              type="button"
              disabled={loading || cooldown > 0}
              onClick={resendOtp}
              variant="outline"
              fullWidth
            >
              {cooldown > 0 ? `Resend OTP in ${cooldown}s` : 'Resend OTP'}
            </Button>
            <Button
              type="button"
              disabled={loading}
              onClick={() => setStep(1)}
              variant="outline"
              fullWidth
            >
              Back
            </Button>
          </form>
        )}

        <div className="find-workspace-page__notice rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-center text-xs text-slate-600">
          Explicit clickwrap consent recorded with IP &amp; timestamp audit trail. Review full legal terms via the links above.
        </div>
        </Card>
        <PilotAgreementModal
          isOpen={legalModalOpen}
          initialTab={legalModalTab}
          onClose={() => setLegalModalOpen(false)}
          onAccept={() => {
            setAgreedToPilotTerms(true);
            setErrors((prev) => ({ ...prev, agreedToPilotTerms: '' }));
            setLegalModalOpen(false);
          }}
        />
    </SignupShell>
  );
}
