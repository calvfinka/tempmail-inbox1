interface Env {
  TEMPMAIL_KV: KVNamespace;
  ASSETS: Fetcher;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async email(m: ForwardableEmailMessage, env: Env): Promise<void> {
    const to = m.to.toLowerCase();
    const sub = m.headers.get("subject") || "No Subject";
    const raw = await new Response(m.raw).text();
    const key = "inbox:" + to;
    let old: unknown[] = [];
    try {
      old = JSON.parse((await env.TEMPMAIL_KV.get(key)) || "[]");
    } catch (_) {}
    old.unshift({ from: m.from, to, subject: sub, text: raw.slice(0, 30000), at: Date.now() });
    await env.TEMPMAIL_KV.put(key, JSON.stringify(old.slice(0, 20)), { expirationTtl: 86400 });
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const u = new URL(req.url);
    if (u.pathname.startsWith("/api/")) {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      const e = u.searchParams.get("email");
      if (!e) return new Response("need ?email=", { status: 400, headers: CORS });
      const d = (await env.TEMPMAIL_KV.get("inbox:" + e.trim().toLowerCase())) || "[]";
      return new Response(d, {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS },
      });
    }
    return env.ASSETS.fetch(req);
  },
};
