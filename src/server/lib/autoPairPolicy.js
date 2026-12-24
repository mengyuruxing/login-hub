function parseExtensionOrigin(origin) {
  const m = String(origin || '').trim().match(/^(chrome-extension|moz-extension):\/\/([a-z0-9_-]{1,64})$/i);
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), id: m[2].toLowerCase() };
}

function isAutoPairOriginAllowed(origin, settings = {}, fixedId = null) {
  const parsed = parseExtensionOrigin(origin);
  if (!parsed) return false; // Never allow http(s) web pages or non-extension origins to auto-pair

  const policy = settings.autoPairPolicy || 'any-extension';
  if (policy === 'any-extension') return true;

  const allowedIds = new Set((settings.allowedExtensionIds || []).map(x => String(x).toLowerCase().trim()).filter(Boolean));
  if (fixedId) allowedIds.add(fixedId.toLowerCase());
  if (policy === 'fixed-only') return Boolean(fixedId) && parsed.id === fixedId.toLowerCase();
  return allowedIds.has(parsed.id);
}

module.exports = { parseExtensionOrigin, isAutoPairOriginAllowed };
