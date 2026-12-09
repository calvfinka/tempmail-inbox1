(function () {
"use strict";

var DOMAIN = "mail.gowithdme.com";
var ORIGIN = "https://tempmail-inbox1.calvfinka.workers.dev";
var API = ORIGIN + "/api/inbox?email=";
var KEY = "tm_state_v2";
var POLL = 10000;
var BASE_TITLE = document.title;
var NAME_RE = /^[a-z0-9](?:[a-z0-9._-]{1,28})[a-z0-9]$/;
var CATS = { otp: "Code", verify: "Verify", promo: "Promo", other: "Other" };

var $ = function (id) { return document.getElementById(id); };
var st = { local: "", cut: 0, hid: [], read: [] };
var mails = [], sel = null, busy = false, timer = null, filt = "", LIMIT = 20, TTL = 24;

/* ---------- state ---------- */
function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
function restore() {
  try {
    var s = JSON.parse(localStorage.getItem(KEY));
    if (s && NAME_RE.test(s.local || "")) {
      st = { local: s.local, cut: +s.cut || 0, hid: Array.isArray(s.hid) ? s.hid : [], read: Array.isArray(s.read) ? s.read : [] };
      return true;
    }
  } catch (e) {}
  return false;
}
function addr() { return st.local + "@" + DOMAIN; }
function rnd() {
  var c = "abcdefghjkmnpqrstuvwxyz23456789", a = new Uint8Array(10), s = "";
  (window.crypto || window.msCrypto).getRandomValues(a);
  for (var i = 0; i < a.length; i++) s += c[a[i] % c.length];
  return s;
}
function visible() {
  return mails.filter(function (m) { return m.at > st.cut && st.hid.indexOf(m.at) < 0; });
}

/* ---------- helpers ---------- */
function toast(t) {
  var e = $("toast"); e.textContent = t; e.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove("show"); }, 1700);
}
function copy(t, msg) {
  function fb() {
    var a = document.createElement("textarea");
    a.value = t; a.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(a); a.select();
    try { document.execCommand("copy"); toast(msg); } catch (e) { toast("Copy failed"); }
    document.body.removeChild(a);
  }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(function () { toast(msg); }, fb);
  else fb();
}
function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function fmt(ts) {
  var d = new Date(ts), n = new Date();
  return d.toDateString() === n.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}
function setStat(t) { $("stat").textContent = t; }

