// Google sign-in by full-page redirect (OAuth 2.0 implicit flow for browser apps).
// A redirect works where popups are blocked (phones, in-app browsers). The access token
// lives only in this tab's sessionStorage and expires after about an hour.
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const KEY = 'warranty-vault.gtoken';
const STATE_KEY = 'warranty-vault.gstate';

export const redirectUri = () => location.origin + location.pathname;

export function getToken() {
  try {
    const t = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return t && Date.now() < t.expiry ? t.token : null;
  } catch { return null; }
}

export function clearToken() {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}

// Sends the person to Google. They come back to this page with the token in the URL hash.
export function startSignIn(clientId) {
  if (!clientId) throw new Error('Add a Google client ID in Settings first.');
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  sessionStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

/**
 * Call once on page load. If Google just sent the person back, keeps the token,
 * cleans the address bar and returns {ok:true}; on a refusal returns {ok:false, error};
 * otherwise null.
 */
export function takeRedirectResult() {
  const h = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(h)) return null;
  const p = new URLSearchParams(h);
  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  history.replaceState(null, '', location.pathname + location.search + '#find');
  if (p.get('error')) {
    return { ok: false, error: p.get('error') === 'access_denied' ? 'Gmail access was not allowed, so nothing was read.' : `Google sign-in failed (${p.get('error')}).` };
  }
  if (!expected || p.get('state') !== expected) return { ok: false, error: 'Google sign-in could not be verified. Please try again.' };
  sessionStorage.setItem(KEY, JSON.stringify({ token: p.get('access_token'), expiry: Date.now() + (Number(p.get('expires_in') || 3600) - 60) * 1000 }));
  return { ok: true };
}
