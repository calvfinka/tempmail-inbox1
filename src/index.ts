/* GoWithDME Temp Mail - Worker
   - email():  simpan email masuk ke KV, beri kategori, patuhi batas & daftar blokir
   - fetch():  API publik (/api/inbox, /api/clear) + API admin (POST /admin, khusus Pemilik) + halaman statis */

import { FILE_MAX, binStr, decodeWords, extractCode, parseEmail, type Att, type Link, type Parsed } from "./mime";

export interface Env {
  TEMPMAIL_KV: KVNamespace;
  ASSETS: Fetcher;
  MAIL_DOMAIN: string; // domain utama (bawaan)
  MAIL_DOMAINS?: string; // daftar domain dipisah koma; bila kosong hanya MAIL_DOMAIN
  ADMIN_ORIGIN: string;
  STATS?: D1Database; // statistik kunjungan (angka agregat saja)
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  // Pembatas laju (opsional: bila binding tidak ada, pembatasan dilewati)
  RL_IP?: Limiter; // semua /api dan /admin, per IP
  RL_ADDR?: Limiter; // baca kotak/pesan/lampiran, per alamat email
  RL_WRITE?: Limiter; // hapus / kosongkan, per IP
  RL_MAIL?: Limiter; // email masuk, per alamat penerima
}
export interface Limiter {
  limit(o: { key: string }): Promise<{ success: boolean }>;
}

/* Domain email yang dilayani. Tambah domain baru: aktifkan Email Routing (catch-all ke Worker ini) di domain itu, lalu tambahkan ke MAIL_DOMAINS. */
export function mailDomains(env: { MAIL_DOMAIN: string; MAIL_DOMAINS?: string }): string[] {
  const out: string[] = [];
  const add = (d: string): void => {
    const x = d.trim().toLowerCase();
    if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(x) && out.indexOf(x) < 0) out.push(x);
  };
  add(env.MAIL_DOMAIN || "");
  String(env.MAIL_DOMAINS || "").split(",").forEach(add);
  return out;
}
export function isOurs(env: { MAIL_DOMAIN: string; MAIL_DOMAINS?: string }, addr: string): boolean {
  const i = addr.lastIndexOf("@");
  return i > 0 && mailDomains(env).indexOf(addr.slice(i + 1)) > -1;
}

export type Cat = "otp" | "verify" | "promo" | "other";

/* Entri ringan di daftar kotak masuk (inbox:<alamat>) */
export interface Entry {
  v: 3;
  id: string;
  from: string; // alamat pengirim (header From)
  name: string; // nama tampilan pengirim
  to: string;
  subject: string;
  cat: Cat;
  at: number;
  code: string;
  snip: string;
  att: number;
  html: boolean;
}
/* Isi pesan lengkap (msg:<alamat>:<id>) */
export interface Body {
  text: string;
  html: string;
  links: Link[];
  atts: Att[];
  auth: Parsed["auth"];
  to: string;
  date: string;
  replyTo: string;
  size: number;
  cut: boolean;
}

export interface Settings {
  enabled: boolean;
  maxPerInbox: number; // pesan teratas yang disimpan per alamat
  ttlHours: number; // jam sampai kotak hilang sejak pesan terakhir
  maxBodyKB: number; // batas isi pesan yang disimpan
  blocked: string[]; // alamat / domain pengirim yang ditolak
  reserved: string[]; // nama depan alamat yang tidak boleh dipakai
}

export const DEFAULTS: Settings = {
  enabled: true,
  maxPerInbox: 20,
  ttlHours: 24,
  maxBodyKB: 30,
  blocked: [],
  reserved: ["admin", "administrator", "info", "postmaster", "abuse", "support", "noreply", "no-reply", "hostmaster", "webmaster", "root"],
};

const LIMITS = {
  maxPerInbox: [1, 50],
  ttlHours: [1, 72],
  maxBodyKB: [5, 100],
} as const;

