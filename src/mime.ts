/* GoWithDME Temp Mail - parser email (MIME) tanpa dependensi.
   Mengurai email mentah menjadi: subjek, pengirim, teks, HTML, tautan, lampiran, hasil autentikasi, dan kode OTP.
   Semua fungsi bekerja pada "binary string" (satu karakter = satu byte) agar charset non-UTF8 tetap benar. */

export interface Link {
  u: string; // URL
  t: string; // label
  k: 0 | 1 | 2; // 0 = tindakan (verifikasi/login), 1 = biasa, 2 = berhenti langganan / kebijakan
}
export interface Att {
  name: string;
  type: string;
  size: number;
  k?: number; // nomor berkas yang ikut disimpan (bisa diunduh); kosong bila terlalu besar
}
export interface Parsed {
  subject: string;
  name: string;
  addr: string;
  to: string;
  date: string;
  replyTo: string;
  text: string;
  html: string;
  links: Link[];
  atts: Att[];
  files?: string[]; // isi lampiran (base64) yang akan disimpan, urut sesuai Att.k
  auth: { dkim: string; spf: string; dmarc: string };
}

/* ---------- byte / string ---------- */
export function binStr(u8: Uint8Array): string {
  let out = "";
  const N = 0x8000;
  for (let i = 0; i < u8.length; i += N) out += String.fromCharCode.apply(null, u8.subarray(i, i + N) as unknown as number[]);
  return out;
}
function toBytes(s: string): Uint8Array {
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255;
  return u;
}
function dec(by: Uint8Array, cs?: string): string {
  const c = (cs || "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "");
  try {
    return new TextDecoder(c).decode(by);
  } catch (_) {
    return new TextDecoder().decode(by);
  }
}
function b64(s: string): Uint8Array {
  let t = s.replace(/[^A-Za-z0-9+/]/g, "");
  t += "=".repeat((4 - (t.length % 4)) % 4);
  try {
    return toBytes(atob(t));
  } catch (_) {
    return new Uint8Array(0);
  }
}
function qpBytes(s: string): Uint8Array {
  const q = s.replace(/[ \t]+(\r?\n)/g, "$1").replace(/=\r?\n/g, "");
  const u = new Uint8Array(q.length);
  let n = 0;
  for (let i = 0; i < q.length; i++) {
    const c = q.charCodeAt(i);
    if (c === 61 && /^[0-9A-Fa-f]{2}$/.test(q.substr(i + 1, 2))) {
      u[n++] = parseInt(q.substr(i + 1, 2), 16);
      i += 2;
    } else u[n++] = c & 255;
  }
  return u.subarray(0, n);
}
function utf8Fix(s: string): string {
  // header 8-bit mentah (RFC 6532) -> teks UTF-8
  if (!/[\x80-\xff]/.test(s)) return s;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(toBytes(s));
  } catch (_) {
    return s; // sudah berupa teks (bukan byte mentah)
  }
}

/* ---------- header ---------- */
export function decodeWords(s: string): string {
  return s
    .replace(/(\?=)\s+(=\?)/g, "$1$2")
    .replace(/=\?([\w.-]+)(?:\*[\w-]+)?\?([bBqQ])\?([^?]*)\?=/g, (x, cs: string, e: string, t: string) => {
      try {
        return dec(e.toLowerCase() === "b" ? b64(t) : qpBytes(t.replace(/_/g, " ")), cs);
      } catch (_) {
        return x;
      }
    });
}
const hv = (s: string): string => decodeWords(utf8Fix(s || "")).replace(/\s+/g, " ").trim();

type Hdrs = Record<string, string[]>;
function parseHeaders(head: string): Hdrs {
  const h: Hdrs = {};
  for (const l of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = l.indexOf(":");
    if (i < 1) continue;
    const k = l.slice(0, i).trim().toLowerCase();
    (h[k] ||= []).push(l.slice(i + 1).trim());
  }
  return h;
}
const first = (h: Hdrs, k: string): string => (h[k] && h[k][0]) || "";

