const SAFE_RETRY_METHODS = new Set(['get', 'head', 'options']);

export const hasIdempotencyKeyHeader = (headers) => {
  if (!headers) return false;
  if (typeof headers.has === 'function') {
    return Boolean(headers.has('Idempotency-Key') || headers.has('idempotency-key'));
  }
  return Object.keys(headers).some(
    (headerName) => headerName.toLowerCase() === 'idempotency-key' && Boolean(headers[headerName])
  );
};

export const isNetworkRetryEligible = (requestConfig) => {
  if (!requestConfig || requestConfig.metadata?.retryOnNetworkError === false) {
    return false;
  }
  const method = String(requestConfig.method || 'get').toLowerCase();
  if (SAFE_RETRY_METHODS.has(method)) {
    return true;
  }
  return Boolean(requestConfig.metadata?.callerIdempotent || requestConfig.metadata?.retrySafe);
};
