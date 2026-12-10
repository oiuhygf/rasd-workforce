// Supabase REST + Auth helpers for Cloudflare Pages Functions
const enc = new TextEncoder();

// --- Base64 ---
export function b64(bytes) {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function unb64(str) {
  return Uint8Array.from(atob(str), c => c.charCodeAt(0));
}

// --- Supabase REST ---
const sbHeaders = (env, extra = {}) => ({
  apikey: env.SUPABASE_SERVICE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
  'Content-Type': 'application/json',
  Prefer: 'return=representation',
  ...extra,
});
const base = (env) => `${env.SUPABASE_URL}/rest/v1`;

export async function sbSelect(env, table, { select = '*', where = '', order = '', limit = '', offset = '', single = false } = {}) {
  let url = `${base(env)}/${table}?select=${select}`;
  if (where) url += `&${where}`;
  if (order) url += `&order=${order}`;
  if (limit) url += `&limit=${limit}`;
  if (offset) url += `&offset=${offset}`;
  const res = await fetch(url, { headers: sbHeaders(env) });
  const data = await res.json();
  if (!res.ok) throw new Error(typeof data === 'object' ? data.message || JSON.stringify(data) : String(data));
  return single ? (Array.isArray(data) ? data[0] || null : data) : data;
}

export async function sbInsert(env, table, rows) {
  const arr = Array.isArray(rows) ? rows : [rows];
  const res = await fetch(`${base(env)}/${table}`, {
    method: 'POST', headers: sbHeaders(env), body: JSON.stringify(arr),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(typeof data === 'object' ? data.message || JSON.stringify(data) : String(data));
  return Array.isArray(rows) ? data : data[0];
}

export async function sbUpdate(env, table, where, data) {
  const res = await fetch(`${base(env)}/${table}?${where}`, {
    method: 'PATCH', headers: sbHeaders(env), body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(typeof result === 'object' ? result.message || JSON.stringify(result) : String(result));
  return result;
}

export async function sbDelete(env, table, where) {
  const res = await fetch(`${base(env)}/${table}?${where}`, { method: 'DELETE', headers: sbHeaders(env) });
  return res.ok;
}

// --- Password hashing (PBKDF2 via Web Crypto) ---
export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 25000, hash: 'SHA-256' }, key, 256);
  return `${b64(salt)}:${b64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [saltB64, hashB64] = String(stored).split(':');
    const salt = unb64(saltB64); const expected = unb64(hashB64);
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 25000, hash: 'SHA-256' }, key, 256);
    const actual = new Uint8Array(bits);
    if (actual.length !== expected.length) return false;
    let diff = 0; for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(str));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

// --- Date helpers (Asia/Baghdad) ---
export function todayInBaghdad() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function weekStartFor(date) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 1) % 7));
  return d.toISOString().slice(0, 10);
}
export function shiftDate(date, days) {
  const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// --- Response helpers ---
export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private', ...extraHeaders },
  });
}
export function apiError(message, status = 400, code = 'ERROR') {
  return json({ error: message, code }, status);
}

// --- Session helpers ---
export function getCookie(request, name) {
  const cookies = request.headers.get('cookie') || '';
  return cookies.split(';').map(c => c.trim()).find(c => c.startsWith(name + '='))?.slice(name.length + 1);
}
export function setSessionCookie(token, maxAge = 43200) {
  return `rasd_session=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}
export function clearSessionCookie() {
  return 'rasd_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict';
}