const clamp = (v: unknown, [lo, hi]: readonly [number, number], d: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

const list = (v: unknown, max: number, re: RegExp): string[] => {
  const arr = Array.isArray(v) ? v : String(v || "").split(/[\s,;]+/);
  const out: string[] = [];
  for (const x of arr) {
    const s = String(x || "").trim().toLowerCase();
    if (s && s.length <= 100 && re.test(s) && out.indexOf(s) < 0) out.push(s);
    if (out.length >= max) break;
  }
  return out;
};

export function cleanSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: r.enabled === undefined ? true : !!r.enabled,
    maxPerInbox: clamp(r.maxPerInbox, LIMITS.maxPerInbox, DEFAULTS.maxPerInbox),
    ttlHours: clamp(r.ttlHours, LIMITS.ttlHours, DEFAULTS.ttlHours),
    maxBodyKB: clamp(r.maxBodyKB, LIMITS.maxBodyKB, DEFAULTS.maxBodyKB),
    blocked: list(r.blocked, 200, /^(@?[a-z0-9.-]+\.[a-z]{2,}|[^\s@]+@[^\s@]+\.[a-z]{2,})$/),
    reserved: list(r.reserved === undefined ? DEFAULTS.reserved : r.reserved, 100, /^[a-z0-9._-]{1,30}$/),
  };
}

/* ---------- klasifikasi ---------- */
export function classify(subject: string, raw: string): Cat {
  const s = (subject || "").toLowerCase();
  const head = (raw || "").slice(0, 6000).toLowerCase();
  const t = s + "\n" + head;
  if (
    /\b(otp|one[- ]time (code|password|passcode)|verification code|security code|login code|passcode)\b/.test(t) ||
    /(kode|code|pin)\s*(verifikasi|otp|keamanan|masuk|login)?[^\d\n]{0,40}\b\d{4,8}\b/.test(s) ||
    /\b\d{4,8}\b[^\n]{0,30}(is your|adalah kode)/.test(s)
  ) return "otp";
  if (/(verif|confirm|konfirmasi|activate|aktivasi|magic link|secure link|sign[- ]?in|log[- ]?in|masuk|reset|password|kata sandi|welcome|selamat datang)/.test(s)) return "verify";
  if (/(promo|diskon|discount|% off|sale\b|offer|penawaran|newsletter|weekly|digest|deal|voucher|cashback|gratis|free\b)/.test(s)) return "promo";
  if (/\b(otp|verification code|kode verifikasi)\b/.test(head)) return "otp";
  return "other";
}

/* ---------- util ---------- */
const CORS_PUBLIC: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Expose-Headers": "X-Limit-Max, X-Ttl-Hours, Retry-After",
};

const json = (data: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });

const ip = (req: Request): string => req.headers.get("cf-connecting-ip") || "anon";

/* Pembatas laju. Bila binding tidak ada atau gagal, izinkan (fail open) agar layanan tidak ikut mati. */
export async function allowed(l: Limiter | undefined, key: string): Promise<boolean> {
  if (!l) return true;
  try {
    return (await l.limit({ key })).success;
  } catch (_) {
    return true;
  }
}
const tooMany = (extra: Record<string, string> = CORS_PUBLIC): Response => json({ error: "rate_limited" }, 429, { ...extra, "Retry-After": "30" });

const day = (t = Date.now()): string => new Date(t).toISOString().slice(0, 10);

let cache: { at: number; v: Settings } | null = null;
export async function getSettings(env: Env, fresh = false): Promise<Settings> {
  if (!fresh && cache && Date.now() - cache.at < 30000) return cache.v;
  let v = DEFAULTS;
  try {
    const s = await env.TEMPMAIL_KV.get("cfg:settings");
    if (s) v = cleanSettings(JSON.parse(s));
  } catch (_) {}
  cache = { at: Date.now(), v };
  return v;
}

function isBlocked(from: string, blocked: string[]): boolean {
  const f = (from || "").toLowerCase();
  const dom = f.split("@")[1] || "";
  return blocked.some((b) => {
    if (b.indexOf("@") > 0) return f === b;
    const d = b.replace(/^@/, "");
    return dom === d || dom.endsWith("." + d);
  });
}

async function bump(env: Env, field: Cat | "blocked"): Promise<void> {
  const key = "stat:" + day();
  try {
    const cur = JSON.parse((await env.TEMPMAIL_KV.get(key)) || "{}") as Record<string, number>;
    cur.total = (cur.total || 0) + (field === "blocked" ? 0 : 1);
    cur[field] = (cur[field] || 0) + 1;
    await env.TEMPMAIL_KV.put(key, JSON.stringify(cur), { expirationTtl: 60 * 60 * 24 * 40 });
  } catch (_) {}
}

