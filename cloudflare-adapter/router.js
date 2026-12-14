// Cloudflare-compatible, free-only OpenAI-compatible provider router.
// This is an isolated adapter prototype; it is not wired into the production Worker.

export const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

export function parseRetryAfterMs(value, now = Date.now()) {
  if (!value) return undefined;
  const raw = String(value).trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.min(Math.round(Number(raw) * 1000), MAX_RETRY_AFTER_MS);
  }
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(Math.max(0, timestamp - now), MAX_RETRY_AFTER_MS);
}

export function isFailoverStatus(status) {
  return status === 401 || status === 402 || status === 403 ||
    status === 404 || status === 408 || status === 409 ||
    status === 410 || status === 413 || status === 422 ||
    status === 429 || status >= 500;
}

function safeEndpoint(provider, allowedHosts) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.enabled !== true || provider.costClass !== 'free') return false;
  if (provider.freeTierVerified !== true) return false;
  if (provider.requiresPaymentMethod === true || provider.requiresCard === true) return false;
  if (typeof provider.id !== 'string' || !provider.id.trim()) return false;
  if (typeof provider.model !== 'string' || !provider.model.trim()) return false;
  if (typeof provider.apiKey !== 'string' || !provider.apiKey.trim()) return false;
  try {
    const url = new URL(provider.baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return false;
    if (!Array.isArray(allowedHosts) || !allowedHosts.includes(url.hostname.toLowerCase())) return false;
    return true;
  } catch {
    return false;
  }
}

export function selectFreeProviders(providers, allowedHosts = []) {
  if (!Array.isArray(providers)) return [];
  return providers
    .filter(provider => safeEndpoint(provider, allowedHosts))
    .slice()
    .sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100));
}

function makeProviderError(message, status, retryAfterMs) {
  const error = new Error(String(message || 'Provider request failed').slice(0, 240));
  if (Number.isInteger(status)) error.status = status;
  if (Number.isFinite(retryAfterMs)) error.retryAfterMs = retryAfterMs;
  return error;
}

async function callOne(provider, messages, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  try {
    const base = provider.baseUrl.endsWith('/') ? provider.baseUrl : provider.baseUrl + '/';
    const endpoint = new URL('chat/completions', base);
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Authorization': 'Bearer ' + provider.apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        stream: false
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const retryAfterMs = parseRetryAfterMs(response.headers?.get('retry-after'));
      const message = payload?.error?.message || payload?.message || ('HTTP ' + response.status);
      throw makeProviderError(message, response.status, retryAfterMs);
    }
    const content = payload?.choices?.[0]?.message?.content;
    const reply = typeof content === 'string'
      ? content.trim()
      : Array.isArray(content)
        ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n').trim()
        : '';
    if (!reply) throw makeProviderError('Provider returned an empty completion', 502);
    return { provider: provider.id, model: payload?.model || provider.model, reply };
  } finally {
    clearTimeout(timer);
  }
}

export async function routeFreeProviders({
  providers,
  allowedHosts,
  messages,
  fetchImpl = fetch,
  timeoutMs = 45000
}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError('messages must be a non-empty array');
  }
  const candidates = selectFreeProviders(providers, allowedHosts);
  if (!candidates.length) {
    throw new Error('No verified, free-only provider is configured');
  }

  const attempts = [];
  for (const provider of candidates) {
    try {
      const result = await callOne(provider, messages, fetchImpl, timeoutMs);
      return {
        ...result,
        attempts: attempts.length + 1,
        route: [...attempts.map(item => item.provider), provider.id],
        fallbackUsed: attempts.length > 0
      };
    } catch (error) {
      const status = Number(error?.status || 0);
      attempts.push({
        provider: provider.id,
        status: status || null,
        retryAfterMs: Number.isFinite(error?.retryAfterMs) ? error.retryAfterMs : null
      });
      if (status && !isFailoverStatus(status)) {
        const fatal = new Error('Provider rejected the request; no further fallback was attempted.');
        fatal.status = status;
        fatal.attempts = attempts;
        throw fatal;
      }
    }
  }

  const exhausted = new Error('All configured free providers are unavailable or exhausted.');
  exhausted.attempts = attempts;
  throw exhausted;
}