function params(v: string): { val: string; p: Record<string, string> } {
  const semi = v.indexOf(";");
  const val = (semi < 0 ? v : v.slice(0, semi)).trim().toLowerCase();
  const p: Record<string, string> = {};
  const rest = semi < 0 ? "" : v.slice(semi);
  const re = /;\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) p[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : (m[3] || "").trim();
  // RFC 2231: filename*=UTF-8''%E2.. dan filename*0=..; filename*1=..
  const ext: Record<string, { i: number; star: boolean; v: string }[]> = {};
  for (const k of Object.keys(p)) {
    const mm = /^(.+?)\*(\d+)?(\*)?$/.exec(k);
    if (mm) (ext[mm[1]] ||= []).push({ i: +(mm[2] || 0), star: mm[3] ? true : mm[2] === undefined, v: p[k] });
  }
  for (const base of Object.keys(ext)) {
    const parts = ext[base].sort((a, b) => a.i - b.i);
    let cs = "utf-8";
    const bytes: number[] = [];
    parts.forEach((x, idx) => {
      let v = x.v;
      if (x.star) {
        if (idx === 0) {
          const mm = /^([^']*)'[^']*'(.*)$/.exec(v);
          if (mm) {
            cs = mm[1] || "utf-8";
            v = mm[2];
          }
        }
        for (let i = 0; i < v.length; i++) {
          if (v[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(v.substr(i + 1, 2))) {
            bytes.push(parseInt(v.substr(i + 1, 2), 16));
            i += 2;
          } else bytes.push(v.charCodeAt(i) & 255);
        }
      } else for (let i = 0; i < v.length; i++) bytes.push(v.charCodeAt(i) & 255);
    });
    p[base] = dec(new Uint8Array(bytes), cs);
  }
  return { val, p };
}

/* ---------- struktur MIME ---------- */
function splitMsg(s: string): [string, string] {
  if (/^\r?\n/.test(s)) return ["", s.replace(/^\r?\n/, "")];
  const m = /\r?\n\r?\n/.exec(s);
  return m ? [s.slice(0, m.index), s.slice(m.index + m[0].length)] : [s, ""];
}

function segments(body: string, b: string): string[] {
  const re = new RegExp("(?:^|\\r?\\n)--" + b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(--)?[ \\t]*(?=\\r?\\n|$)", "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  let last = -1;
  while ((m = re.exec(body))) {
    if (last >= 0) out.push(body.slice(last, m.index));
    if (m[1]) {
      last = -1;
      break;
    }
    last = m.index + m[0].length;
  }
  if (last >= 0) out.push(body.slice(last)); // email terpotong tanpa penutup
  return out.map((s) => s.replace(/^\r?\n/, ""));
}

interface Acc {
  texts: string[];
  htmls: string[];
  atts: Att[];
  cids: Record<string, string>; // content-id -> data: URI (gambar tertanam kecil)
  cidBytes: number;
  files: string[]; // lampiran base64 yang disimpan
  fileBytes: number;
  n: number;
}

export const FILE_MAX = 5; // jumlah lampiran yang disimpan per email
const FILE_ONE = 1_400_000; // satu lampiran (karakter base64, sekitar 1 MB)
const FILE_ALL = 2_800_000; // total per email (sekitar 2 MB)

const CID_IMG = /^image\/(png|jpe?g|gif|webp)$/;
const CID_ONE = 60_000; // batas satu gambar (karakter base64)
const CID_ALL = 80_000; // batas total semua gambar tertanam per email

function part(raw: string, acc: Acc, depth: number): Hdrs {
  const [head, body] = splitMsg(raw);
  const h = parseHeaders(head);
  if (++acc.n > 80) return h;
  const ct = params(first(h, "content-type") || "text/plain");
  const dp = params(first(h, "content-disposition"));
  const cte = first(h, "content-transfer-encoding").toLowerCase();
  const type = ct.val;

  if (type.startsWith("multipart/") && ct.p.boundary && depth < 8) {
    for (const seg of segments(body, ct.p.boundary)) part(seg, acc, depth + 1);
    return h;
  }

  const name = hv(dp.p.filename || ct.p.name || "");
  const isText = type === "text/plain" || type === "text/html";
  const isAtt = dp.val === "attachment" || (!!name && dp.val !== "inline" && !h["content-id"] && !isText) || type === "message/rfc822" || type === "text/calendar";

  if (isAtt || !isText) {
    const cid = first(h, "content-id").replace(/^[\s<]+|[>\s]+$/g, "");
    if (!isAtt && cid && CID_IMG.test(type) && cte.includes("base64")) {
      const b64s = body.replace(/\s+/g, "");
      if (b64s.length <= CID_ONE && acc.cidBytes + b64s.length <= CID_ALL && /^[A-Za-z0-9+/=]+$/.test(b64s)) {
        acc.cids[cid.toLowerCase()] = "data:" + type + ";base64," + b64s;
        acc.cidBytes += b64s.length;
      }
      return h;
    }
    if (isAtt) {
      const size = Math.round(body.length * (cte.includes("base64") ? 0.74 : 1));
      const att: Att = { name: name || (type === "text/calendar" ? "invite.ics" : type === "message/rfc822" ? "message.eml" : "attachment"), type: type || "application/octet-stream", size };
      if (cte.includes("base64") && acc.files.length < FILE_MAX) {
        const b64s = body.replace(/\s+/g, "");
        if (b64s.length > 0 && b64s.length <= FILE_ONE && acc.fileBytes + b64s.length <= FILE_ALL && /^[A-Za-z0-9+/]+={0,2}$/.test(b64s)) {
          att.k = acc.files.length;
          acc.files.push(b64s);
          acc.fileBytes += b64s.length;
        }
      }
      acc.atts.push(att);
    }
    return h;
  }

  let s = dec(cte.includes("base64") ? b64(body.slice(0, 3_000_000)) : cte.includes("quoted-printable") ? qpBytes(body.slice(0, 3_000_000)) : toBytes(body.slice(0, 3_000_000)), ct.p.charset);
  if (type === "text/plain" && /flowed/i.test(ct.p.format || "")) s = s.replace(/ \r?\n(?![\r\n])/g, /yes/i.test(ct.p.delsp || "") ? "" : " ");
  (type === "text/html" ? acc.htmls : acc.texts).push(s);
  return h;
}

/* ---------- HTML -> teks, tautan, kode ---------- */
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", euro: "€", laquo: "«", raquo: "»" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (x, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : x;
      } catch (_) {
        return x;
      }
    }
    const r = ENT[e.toLowerCase()];
    return r === undefined ? x : r;
  });
}
const INVISIBLE = /[\u200b-\u200f\u2060\u2061-\u2064\ufeff\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u3164]/g;

