import React, { useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { clientApi } from '../../api/client.api';

const FEEDBACK_STYLES = {
  success: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  warning: 'bg-amber-50 text-amber-900 border-amber-200',
  error: 'bg-rose-50 text-rose-800 border-rose-200',
};

export const useComplianceAlarm = (clientId) => {
  const [sendingAlarmFor, setSendingAlarmFor] = useState(null);
  const [alarmFeedback, setAlarmFeedback] = useState(null);
  const dismissTimerRef = useRef(null);

  useEffect(() => () => {
    if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
  }, []);

  const sendAlarm = async (deadline) => {
    if (!clientId || !deadline?.formName) return;
    if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);

    setSendingAlarmFor(deadline.formName);
    setAlarmFeedback(null);
    try {
      const res = await clientApi.sendComplianceAlarm(clientId, {
        formName: deadline.formName,
        targetDirectors: deadline.targetDirectors || [],
      });
      if (!res?.success) {
        throw new Error(res?.message || 'Unable to send compliance alert.');
      }
      setAlarmFeedback({
        type: res.partial ? 'warning' : 'success',
        message: res.message || `Compliance alert for ${deadline.formName} processed.`,
      });
      dismissTimerRef.current = setTimeout(() => setAlarmFeedback(null), res.partial ? 8000 : 5000);
    } catch (err) {
      setAlarmFeedback({
        type: 'error',
        message: err.message || 'Unable to send compliance alert. Try again or check client contact details.',
      });
    } finally {
      setSendingAlarmFor(null);
    }
  };

  return { sendingAlarmFor, alarmFeedback, sendAlarm };
};

export const ComplianceAlarmBanner = ({ feedback, className = '' }) => {
  if (!feedback?.message) return null;
  const isError = feedback.type === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={`p-2.5 rounded-lg text-xs border ${FEEDBACK_STYLES[feedback.type] || FEEDBACK_STYLES.error} ${className}`.trim()}
    >
      {feedback.message}
    </div>
  );
};

export const SendComplianceAlarmButton = ({ item, sendingAlarmFor, onSend }) => {
  const isSending = sendingAlarmFor === item.formName;
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
      onClick={() => onSend(item)}
      disabled={isSending}
      aria-label={`Send statutory alert for ${item.formName}`}
      title="Send statutory compliance alert via email and WhatsApp"
    >
      <Bell className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{isSending ? 'Sending…' : 'Send alert'}</span>
    </button>
  );
};
