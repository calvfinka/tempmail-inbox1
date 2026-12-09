(function () {
"use strict";

var DOMAIN = "mail.gowithdme.com";
var API = "https://tempmail-inbox1.calvfinka.workers.dev/api/inbox/api/inbox/api/inbox?email=";
var KEY = "tm_state_v2";
var POLL = 10000;
var BASE_TITLE = document.title;
var NAME_RE = /^[a-z0-9](?:[a-z0-9._-]{1,28})[a-z0-9]$/;

var $ = function (id) { return document.getElementById(id); };
var st = { local: "", cut: 0, hid: [], read: [] };
var mails = [], sel = null, busy = false, timer = null;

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

/* ---------- render ---------- */
function unreadCount(vis) { return vis.filter(function (m) { return st.read.indexOf(m.at) < 0; }).length; }

function render() {
  var vis = visible(), ul = $("list");
  ul.textContent = "";
  if (!vis.length) {
    var li = el("li", "none");
    var b = el("b"); var dot = el("span", "dot"); b.appendChild(dot); b.appendChild(document.createTextNode("Waiting for emails..."));
    li.appendChild(b);
    li.appendChild(el("span", "", "Send a message to " + addr() + " and it will show up here."));
    ul.appendChild(li);
  }
  vis.forEach(function (m) {
    var li = el("li");
    var btn = el("button", "item" + (m.at === sel ? " on" : "") + (st.read.indexOf(m.at) < 0 ? " unread" : ""));
    btn.type = "button";
    var r1 = el("div", "r1");
    r1.appendChild(el("span", "fr", m.from));
    r1.appendChild(el("span", "tm", fmt(m.at)));
    btn.appendChild(r1);
    var sj = el("div", "sj", m.sub);
    if (m.otp) sj.appendChild(el("span", "pill", "OTP " + m.otp));
    btn.appendChild(sj);
    btn.appendChild(el("div", "sn", m.body.replace(/\s+/g, " ").slice(0, 100)));
    btn.onclick = function () { select(m.at); };
    li.appendChild(btn);
    ul.appendChild(li);
  });

  var cur = vis.filter(function (m) { return m.at === sel; })[0];
  $("mail").classList.toggle("has-sel", !!cur);
  $("vEmpty").hidden = !!cur;
  $("vBody").hidden = !cur;
  if (cur) {
    $("vSub").textContent = cur.sub;
    var meta = $("vMeta"); meta.textContent = "";
    var f = el("b", "", "From: "); meta.appendChild(f); meta.appendChild(document.createTextNode(cur.from));
    meta.appendChild(document.createElement("br"));
    meta.appendChild(el("b", "", "To: ")); meta.appendChild(document.createTextNode(cur.to));
    meta.appendChild(document.createElement("br"));
    meta.appendChild(document.createTextNode(new Date(cur.at).toLocaleString()));
    $("vText").textContent = cur.body || "(empty message)";
    var o = $("vOtp"); o.hidden = !cur.otp; o.textContent = "Copy OTP " + cur.otp;
    var lw = $("vLinksWrap"), lk = $("vLinks"); lk.textContent = "";
    lw.hidden = !cur.links.length;
    cur.links.forEach(function (u) {
      var a = el("a", "", u); a.href = u; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      lk.appendChild(a);
    });
  }
  var n = unreadCount(vis);
  document.title = (n ? "(" + n + ") " : "") + BASE_TITLE;
}

function select(at) {
  sel = at;
  if (st.read.indexOf(at) < 0) { st.read.push(at); if (st.read.length > 100) st.read.shift(); save(); }
  render();
  var v = $("view"); if (v) v.scrollTop = 0;
}

/* ---------- address ---------- */
function paintAddr() {
  var o = $("addr"); o.textContent = "";
  o.appendChild(document.createTextNode(st.local));
  o.appendChild(el("span", "", "@" + DOMAIN));
}
function setAddr(local) {
  st = { local: local, cut: 0, hid: [], read: [] };
  mails = []; sel = null; busy = false;
  save(); paintAddr(); render(); load();
}

/* ---------- fetch ---------- */
function load() {
  if (busy || !st.local) return;
  busy = true;
  var me = addr();
  setStat("Checking…");
  fetch(API + encodeURIComponent(me), { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error("bad status"); return r.json(); })
    .then(function (j) {
      if (me !== addr() || !Array.isArray(j)) return;
      mails = j.filter(function (m) { return m && typeof m.at === "number"; }).map(function (m) {
        var b = parseBody(m.text);
        return { from: m.from || "unknown", to: m.to || me, sub: subj(m.subject), at: m.at, body: b.text, links: b.links, otp: otpOf(b.text) };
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
$("bClear").onclick = function () {
  if (!mails.length) { toast("Inbox is already empty"); return; }
  if (!window.confirm("Clear all messages from this inbox view?")) return;
  st.cut = Math.max.apply(null, mails.map(function (m) { return m.at; }));
  sel = null; save(); render(); toast("Inbox cleared");
};
$("bBack").onclick = function () { sel = null; render(); };
$("vDel").onclick = function () {
  if (sel === null) return;
  st.hid.push(sel); sel = null; save(); render(); toast("Email deleted");
};
$("vOtp").onclick = function () {
  var c = visible().filter(function (m) { return m.at === sel; })[0];
  if (c && c.otp) copy(c.otp, "OTP copied: " + c.otp);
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
