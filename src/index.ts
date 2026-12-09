export default {
  async email(m, env) {
    const to = m.to.toLowerCase();
    const sub = m.headers.get("subject") || "No Subject";
    const raw = await new Response(m.raw).text();
    const key = "inbox:" + to;
    const old = JSON.parse(await env.TEMPMAIL_KV.get(key) || "[]");
    old.unshift({ from: m.from, to: to, subject: sub, text: raw.slice(0, 5000), at: Date.now() });
    await env.TEMPMAIL_KV.put(key, JSON.stringify(old.slice(0, 20)), { expirationTtl: 86400 });
  },
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === "/api/inbox") {
      const e = u.searchParams.get("email");
      if (!e) return new Response("need ?email=");
      const d = await env.TEMPMAIL_KV.get("inbox:" + e.toLowerCase()) || "[]";
      return new Response(d, { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
    }
    return env.ASSETS.fetch(req);
  }
}