export function htmlToText(h: string): string {
  return decodeEntities(
    h
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|h[1-6]|li|table|blockquote|ul|ol)\s*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<\/t[dh]\s*>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  );
}
export function tidy(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(INVISIBLE, "")
    .replace(/[ \t\u00a0]+\n/g, "\n")
    .replace(/\n[ \t\u00a0]+\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ACTION = /verif|confirm|activat|token|magic|login|log-in|signin|sign-in|sign_in|reset|secure|auth|passwordless|invite|accept|claim|redeem|callback/i;
const META = /unsub|optout|opt-out|opt_out|preferences|privacy|terms|manage[-_]?(email|sub|notif)|mailer-daemon|\/legal|help\.|support\./i;

function linkKind(u: string, t: string): 0 | 1 | 2 {
  if (/unsubscribe|opt.?out|manage (your )?(email|subscription|preferences)|privacy|terms/i.test(t) || META.test(u)) return 2;
  return ACTION.test(u) || /verify|confirm|log ?in|sign ?in|reset|activate|continue|open|accept/i.test(t) ? 0 : 1;
}

export function extractLinks(html: string, text: string): Link[] {
  const out: Link[] = [];
  const seen = new Set<string>();
  const add = (u0: string, t0: string) => {
    const u = decodeEntities(u0).trim().replace(/[.,;:!?)\]]+$/, "");
    if (!/^https?:\/\/[^\s]+$/i.test(u) || u.length > 1500 || seen.has(u)) return;
    seen.add(u);
    let t = tidy(decodeEntities(t0.replace(/<[^>]+>/g, " "))).replace(/\s+/g, " ").slice(0, 80);
    if (/^https?:\/\//i.test(t)) t = "";
    out.push({ u, t, k: linkKind(u, t) });
  };
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) add(m[1] ?? m[2] ?? m[3] ?? "", m[4] || "");
  for (const u of text.match(/https?:\/\/[^\s<>"'`]+/g) || []) add(u, "");
  return out
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.k - b.l.k || a.i - b.i)
    .map((x) => x.l)
    .slice(0, 14);
}

const CODE_KW = "(?:code|kode|otp|pin|passcode|verification|verifikasi|security|keamanan|token)";
export function extractCode(subject: string, text: string, loose = false): string {
  const t = subject + "\n" + text.slice(0, 5000);
  const num = "(\\d{3}[ -]\\d{3}|\\d{4,8})(?!\\d|[-/:.]\\d)";
  let m = new RegExp("\\b" + CODE_KW + "\\b[^\\d\\n]{0,40}\\b" + num, "i").exec(t) || new RegExp("\\b" + num + "[^\\n]{0,30}(?:is your|adalah kode|is the code)", "i").exec(t);
  if (!m && loose) m = /^[ \t]*(\d{4,8})[ \t]*$/m.exec(t);
  return m ? m[1].replace(/[ -]/g, "") : "";
}

/* ---------- pintu masuk ---------- */
function addrOf(v: string): { name: string; addr: string } {
  const s = hv(v);
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(s);
  if (m) return { name: m[1].trim(), addr: m[2].trim().toLowerCase() };
  const a = /[^\s<>,;]+@[^\s<>,;]+/.exec(s);
  return { name: "", addr: a ? a[0].toLowerCase() : s };
}

export function parseEmail(raw: string): Parsed {
  const acc: Acc = { texts: [], htmls: [], atts: [], cids: {}, cidBytes: 0, files: [], fileBytes: 0, n: 0 };
  const h = part(raw, acc, 0);
  const from = addrOf(first(h, "from"));
  const ar = [...(h["authentication-results"] || []), ...(h["arc-authentication-results"] || [])].join(" ");
  const pick = (k: string): string => {
    if (new RegExp("\\b" + k + "=pass", "i").test(ar)) return "pass";
    const m = new RegExp("\\b" + k + "=(\\w+)", "i").exec(ar);
    return m ? m[1].toLowerCase() : "";
  };

  let html = acc.htmls
    .join("\n<hr>\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "");
  if (html && acc.cidBytes) {
    html = html.replace(/(["'(])cid:([^"')\s]+)/gi, (m, q: string, id: string) => {
      let k = id;
      try {
        k = decodeURIComponent(id);
      } catch (_) {}
      const u = acc.cids[k.toLowerCase()];
      return u ? q + u : m;
    });
  }
  let text = tidy(acc.texts.join("\n\n"));
  if (!text && html) text = tidy(htmlToText(html));
  if (html && !/<\w/.test(html)) html = "";

  return {
    subject: hv(first(h, "subject")),
    name: from.name || from.addr.split("@")[0] || "",
    addr: from.addr,
    to: hv(first(h, "to")),
    date: first(h, "date"),
    replyTo: addrOf(first(h, "reply-to")).addr,
    text,
    html,
    links: extractLinks(html, text),
    atts: acc.atts.slice(0, 20),
    files: acc.files,
    auth: { dkim: pick("dkim"), spf: pick("spf"), dmarc: pick("dmarc") },
  };
}
