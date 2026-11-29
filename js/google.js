// Google sign-in for the whole app (Google Identity Services, token model).
// One sign-in covers your data file in Google Drive and reading AdSense payments.
// The access token lasts about an hour. It's kept in this browser so a reload doesn't
// ask again, and it's only ever sent to Google.

// Not a secret: it only works from the web addresses listed in Google Cloud.
export const CLIENT_ID = '279931353283-5i3ej1eoi1bgh3ui8u7cq12kog0260jr.apps.googleusercontent.com';

export const SCOPES = {
  drive: 'https://www.googleapis.com/auth/drive.file', // only files this app created
  adsense: 'https://www.googleapis.com/auth/adsense.readonly',
  email: 'email',
};
const LOGIN_SCOPES = ['openid', SCOPES.email, SCOPES.drive, SCOPES.adsense];

const TOKEN_KEY = 'edg.google.v1';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

export class SignInNeeded extends Error {
  constructor(message = 'Sign in with Google to sync.') {
    super(message);
    this.kind = 'signin';
  }
}

let gisPromise = null;
export function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gisPromise = null; reject(new Error('Couldn’t load Google sign-in. Check your connection or ad blocker.')); };
    document.head.appendChild(s);
  });
  return gisPromise;
}

function readToken() {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch { return null; }
}
function writeToken(t) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage blocked: token lives in memory only */ }
  memToken = t;
}
let memToken = readToken();

export function currentEmail() {
  return (memToken || readToken())?.email || '';
}

function valid(t, scopes) {
  return t && t.expires > Date.now() + 60000 && scopes.every((s) => (t.scopes || []).includes(s));
}

// Returns a token without any popup, or throws SignInNeeded.
export function tokenNow(scopes = [SCOPES.drive]) {
  const t = memToken || readToken();
  if (valid(t, scopes)) return t.value;
  throw new SignInNeeded(t ? 'Your Google sign-in has expired. Sign in again to sync.' : undefined);
}

// Opens Google's popup. Call it straight from a click, or the browser may block the popup.
// hint: the email to sign in with. scopes: extra scopes on top of what was already granted.
export async function signIn({ hint = '', scopes = LOGIN_SCOPES } = {}) {
  await loadGis();
  const resp = await new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: scopes.join(' '),
      include_granted_scopes: true,
      login_hint: hint || undefined,
      prompt: '',
      callback: (r) => (r.error ? reject(new Error(`Google sign-in failed: ${r.error_description || r.error}`)) : resolve(r)),
      error_callback: (err) => {
        reject(new Error(err?.type === 'popup_closed' ? 'The Google window was closed before you finished.'
          : err?.type === 'popup_failed_to_open' ? 'Your browser blocked the Google popup. Allow popups for this site and try again.'
            : `Google sign-in failed (${err?.type || 'unknown'}).`));
      },
    });
    client.requestAccessToken();
  });
  const granted = String(resp.scope || '').split(/\s+/).filter(Boolean);
  let email = '';
  try {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${resp.access_token}` } });
    if (r.ok) email = (await r.json()).email || '';
  } catch { /* email is nice to have */ }
  const t = { value: resp.access_token, expires: Date.now() + (Number(resp.expires_in) || 3600) * 1000, scopes: granted, email };
  writeToken(t);
  return t;
}

export function hasScope(scope) {
  return ((memToken || readToken())?.scopes || []).includes(scope);
}

// Forget a token Google has rejected (revoked or expired early).
export function dropToken() {
  writeToken(null);
}
