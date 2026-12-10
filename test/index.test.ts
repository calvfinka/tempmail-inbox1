import { describe, expect, it } from "vitest";
import { allowed, classify, cleanSettings, DEFAULTS, dispositionOf, isOurs, mailDomains, type Limiter } from "../src/index";

describe("classify", () => {
	it("mengenali kode OTP", () => {
		expect(classify("Your verification code is 482913", "")).toBe("otp");
		expect(classify("Kode OTP Anda: 123456", "")).toBe("otp");
	});
	it("mengenali tautan verifikasi / login", () => {
		expect(classify("Your secure link to Claude is here", "")).toBe("verify");
		expect(classify("Confirm your email address", "")).toBe("verify");
	});
	it("mengenali promo dan lainnya", () => {
		expect(classify("50% off this weekend", "")).toBe("promo");
		expect(classify("Your receipt from Acme", "")).toBe("other");
	});
});

describe("cleanSettings", () => {
	it("memakai bawaan bila kosong", () => {
		expect(cleanSettings(undefined)).toEqual(DEFAULTS);
	});
	it("membatasi angka ke rentang aman dan merapikan daftar blokir", () => {
		const s = cleanSettings({ maxPerInbox: 999, ttlHours: 0, blocked: "Spam.com, bad@x.io, tidak valid" });
		expect(s.maxPerInbox).toBe(50);
		expect(s.ttlHours).toBe(1);
		expect(s.blocked).toEqual(["spam.com", "bad@x.io"]);
	});
});

describe("dispositionOf", () => {
  it("membersihkan nama berkas", () => {
    const h = dispositionOf('a/b"c\r\nX: y.pdf');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toContain("attachment;");
    expect(h).not.toContain("/");
  });
});

describe("allowed (pembatas laju)", () => {
  const mk = (r: () => Promise<{ success: boolean }>): Limiter => ({ limit: r });
  it("tanpa binding: izinkan", async () => {
    expect(await allowed(undefined, "k")).toBe(true);
  });
  it("mengikuti hasil pembatas", async () => {
    expect(await allowed(mk(async () => ({ success: true })), "k")).toBe(true);
    expect(await allowed(mk(async () => ({ success: false })), "k")).toBe(false);
  });
  it("bila pembatas error: izinkan", async () => {
    expect(await allowed(mk(async () => { throw new Error("x"); }), "k")).toBe(true);
  });
});

describe("mailDomains / isOurs", () => {
	it("memakai MAIL_DOMAIN saja bila MAIL_DOMAINS kosong", () => {
		expect(mailDomains({ MAIL_DOMAIN: "Mail.Contoh.com" })).toEqual(["mail.contoh.com"]);
	});
	it("menggabungkan, merapikan, dan membuang duplikat serta nilai tidak valid", () => {
		const env = { MAIL_DOMAIN: "a.com", MAIL_DOMAINS: "a.com, B.org ,bukan domain,,c.io" };
		expect(mailDomains(env)).toEqual(["a.com", "b.org", "c.io"]);
	});
	it("hanya menerima alamat di domain yang terdaftar", () => {
		const env = { MAIL_DOMAIN: "a.com", MAIL_DOMAINS: "b.org" };
		expect(isOurs(env, "x@a.com")).toBe(true);
		expect(isOurs(env, "x@b.org")).toBe(true);
		expect(isOurs(env, "x@evil.com")).toBe(false);
		expect(isOurs(env, "x@sub.a.com")).toBe(false);
		expect(isOurs(env, "@a.com")).toBe(false);
	});
});
