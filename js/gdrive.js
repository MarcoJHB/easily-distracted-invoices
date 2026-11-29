// Reads and writes the ledger as one JSON file in your Google Drive.
// The app only asks for the "drive.file" permission, so it can see the files it created
// and nothing else in your Drive. Same interface as github.js: loadFile / saveFile.

import { GitHubError as SyncError } from './github.js';
import { tokenNow, dropToken, SignInNeeded } from './google.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
export const FILE_NAME = 'Easily Distracted Invoices – data.json';
const MARK = { key: 'edgLedger', value: '1' };

async function call(url, opts = {}) {
  const token = tokenNow(); // throws SignInNeeded
  let res;
  try {
    res = await fetch(url, { cache: 'no-store', ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  } catch {
    throw new SyncError('Could not reach Google Drive. Check your connection.', 0, 'network');
  }
  if (res.ok) return res;
  let msg = '';
  try { msg = (await res.json())?.error?.message || ''; } catch { /* ignore */ }
  if (res.status === 401) {
    dropToken();
    throw new SignInNeeded('Your Google sign-in has expired. Sign in again to sync.');
  }
  if (res.status === 403 && /has not been used|is disabled/i.test(msg)) {
    throw new SyncError('The Google Drive API isn’t switched on for this app’s Google Cloud project.', 403, 'other');
  }
  if (res.status === 403) throw new SyncError(`Google Drive refused access: ${msg || 'sign in again and allow Drive access'}.`, 403, 'other');
  if (res.status === 404) throw new SyncError('Your data file was not found in Google Drive (was it deleted?).', 404, 'notfound');
  throw new SyncError(`Google Drive error ${res.status}${msg ? `: ${msg}` : ''}`, res.status, 'other');
}

// The data file's id, or null when there isn't one yet.
export async function findFile() {
  const q = `appProperties has { key='${MARK.key}' and value='${MARK.value}' } and trashed=false`;
  const res = await call(`${API}?spaces=drive&orderBy=modifiedTime desc&fields=files(id,version,modifiedTime)&q=${encodeURIComponent(q)}`);
  const j = await res.json();
  return j.files?.[0]?.id || null;
}

async function version(id) {
  const res = await call(`${API}/${encodeURIComponent(id)}?fields=version,trashed`);
  const j = await res.json();
  if (j.trashed) throw new SyncError('Your data file is in the Google Drive bin. Restore it from the bin, then try again.', 404, 'notfound');
  return String(j.version);
}

// Returns { data, sha } or null when there's no file yet. Sets conn.fileId when found.
export async function loadFile(conn) {
  if (!conn.fileId) conn.fileId = await findFile();
  if (!conn.fileId) return null;
  let v;
  try {
    v = await version(conn.fileId);
  } catch (e) {
    if (e.kind !== 'notfound') throw e;
    conn.fileId = await findFile(); // moved or replaced: look again
    if (!conn.fileId) return null;
    v = await version(conn.fileId);
  }
  const res = await call(`${API}/${encodeURIComponent(conn.fileId)}?alt=media`);
  let data;
  try {
    data = JSON.parse(await res.text());
  } catch {
    throw new SyncError('The data file in Google Drive is not valid JSON, so nothing was changed.', 0, 'other');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new SyncError('The data file in Google Drive doesn’t look like invoice data, so nothing was changed.', 0, 'other');
  }
  return { data, sha: v };
}

// Writes the file. sha is the version from the last load/save (null to create).
export async function saveFile(conn, data, sha) {
  const body = JSON.stringify(data, null, 2);
  if (!conn.fileId || !sha) {
    if (conn.fileId && !sha) throw new SyncError('The data file changed in Google Drive since it was loaded.', 409, 'conflict');
    const boundary = `edg${Math.random().toString(36).slice(2)}`;
    const meta = { name: FILE_NAME, mimeType: 'application/json', appProperties: { [MARK.key]: MARK.value } };
    const multipart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const res = await call(`${UPLOAD}?uploadType=multipart&fields=id,version`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: multipart,
    });
    const j = await res.json();
    conn.fileId = j.id;
    return { sha: String(j.version) };
  }
  // Drive has no "only if unchanged" upload, so check the version right before writing.
  const now = await version(conn.fileId);
  if (now !== sha) throw new SyncError('The data file changed in Google Drive since it was loaded.', 409, 'conflict');
  const res = await call(`${UPLOAD}/${encodeURIComponent(conn.fileId)}?uploadType=media&fields=version`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  const j = await res.json();
  return { sha: String(j.version) };
}
