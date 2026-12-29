// Tiny HTTP client with a cookie jar per actor, for end-to-end checks on a private copy.
export const BASE = process.env.E2E_BASE || 'http://localhost:3200';
// These scripts create clinics, staff and patients. They run only against a private copy,
// never the live server (made-up phone numbers could belong to real people).
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error(`Refusing to run against ${BASE}: end-to-end scripts are for a private local copy only.`);
  process.exit(1);
}
export const results = [];

export class Actor {
  constructor(name) { this.name = name; this.cookies = {}; }
  async call(method, path, body, { expect } = {}) {
    const headers = { 'content-type': 'application/json', origin: BASE };
    const jar = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (jar) headers.cookie = jar;
    const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      this.cookies[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 200); }
    if (expect !== undefined && res.status !== expect) {
      throw new Error(`${this.name} ${method} ${path} -> ${res.status} (expected ${expect}): ${JSON.stringify(data).slice(0, 300)}`);
    }
    return { status: res.status, data };
  }
  get(p, o) { return this.call('GET', p, undefined, o); }
  post(p, b, o) { return this.call('POST', p, b ?? {}, o); }
  put(p, b, o) { return this.call('PUT', p, b ?? {}, o); }
}

export function check(id, label, ok, proof) {
  results.push({ id, label, result: ok ? 'PASS' : 'FAIL', proof });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${label}${proof ? '  | ' + proof : ''}`);
}

export async function step(id, label, fn) {
  try {
    const proof = await fn();
    check(id, label, true, proof);
    return true;
  } catch (e) {
    check(id, label, false, String(e.message || e).replace(/0?7\d{8}|254\d{9}/g, "[phone]").slice(0, 400));
    return false;
  }
}