/* ---------- email parsing (Worker returns raw MIME, first 5000 chars) ---------- */
function hdr(h, n) {
  var m = h.replace(/\r?\n[ \t]+/g, " ").match(new RegExp("^" + n + ":\\s*(.*)$", "im"));
  return m ? m[1] : "";
}
function dec(b, enc, cs) {
  enc = (enc || "").toLowerCase();
  var by;
  try {
    if (enc.indexOf("base64") > -1) {
      var s = b.replace(/[^A-Za-z0-9+\/]/g, "");
      s = s.slice(0, s.length - s.length % 4);
      by = Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); });
    } else if (enc.indexOf("quoted-printable") > -1) {
      var q = b.replace(/=\r?\n/g, ""), a = [];
      for (var i = 0; i < q.length; i++) {
        if (q[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(q.substr(i + 1, 2))) { a.push(parseInt(q.substr(i + 1, 2), 16)); i += 2; }
        else a.push(q.charCodeAt(i) & 255);
      }
      by = new Uint8Array(a);
    } else return b;
    return new TextDecoder(cs || "utf-8").decode(by);
  } catch (e) { return b; }
}
function walk(raw, out) {
  var i = raw.search(/\r?\n\r?\n/);
  var head = i < 0 ? raw : raw.slice(0, i);
  var body = i < 0 ? "" : raw.slice(i).replace(/^\r?\n\r?\n/, "");
  var ct = hdr(head, "content-type") || "text/plain";
  var bm = ct.match(/boundary="?([^";\s]+)"?/i);
  if (/multipart/i.test(ct) && bm) {
    body.split("--" + bm[1]).slice(1).forEach(function (p) {
      if (!p.trim() || p.trim() === "--") return;
      walk(p.replace(/^\r?\n/, ""), out);
    });
    return;
  }
  if (!/^text\//i.test(ct)) return;
  var cs = (ct.match(/charset="?([\w-]+)"?/i) || [])[1];
  out.push({ html: /text\/html/i.test(ct), text: dec(body, hdr(head, "content-transfer-encoding"), cs) });
}
function cleanUrl(u) { return u.replace(/[.,;:!?)\]]+$/, ""); }
function parseBody(raw) {
  var out = [], links = [], text = "";
  walk(raw || "", out);
  var p = out.filter(function (x) { return !x.html && x.text.trim(); })[0];
  var h = out.filter(function (x) { return x.html; })[0];
  if (h) {
    try {
      var d = new DOMParser().parseFromString(h.text, "text/html");
      d.querySelectorAll("a[href]").forEach(function (a) { links.push(a.getAttribute("href")); });
      d.querySelectorAll("style,script,head").forEach(function (n) { n.remove(); });
      text = d.body.textContent;
    } catch (e) { text = h.text; }
  }
  if (p) text = p.text;
  if (!text) { var k = (raw || "").search(/\r?\n\r?\n/); text = k < 0 ? (raw || "") : raw.slice(k); }
  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  (text.match(/https?:\/\/[^\s<>"']+/g) || []).forEach(function (u) { links.push(u); });
  var seen = {};
  links = links.map(function (u) { return cleanUrl((u || "").trim()); })
    .filter(function (u) { if (!/^https?:\/\/\S+$/i.test(u) || seen[u]) return false; seen[u] = 1; return true; });
  function score(u) { return /verif|confirm|activate|token|code|reset|magic|login|signin/i.test(u) ? 0 : /unsub|optout|opt-out|privacy|terms/i.test(u) ? 2 : 1; }
  links.sort(function (a, b) { return score(a) - score(b); });
  return { text: text, links: links.slice(0, 6) };
}
function subj(s) {
  return (s || "No Subject").replace(/(\?=)\s+(=\?)/g, "$1$2").replace(/=\?([\w-]+)\?([bBqQ])\?([^?]*)\?=/g, function (x, cs, e, t) {
    return e.toLowerCase() === "b" ? dec(t, "base64", cs) : dec(t.replace(/_/g, " "), "quoted-printable", cs);
  });
}
function otpOf(t) {
  var m = t.match(/(?:code|kode|otp|pin|verification|verifikasi)[^\d]{0,40}(\d{4,8})(?!\d)/i) || t.match(/(?:^|\D)(\d{6})(?:\D|$)/);
  return m ? m[1] : "";
}

/* ---------- sender, category ---------- */
function fromName(raw, env) {
  var i = (raw || "").search(/\r?\n\r?\n/);
  var h = hdr(i < 0 ? (raw || "") : raw.slice(0, i), "from");
  if (h) {
    h = subj(h);
    var m = h.match(/^\s*"?([^"<]+?)"?\s*<[^>]+>/);
    if (m && m[1].trim()) return m[1].trim();
    var a = h.match(/<([^>]+)>/);
    if (a) return a[1];
    if (h.trim()) return h.trim();
  }
  return env || "unknown";
}
function hue(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
function avatar(name, cls) {
  var a = el("span", cls || "av", (name.replace(/[^A-Za-z0-9]/g, "").charAt(0) || "?").toUpperCase());
  a.style.background = "hsl(" + hue(name) + " 45% 42%)";
  return a;
}
function otpKey(t) {
  var m = t.match(/(?:code|kode|otp|pin|verification|verifikasi)[^\d]{0,40}(\d{4,8})(?!\d)/i);
  return m ? m[1] : "";
}
function guessCat(sub, text) {
  var s = (sub || "").toLowerCase();
  if (otpKey(sub + " " + text)) return "otp";
  if (/(verif|confirm|konfirmasi|activate|aktivasi|magic link|secure link|sign[- ]?in|log[- ]?in|masuk|reset|password|kata sandi|welcome|selamat datang)/.test(s)) return "verify";
  if (/(promo|diskon|discount|% off|sale\b|offer|penawaran|newsletter|weekly|digest|deal|voucher|cashback)/.test(s)) return "promo";
  return "other";
}

/* ---------- render ---------- */
function unreadCount(vis) { return vis.filter(function (m) { return st.read.indexOf(m.at) < 0; }).length; }

function drawChips(vis) {
  var n = { "": vis.length, otp: 0, verify: 0, promo: 0, other: 0 };
  vis.forEach(function (m) { n[m.cat]++; });
  [].forEach.call($("chips").children, function (b) {
    var c = b.dataset.c;
    b.querySelector("b").textContent = n[c];
    b.classList.toggle("on", c === filt);
  });
}
function drawMeter(vis) {
  $("cnt").textContent = mails.length;
  $("cap").textContent = LIMIT;
  var bar = $("bar"); bar.style.width = Math.min(100, Math.round(mails.length / LIMIT * 100)) + "%";
  bar.classList.toggle("full", mails.length >= LIMIT);
  $("ttl").textContent = "Auto-deletes after " + TTL + "h";
  var f = $("faqTtl"); if (f) f.textContent = "Each address keeps up to " + LIMIT + " messages, removed automatically " + TTL + " hours after the latest message arrives.";
}

function render() {
  var all = visible(), ul = $("list");
  drawChips(all); drawMeter(all);
  var vis = filt ? all.filter(function (m) { return m.cat === filt; }) : all;
  ul.textContent = "";
  if (!vis.length) {
    var li = el("li", "none");
    li.appendChild(el("b", "", all.length ? "Nothing in this filter" : "Waiting for emails…"));
    li.appendChild(document.createTextNode(all.length ? "Try another category." : "Send a message to " + addr() + " and it will show up here."));
    ul.appendChild(li);
  }
  vis.forEach(function (m) {
    var li = el("li");
    var btn = el("button", "item" + (m.at === sel ? " on" : "") + (st.read.indexOf(m.at) < 0 ? " unread" : ""));
    btn.type = "button";
    btn.appendChild(avatar(m.name));
    var box = el("div", "im");
    var r1 = el("div", "r1");
    r1.appendChild(el("span", "fr", m.name));
    r1.appendChild(el("span", "tm", fmt(m.at)));
    box.appendChild(r1);
    box.appendChild(el("div", "sj", m.sub));
    box.appendChild(el("div", "sn", m.body.replace(/\s+/g, " ").slice(0, 100)));
    var r3 = el("div", "r3");
    r3.appendChild(el("span", "tag " + m.cat, CATS[m.cat]));
    if (m.otp) r3.appendChild(el("span", "pill", m.otp));
    box.appendChild(r3);
    btn.appendChild(box);
    btn.onclick = function () { select(m.at); };
    li.appendChild(btn);
    ul.appendChild(li);
  });

  var cur = all.filter(function (m) { return m.at === sel; })[0];
  $("mail").classList.toggle("has-sel", !!cur);
  $("vEmpty").hidden = !!cur;
  $("vBody").hidden = !cur;
  if (cur) {
    $("vSub").textContent = cur.sub;
    var av = $("vAv"), na = avatar(cur.name, "av");
    na.id = "vAv"; av.parentNode.replaceChild(na, av);
    $("vFrom").textContent = cur.name;
    $("vMeta").textContent = cur.from + " · " + new Date(cur.at).toLocaleString();
    var tg = $("vTag"); tg.className = "tag " + cur.cat; tg.textContent = CATS[cur.cat];
    $("vText").textContent = cur.body || "(empty message)";
    $("vOtpBox").hidden = !cur.otp; $("vOtpCode").textContent = cur.otp;
    var go = $("vGo"), first = cur.cat !== "promo" && cur.links[0];
    go.hidden = !(first && /verif|confirm|activate|token|magic|login|signin|reset|secure/i.test(first));
    if (!go.hidden) go.href = first;
    var lw = $("vLinksWrap"), lk = $("vLinks"); lk.textContent = "";
    lw.hidden = !cur.links.length;
    cur.links.forEach(function (u) {
      var a = el("a", "", u); a.href = u; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      lk.appendChild(a);
    });
  }
  var n = unreadCount(all);
  document.title = (n ? "(" + n + ") " : "") + BASE_TITLE;
}

function select(at) {
  sel = at;
  if (st.read.indexOf(at) < 0) { st.read.push(at); if (st.read.length > 100) st.read.shift(); save(); }
  render();
  var v = $("view"); if (v && v.scrollIntoView && window.innerWidth < 860) v.scrollIntoView({ block: "start" });
}

/* ---------- address ---------- */
function paintAddr() {
  var o = $("addr"); o.textContent = "";
  o.appendChild(document.createTextNode(st.local));
  o.appendChild(el("span", "", "@" + DOMAIN));
}
function setAddr(local) {
  st = { local: local, cut: 0, hid: [], read: [] };
  mails = []; sel = null; busy = false; filt = "";
  save(); paintAddr(); render(); load();
}

/* ---------- fetch ---------- */
function load() {
  if (busy || !st.local) return;
  busy = true;
  var me = addr();
  setStat("Checking…");
  fetch(API + encodeURIComponent(me), { cache: "no-store" })
    .then(function (r) {
      if (!r.ok) throw new Error("bad status");
      var l = +r.headers.get("X-Limit-Max"), t = +r.headers.get("X-Ttl-Hours");
      if (l > 0) LIMIT = l; if (t > 0) TTL = t;
      return r.json();
    })
    .then(function (j) {
      if (me !== addr() || !Array.isArray(j)) return;
      mails = j.filter(function (m) { return m && typeof m.at === "number"; }).map(function (m) {
        var b = parseBody(m.text), sub = subj(m.subject);
        var cat = CATS[m.cat] ? m.cat : guessCat(sub, b.text);
        var code = cat === "otp" || cat === "verify" ? (otpKey(sub + " " + b.text) || (cat === "otp" ? otpOf(b.text) : "")) : "";
        if (cat !== "otp" && otpKey(sub + " " + b.text)) cat = "otp";
        return { from: m.from || "unknown", name: fromName(m.text, m.from), to: m.to || me, sub: sub, at: m.at, body: b.text, links: b.links, otp: code, cat: cat };
      }).sort(function (a, b) { return b.at - a.at; });
      setStat("Updated " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      render();
    })
    .catch(function () { setStat("Can't reach inbox. Retrying…"); })
    .then(function () { busy = false; });
}
function poll() {
  clearInterval(timer);
  timer = setInterval(function () { if (!document.hidden) load(); }, POLL);
}

/* ---------- events ---------- */
$("bCopy").onclick = function () { copy(addr(), "Address copied"); };
$("bNew").onclick = function () { setAddr(rnd()); toast("New address ready"); };
$("bRefresh").onclick = function () { load(); };
$("chips").onclick = function (e) {
  var b = e.target.closest ? e.target.closest("button") : null;
  if (!b) return;
  filt = b.dataset.c; sel = null; render();
};
$("bClear").onclick = function () {
  if (!mails.length) { toast("Inbox is already empty"); return; }
  if (!window.confirm("Delete all messages in this inbox?")) return;
  st.cut = Math.max.apply(null, mails.map(function (m) { return m.at; }));
  sel = null; save(); render();
  fetch(ORIGIN + "/api/clear?email=" + encodeURIComponent(addr()), { method: "POST" }).then(function () { mails = []; render(); }, function () {});
  toast("Inbox cleared");
};
$("bBack").onclick = function () { sel = null; render(); };
$("vDel").onclick = function () {
  if (sel === null) return;
  st.hid.push(sel); sel = null; save(); render(); toast("Email deleted");
};
$("vOtp").onclick = function () {
  var c = visible().filter(function (m) { return m.at === sel; })[0];
  if (c && c.otp) copy(c.otp, "Code copied: " + c.otp);
};

var dlg = $("dlg");
$("bChange").onclick = function () {
  if (typeof dlg.showModal !== "function") {
    var v = (window.prompt("New email name (3-30 characters: a-z, 0-9, . _ -)") || "").trim().toLowerCase();
    if (NAME_RE.test(v)) setAddr(v); else if (v) toast("Invalid name");
    return;
  }
  $("dlgName").value = ""; $("dlgErr").textContent = "";
  dlg.showModal(); $("dlgName").focus();
};
$("dlgCancel").onclick = function () { dlg.close(); };
$("dlgForm").onsubmit = function (e) {
  e.preventDefault();
  var v = $("dlgName").value.trim().toLowerCase();
  if (!NAME_RE.test(v)) { $("dlgErr").textContent = "Use 3-30 characters: a-z, 0-9, dot, dash or underscore. Start and end with a letter or number."; return; }
  dlg.close(); setAddr(v); toast("Address changed");
};

document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
var yr = $("yr"); if (yr) yr.textContent = new Date().getFullYear();

/* ---------- start ---------- */
if (restore()) { paintAddr(); render(); load(); }
else setAddr(rnd());
poll();
})();
