function parseExtensionOrigin(origin) {
  const m = String(origin || '').trim().match(/^(chrome-extension|moz-extension):\/\/([a-z0-9_-]{1,64})$/i);
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), id: m[2].toLowerCase() };
}

function isAutoPairOriginAllowed(origin, settings = {}, fixedId = null) {
  const parsed = parseExtensionOrigin(origin);
  if (!parsed) return false; // Never allow http(s) web pages or non-extension origins

  const policy = settings.autoPairPolicy || 'fixed-only';
  if (policy === 'any-extension') return true;

  const allowedIds = new Set((settings.allowedExtensionIds || []).map(x => String(x).toLowerCase().trim()).filter(Boolean));
  if (fixedId) allowedIds.add(fixedId.toLowerCase());
  if (policy === 'fixed-only') return Boolean(fixedId) && parsed.id === fixedId.toLowerCase();
  return allowedIds.has(parsed.id);
}

// Origin check for /api/ext/ping & /api/ext/push:
// - Extension origins must satisfy the same policy (default fixed-only), even when the token matches.
// - Loopback UI origins must match the exact gateway port (never http://127.0.0.1.evil.com or arbitrary local ports).
// - Empty Origin (local non-browser tools holding the token) is only allowed on actual requests, never preflight.
function isBridgeOriginAllowed(origin, settings = {}, fixedId = null, port = null, { allowEmptyOrigin = false } = {}) {
  const raw = String(origin || '').trim();
  if (!raw) return allowEmptyOrigin;
  const p = Number(port);
  if (Number.isInteger(p) && p >= 1 && p <= 65535) {
    if (raw === `http://127.0.0.1:${p}` || raw === `http://localhost:${p}`) return true;
  }
  if (/^https?:\/\//i.test(raw)) return false;
  return isAutoPairOriginAllowed(raw, settings, fixedId);
}

module.exports = { parseExtensionOrigin, isAutoPairOriginAllowed, isBridgeOriginAllowed };