/* ---------- pesan ---------- */
const ID_RE = /^[a-z0-9]{3,24}$/;
const snipOf = (t: string): string => t.replace(/\s+/g, " ").trim().slice(0, 140);

function safeParse(raw: string): Parsed {
  try {
    return parseEmail(raw);
  } catch (_) {
    const i = raw.search(/\r?\n\r?\n/);
    return { subject: "", name: "", addr: "", to: "", date: "", replyTo: "", text: (i < 0 ? raw : raw.slice(i)).trim().slice(0, 20000), html: "", links: [], atts: [], auth: { dkim: "", spf: "", dmarc: "" } };
  }
}

function makeEntry(p: Parsed, o: { id: string; at: number; to: string; envFrom: string; subject: string; cat: Cat }): Entry {
  return {
    v: 3,
    id: o.id,
    from: p.addr || o.envFrom,
    name: p.name || (p.addr || o.envFrom).split("@")[0],
    to: o.to,
    subject: o.subject,
    cat: o.cat,
    at: o.at,
    code: extractCode(o.subject, p.text, o.cat === "otp"),
    snip: snipOf(p.text),
    att: p.atts.length,
    html: !!p.html,
  };
}

function makeBody(p: Parsed, size: number, cap: { text: number; html: number }): Body {
  const cut = p.text.length > cap.text || p.html.length > cap.html;
  return { text: p.text.slice(0, cap.text), html: p.html.slice(0, cap.html), links: p.links, atts: p.atts, auth: p.auth, to: p.to, date: p.date, replyTo: p.replyTo, size, cut };
}

/* Pesan lama (sebelum v3) menyimpan email mentah di field "text". Ubah saat dibaca. */
function upgrade(x: Record<string, unknown>): { entry: Entry; parsed: Parsed } {
  const p = safeParse(String(x.text || ""));
  const subject = p.subject || decodeWords(String(x.subject || "")) || "No Subject";
  const cat = (["otp", "verify", "promo", "other"].indexOf(String(x.cat)) > -1 ? x.cat : classify(subject, p.text)) as Cat;
  return { entry: makeEntry(p, { id: String(x.id), at: Number(x.at) || 0, to: String(x.to || ""), envFrom: String(x.from || ""), subject, cat }), parsed: p };
}

async function readIndex(env: Env, e: string): Promise<Array<Record<string, unknown>>> {
  try {
    const a = JSON.parse((await env.TEMPMAIL_KV.get("inbox:" + e)) || "[]");
    return Array.isArray(a) ? a : [];
  } catch (_) {
    return [];
  }
}

/* Hapus isi satu pesan beserta lampirannya. n = jumlah lampiran di entri (0 = tak perlu cek). */
function dropMsg(env: Env, e: string, id: string, n: number): Promise<unknown>[] {
  const jobs: Promise<unknown>[] = [env.TEMPMAIL_KV.delete("msg:" + e + ":" + id)];
  for (let k = 0; k < Math.min(Number(n) || 0, FILE_MAX); k++) jobs.push(env.TEMPMAIL_KV.delete("att:" + e + ":" + id + ":" + k));
  return jobs;
}

async function wipe(env: Env, e: string): Promise<void> {
  const all = await readIndex(env, e);
  await Promise.all(all.flatMap((x) => dropMsg(env, e, String(x.id), Number(x.att))));
  await env.TEMPMAIL_KV.delete("inbox:" + e);
}

/* Nama berkas aman untuk header unduhan (tanpa karakter kontrol, garis miring, atau tanda kutip). */
export function dispositionOf(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f\\/"<>|:*?]/g, "_").trim().slice(0, 120) || "attachment";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/%/g, "_");
  return 'attachment; filename="' + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(clean);
}

/* ---------- kunjungan ---------- */
async function hit(req: Request, env: Env): Promise<Response> {
  const p = new URL(req.url).searchParams.get("p") || "";
  const page = ["/", "/id/", "/es/", "/pt/"].includes(p) ? p : "lain";
  const country = String((req as Request & { cf?: { country?: string } }).cf?.country || "??");
  try {
    await env.STATS?.prepare("INSERT INTO hits (day, country, page, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, country, page) DO UPDATE SET n = n + 1").bind(day(), country, page).run();
  } catch (_) {}
  return new Response(null, { status: 204 });
}

