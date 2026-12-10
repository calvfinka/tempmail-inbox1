import { describe, expect, it } from "vitest";
import { decodeWords, extractCode, parseEmail } from "../src/mime";

const crlf = (s: string) => s.replace(/\n/g, "\r\n");
const HTML = `<html><head><style>p{color:red}</style></head><body><p>Hi &amp; welcome</p><a href="https://claude.ai/magic-link#abc&amp;x=1">Sign in to Claude</a><br><a href="https://x.com/unsubscribe?u=1">Unsubscribe</a><script>alert(1)</script></body></html>`;

const MIXED = crlf(`Received: from o7.ptr8284.mail.anthropic.com (168.245.101.254)
	by cloudflare-email.net (cloudflare) id SkjYV7xNhxG0
ARC-Seal: i=1; a=rsa-sha256; s=cf2024-1; d=cloudflare-email.net; cv=none;
Authentication-Results: mx.cloudflare.net; dkim=pass header.d=anthropic.com; spf=pass; dmarc=pass
From: =?UTF-8?B?QW50aHJvcGlj?= <No-Reply@mail.anthropic.com>
Subject: =?UTF-8?Q?Your_secure_link_to_Claude_is_here_|_2026-12-10?=
Content-Type: multipart/mixed; boundary="MIX"

--MIX
Content-Type: multipart/alternative; boundary="ALT"

--ALT
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

Hello =E2=80=94 your verification code is 482 913. Open https://claude.ai/magic-link=
#abc to sign in.
--ALT
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: base64

${btoa(HTML).replace(/(.{76})/g, "$1\n")}
--ALT--
--MIX
Content-Type: application/pdf; name="invoice.pdf"
Content-Disposition: attachment; filename*=UTF-8''fakt%C3%BAra.pdf
Content-Transfer-Encoding: base64

JVBERi0xLjQK
--MIX--
`);

describe("parseEmail", () => {
	const p = parseEmail(MIXED);
	it("membaca header, bukan menampilkannya sebagai isi", () => {
		expect(p.subject).toBe("Your secure link to Claude is here | 2026-12-10");
		expect(p.name).toBe("Anthropic");
		expect(p.addr).toBe("no-reply@mail.anthropic.com");
		expect(p.text).not.toContain("Received:");
		expect(p.text).toContain("Hello — your verification code");
	});
	it("mengambil bagian HTML tanpa script dan menandai tautan", () => {
		expect(p.html).toContain("<p>Hi &amp; welcome</p>");
		expect(p.html).not.toContain("alert(1)");
		expect(p.links[0]).toEqual({ u: "https://claude.ai/magic-link#abc&x=1", t: "Sign in to Claude", k: 0 });
		expect(p.links.find((l) => l.u.includes("unsubscribe"))?.k).toBe(2);
	});
	it("mendaftar lampiran tanpa mengunduhnya dan membaca hasil autentikasi", () => {
		expect(p.atts).toEqual([{ name: "faktúra.pdf", type: "application/pdf", size: 9, k: 0 }]);
		expect(p.auth).toEqual({ dkim: "pass", spf: "pass", dmarc: "pass" });
	});
	it("mengubah HTML-saja menjadi teks dan memakai charset yang benar", () => {
		const r = parseEmail(crlf(`From: a@b.com\nContent-Type: text/html; charset=iso-8859-1\nContent-Transfer-Encoding: quoted-printable\n\n<p>Caf=E9 &nbsp;kode OTP: 123456</p>`));
		expect(r.text).toBe("Café  kode OTP: 123456");
	});
	it("tetap terbaca bila email terpotong tanpa penutup boundary", () => {
		const r = parseEmail(crlf(`Content-Type: multipart/alternative; boundary=B\n\n--B\nContent-Type: text/plain\n\nhalo dunia\n--B\nContent-Type: text/html\n\n<p>cut`));
		expect(r.text).toBe("halo dunia");
	});
});

describe("extractCode", () => {
	it("mengenali kode dengan spasi atau tanda hubung", () => {
		expect(extractCode("", "Your verification code is 482 913.")).toBe("482913");
		expect(extractCode("Kode OTP Anda: 123-456", "")).toBe("123456");
	});
	it("tidak salah mengira tanggal sebagai kode", () => {
		expect(extractCode("Your secure link | 2026-12-10 04:17:31", "Sent 2026-12-10")).toBe("");
	});
	it("mode longgar menerima baris yang hanya berisi angka", () => {
		expect(extractCode("", "Masuk dengan:\n\n918273\n\nTerima kasih", true)).toBe("918273");
		expect(extractCode("", "Masuk dengan:\n\n918273\n\nTerima kasih")).toBe("");
	});
});

describe("decodeWords", () => {
	it("menyambung potongan encoded-word", () => {
		expect(decodeWords("=?UTF-8?Q?Halo_?= =?UTF-8?B?RHVuaWE=?=")).toBe("Halo Dunia");
	});
});

describe("gambar tertanam cid:", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const mail = (htmlSrc: string, cidHeader: string) =>
    parseEmail(
      [
        "From: A <a@x.com>",
        "Subject: t",
        'Content-Type: multipart/related; boundary="R"',
        "",
        "--R",
        "Content-Type: text/html; charset=utf-8",
        "",
        `<p>hi</p><img src="${htmlSrc}">`,
        "--R",
        "Content-Type: image/png",
        "Content-Transfer-Encoding: base64",
        `Content-ID: ${cidHeader}`,
        "Content-Disposition: inline",
        "",
        PNG,
        "--R--",
        "",
      ].join("\r\n"),
    );

  it("mengganti cid: dengan data URI", () => {
    const p = mail("cid:logo@x", "<logo@x>");
    expect(p.html).toContain("data:image/png;base64," + PNG);
    expect(p.html).not.toContain("cid:");
    expect(p.atts.length).toBe(0);
  });

  it("cid yang tidak ada dibiarkan", () => {
    const p = mail("cid:lain", "<logo@x>");
    expect(p.html).toContain("cid:lain");
  });
});

describe("lampiran yang bisa diunduh", () => {
  const mk = (b64: string, extra = "") =>
    parseEmail(
      [
        "From: A <a@x.com>",
        "Subject: t",
        'Content-Type: multipart/mixed; boundary="M"',
        "",
        "--M",
        "Content-Type: text/plain",
        "",
        "halo",
        "--M",
        'Content-Type: application/pdf; name="inv.pdf"',
        "Content-Transfer-Encoding: base64",
        'Content-Disposition: attachment; filename="inv.pdf"' + extra,
        "",
        b64,
        "--M--",
        "",
      ].join("\r\n"),
    );

  it("menyimpan isi lampiran base64 dan menandai nomornya", () => {
    const p = mk("SGVsbG8gUERG");
    expect(p.atts[0].k).toBe(0);
    expect(p.files).toEqual(["SGVsbG8gUERG"]);
  });

  it("lampiran terlalu besar hanya didaftar", () => {
    const p = mk("A".repeat(1_500_000));
    expect(p.atts.length).toBe(1);
    expect(p.atts[0].k).toBeUndefined();
    expect(p.files).toEqual([]);
  });
});
