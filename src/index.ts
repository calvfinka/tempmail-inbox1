/* GoWithDME Temp Mail - Worker
   - email():  simpan email masuk ke KV, beri kategori, patuhi batas & daftar blokir
   - fetch():  API publik (/api/inbox, /api/clear) + API admin (POST /admin, khusus Pemilik) + halaman statis */

export interface Env {
  TEMPMAIL_KV: KVNamespace;
  ASSETS: Fetcher;
  MAIL_DOMAIN: string;
  ADMIN_ORIGIN: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
}

export type Cat = "otp" | "verify" | "promo" | "other";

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
  "Access-Control-Expose-Headers": "X-Limit-Max, X-Ttl-Hours",
};

const json = (data: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });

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
      if (!e.endsWith("@" + env.MAIL_DOMAIN)) return reply({ error: "Alamat tidak dikenal." }, 400);
      const all = JSON.parse((await env.TEMPMAIL_KV.get("inbox:" + e)) || "[]") as Array<Record<string, unknown>>;
      // Admin hanya melihat metadata (tanpa isi pesan), demi privasi pengguna.
      return reply({ mails: all.map((x) => ({ id: x.id, from: x.from, subject: x.subject, cat: x.cat, at: x.at })) });
    }
    case "hapus": {
      const e = String(b.email || "").trim().toLowerCase();
      if (!e.endsWith("@" + env.MAIL_DOMAIN)) return reply({ error: "Alamat tidak dikenal." }, 400);
      await env.TEMPMAIL_KV.delete("inbox:" + e);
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
    const cfg = await getSettings(env);
    const to = m.to.toLowerCase();
    const local = to.split("@")[0];

    if (!cfg.enabled) return m.setReject("Layanan sedang dinonaktifkan.");
    if (cfg.reserved.indexOf(local) > -1) return m.setReject("Alamat tidak tersedia.");
    if (isBlocked(m.from, cfg.blocked)) {
      await bump(env, "blocked");
      return m.setReject("Pengirim diblokir.");
    }

    const sub = m.headers.get("subject") || "No Subject";
    const raw = await new Response(m.raw).text();
    const cat = classify(sub, raw);
    const key = "inbox:" + to;

    let old: Array<Record<string, unknown>> = [];
    try {
      old = JSON.parse((await env.TEMPMAIL_KV.get(key)) || "[]");
    } catch (_) {}
    const at = Date.now();
    old.unshift({ id: at.toString(36), from: m.from, to, subject: sub, text: raw.slice(0, cfg.maxBodyKB * 1000), cat, at });
    old = old.slice(0, cfg.maxPerInbox);

    await env.TEMPMAIL_KV.put(key, JSON.stringify(old), {
      expirationTtl: cfg.ttlHours * 3600,
      metadata: { n: old.length, last: at, from: String(m.from).slice(0, 120), cat },
    });
    await bump(env, cat);
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);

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
      return admin(req, env);
    }

    if (u.pathname.startsWith("/api/")) {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_PUBLIC });
      const e = (u.searchParams.get("email") || "").trim().toLowerCase();
      if (!e || !e.endsWith("@" + env.MAIL_DOMAIN) || e.length > 80) return json({ error: "need ?email=" }, 400, CORS_PUBLIC);
      const cfg = await getSettings(env);

      if (u.pathname === "/api/clear" && req.method === "POST") {
        await env.TEMPMAIL_KV.delete("inbox:" + e);
        return json({ ok: true }, 200, CORS_PUBLIC);
      }
      if (u.pathname === "/api/inbox") {
        const d = (await env.TEMPMAIL_KV.get("inbox:" + e)) || "[]";
        return new Response(d, {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "X-Limit-Max": String(cfg.maxPerInbox),
            "X-Ttl-Hours": String(cfg.ttlHours),
            ...CORS_PUBLIC,
          },
        });
      }
      return json({ error: "not found" }, 404, CORS_PUBLIC);
    }
    return env.ASSETS.fetch(req);
  },
};