async function visits(env: Env) {
  if (!env.STATS) return { error: "Database STATS belum dipasang" };
  const since = day(Date.now() - 29 * 86400000);
  const q = async (col: "day" | "country" | "page", tail: string) =>
    (await env.STATS!.prepare(`SELECT ${col} AS k, SUM(n) AS n FROM hits WHERE day >= ?1 GROUP BY ${col} ${tail}`).bind(since).all()).results;
  return { days: await q("day", "ORDER BY k DESC"), countries: await q("country", "ORDER BY n DESC LIMIT 15"), pages: await q("page", "ORDER BY n DESC") };
}

/* ---------- admin ---------- */
async function isOwner(req: Request, env: Env): Promise<boolean> {
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  try {
    const r = await fetch(env.SUPABASE_URL + "/rest/v1/rpc/email_notif_get", {
      method: "POST",
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: auth, "content-type": "application/json" },
      body: "{}",
    });
    return r.ok; // RPC ini menolak akun selain Pemilik
  } catch (_) {
    return false;
  }
}

async function admin(req: Request, env: Env): Promise<Response> {
  const cors = { "Access-Control-Allow-Origin": env.ADMIN_ORIGIN, Vary: "Origin" };
  const reply = (d: unknown, s = 200) => json(d, s, cors);
  if (req.headers.get("origin") !== env.ADMIN_ORIGIN) return reply({ error: "tidak diizinkan" }, 403);
  if (!(await isOwner(req, env))) return reply({ error: "Hanya Pemilik. Coba masuk ulang." }, 403);
  let b: Record<string, unknown> = {};
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch (_) {
    return reply({ error: "Permintaan tidak valid." }, 400);
  }

  switch (b.aksi) {
    case "kunjungan":
      return reply(await visits(env));
    case "ringkas": {
      const days: string[] = [];
      for (let i = 0; i < 7; i++) days.push(day(Date.now() - i * 86400000));
      const stats = await Promise.all(
        days.map(async (d) => {
          const v = JSON.parse((await env.TEMPMAIL_KV.get("stat:" + d)) || "{}") as Record<string, number>;
          return { day: d, total: v.total || 0, otp: v.otp || 0, verify: v.verify || 0, promo: v.promo || 0, other: v.other || 0, blocked: v.blocked || 0 };
        }),
      );
      const l = await env.TEMPMAIL_KV.list({ prefix: "inbox:", limit: 1000 });
      return reply({ stats, active: l.keys.length, more: !l.list_complete, settings: await getSettings(env, true) });
    }
    case "kotak": {
      const l = await env.TEMPMAIL_KV.list({ prefix: "inbox:", limit: 100, cursor: typeof b.cursor === "string" ? b.cursor : undefined });
      const rows = l.keys.map((k) => {
        const m = (k.metadata || {}) as Record<string, unknown>;
        return { email: k.name.slice(6), n: m.n || 0, last: m.last || 0, from: m.from || "", cat: m.cat || "other", expires: k.expiration ? k.expiration * 1000 : 0 };
      });
      rows.sort((a, c) => Number(c.last) - Number(a.last));
      return reply({ rows, cursor: l.list_complete ? null : (l as { cursor?: string }).cursor || null });
    }
    case "buka": {
      const e = String(b.email || "").trim().toLowerCase();
      if (!isOurs(env, e)) return reply({ error: "Alamat tidak dikenal." }, 400);
      const all = JSON.parse((await env.TEMPMAIL_KV.get("inbox:" + e)) || "[]") as Array<Record<string, unknown>>;
      // Admin hanya melihat metadata (tanpa isi pesan), demi privasi pengguna.
      return reply({ mails: all.map((x) => ({ id: x.id, from: x.from, subject: x.subject, cat: x.cat, at: x.at })) });
    }
    case "hapus": {
      const e = String(b.email || "").trim().toLowerCase();
      if (!isOurs(env, e)) return reply({ error: "Alamat tidak dikenal." }, 400);
      await wipe(env, e);
      return reply({ ok: true });
    }
    case "atur_simpan": {
      const s = cleanSettings(b.settings);
      await env.TEMPMAIL_KV.put("cfg:settings", JSON.stringify(s));
      cache = { at: Date.now(), v: s };
      return reply({ ok: true, settings: s });
    }
    default:
      return reply({ error: "Aksi tidak dikenal." }, 400);
  }
}

/* ---------- handler ---------- */
export default {
  async email(m: ForwardableEmailMessage, env: Env): Promise<void> {
    if (!(await allowed(env.RL_MAIL, m.to.toLowerCase()))) return m.setReject("Terlalu banyak email ke alamat ini. Coba lagi nanti.");
    const cfg = await getSettings(env);
    const to = m.to.toLowerCase();
    const local = to.split("@")[0];
    if (!isOurs(env, to)) return m.setReject("Alamat tidak dikenal.");

    if (!cfg.enabled) return m.setReject("Layanan sedang dinonaktifkan.");
    if (cfg.reserved.indexOf(local) > -1) return m.setReject("Alamat tidak tersedia.");
    if (isBlocked(m.from, cfg.blocked)) {
      await bump(env, "blocked");
      return m.setReject("Pengirim diblokir.");
    }

    const buf = new Uint8Array(await new Response(m.raw).arrayBuffer());
    const p = safeParse(binStr(buf));
    // cek juga alamat di header From (alamat amplop sering berupa alamat bounce)
    if (p.addr && p.addr !== m.from.toLowerCase() && isBlocked(p.addr, cfg.blocked)) {
      await bump(env, "blocked");
      return m.setReject("Pengirim diblokir.");
    }

    const sub = p.subject || decodeWords(m.headers.get("subject") || "") || "No Subject";
    const cat = classify(sub, p.text);
    const at = Date.now();
    const id = at.toString(36) + Math.random().toString(36).slice(2, 5);
    const key = "inbox:" + to;
    const ttl = cfg.ttlHours * 3600;

    // isi lengkap disimpan terpisah supaya daftar kotak masuk tetap ringan
    const body = makeBody(p, buf.length, { text: cfg.maxBodyKB * 1000, html: cfg.maxBodyKB * 4000 });
    await env.TEMPMAIL_KV.put("msg:" + to + ":" + id, JSON.stringify(body), { expirationTtl: ttl });
    await Promise.all((p.files || []).map((b64, k) => env.TEMPMAIL_KV.put("att:" + to + ":" + id + ":" + k, b64, { expirationTtl: ttl })));

    const old = await readIndex(env, to);
    const list: Array<Record<string, unknown>> = [makeEntry(p, { id, at, to, envFrom: m.from, subject: sub, cat }) as unknown as Record<string, unknown>, ...old];
    const keep = list.slice(0, cfg.maxPerInbox);
    await Promise.all(list.slice(cfg.maxPerInbox).flatMap((x) => dropMsg(env, to, String(x.id), Number(x.att))));

    await env.TEMPMAIL_KV.put(key, JSON.stringify(keep), {
      expirationTtl: ttl,
      metadata: { n: keep.length, last: at, from: String(p.addr || m.from).slice(0, 120), cat },
    });
    await bump(env, cat);
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);

    if (u.pathname === "/api/hit" && req.method === "POST") {
      if (!(await allowed(env.RL_IP, ip(req)))) return tooMany({});
      return hit(req, env);
    }
    if (u.pathname === "/admin") {
      if (req.method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": env.ADMIN_ORIGIN,
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "authorization,content-type",
            Vary: "Origin",
          },
        });
      if (req.method !== "POST") return json({ error: "tidak diizinkan" }, 405);
      if (!(await allowed(env.RL_IP, ip(req)))) return tooMany({ "Access-Control-Allow-Origin": env.ADMIN_ORIGIN, Vary: "Origin" });
      return admin(req, env);
    }

    if (u.pathname.startsWith("/api/")) {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_PUBLIC });
      if (!(await allowed(env.RL_IP, ip(req)))) return tooMany();
      if (u.pathname === "/api/config" && req.method === "GET") {
        const d = mailDomains(env);
        return json({ domains: d, default: d[0] }, 200, { ...CORS_PUBLIC, "Cache-Control": "public, max-age=300" });
      }
      const e = (u.searchParams.get("email") || "").trim().toLowerCase();
      if (!e || !isOurs(env, e) || e.length > 80) return json({ error: "need ?email=" }, 400, CORS_PUBLIC);
      if (!(await allowed(env.RL_ADDR, e))) return tooMany();
      if (req.method === "POST" && !(await allowed(env.RL_WRITE, ip(req)))) return tooMany();
      const cfg = await getSettings(env);

      if (u.pathname === "/api/clear" && req.method === "POST") {
        await wipe(env, e);
        return json({ ok: true }, 200, CORS_PUBLIC);
      }
      if (u.pathname === "/api/delete" && req.method === "POST") {
        const id = u.searchParams.get("id") || "";
        if (!ID_RE.test(id)) return json({ error: "need ?id=" }, 400, CORS_PUBLIC);
        const all = await readIndex(env, e);
        const rest = all.filter((x) => String(x.id) !== id);
        const gone = all.find((x) => String(x.id) === id);
        await Promise.all(dropMsg(env, e, id, gone ? Number(gone.att) : FILE_MAX));
        if (!rest.length) await env.TEMPMAIL_KV.delete("inbox:" + e);
        else if (rest.length !== all.length) {
          const last = Math.max(...rest.map((x) => Number(x.at) || 0));
          await env.TEMPMAIL_KV.put("inbox:" + e, JSON.stringify(rest), { expirationTtl: cfg.ttlHours * 3600, metadata: { n: rest.length, last, from: String(rest[0].from || "").slice(0, 120), cat: String(rest[0].cat || "other") } });
        }
        return json({ ok: true }, 200, CORS_PUBLIC);
      }
      if (u.pathname === "/api/inbox") {
        const oldest = Date.now() - cfg.ttlHours * 3600 * 1000;
        const out = (await readIndex(env, e))
          .filter((x) => Number(x.at) > oldest)
          .map((x) => (x.v === 3 ? x : (upgrade(x).entry as unknown as Record<string, unknown>)));
        return new Response(JSON.stringify(out), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "X-Limit-Max": String(cfg.maxPerInbox),
            "X-Ttl-Hours": String(cfg.ttlHours),
            ...CORS_PUBLIC,
          },
        });
      }
      if (u.pathname === "/api/message") {
        const id = u.searchParams.get("id") || "";
        if (!ID_RE.test(id)) return json({ error: "need ?id=" }, 400, CORS_PUBLIC);
        const raw = await env.TEMPMAIL_KV.get("msg:" + e + ":" + id);
        if (raw) return new Response(raw, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_PUBLIC } });
        // pesan lama: isi mentah masih ada di indeks
        const legacy = (await readIndex(env, e)).find((x) => String(x.id) === id && x.v !== 3);
        if (legacy) {
          const { parsed } = upgrade(legacy);
          return json(makeBody(parsed, String(legacy.text || "").length, { text: cfg.maxBodyKB * 1000, html: cfg.maxBodyKB * 4000 }), 200, CORS_PUBLIC);
        }
        return json({ error: "expired" }, 404, CORS_PUBLIC);
      }
      if (u.pathname === "/api/attachment") {
        const id = u.searchParams.get("id") || "";
        const ks = u.searchParams.get("k") || "";
        if (!ID_RE.test(id) || !/^[0-9]$/.test(ks) || Number(ks) >= FILE_MAX) return json({ error: "need ?id=&k=" }, 400, CORS_PUBLIC);
        const [b64, meta] = await Promise.all([env.TEMPMAIL_KV.get("att:" + e + ":" + id + ":" + ks), env.TEMPMAIL_KV.get("msg:" + e + ":" + id)]);
        if (!b64) return json({ error: "expired" }, 404, CORS_PUBLIC);
        let name = "attachment";
        try {
          const a = ((JSON.parse(meta || "{}") as { atts?: Array<{ name?: string; k?: number }> }).atts || []).find((x) => x.k === Number(ks));
          if (a && a.name) name = a.name;
        } catch (_) {}
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Response(bytes, { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": dispositionOf(name), "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox", "Cache-Control": "no-store", ...CORS_PUBLIC } });
      }
      return json({ error: "not found" }, 404, CORS_PUBLIC);
    }
    return env.ASSETS.fetch(req);
  },
};
