/**
 * @vitest-environment node
 * @see specs/auth/sign-up-disposable-email.feature
 */
import { describe, expect, it } from "vitest";

import { isDisposableEmailDomain, refusesDisposableEmails } from "../disposable-email.rules.ts";

describe("refusesDisposableEmails", () => {
  /** @scenario "The cloud refuses disposable addresses and a self-hosted installation allows them by default" */
  it("refuses on the cloud and allows self-hosted when unset, and follows the setting when set", () => {
    expect(refusesDisposableEmails({ setting: undefined, isSaas: true })).toBe(true);
    expect(refusesDisposableEmails({ setting: undefined, isSaas: false })).toBe(false);
    expect(refusesDisposableEmails({ setting: "allow", isSaas: true })).toBe(false);
    expect(refusesDisposableEmails({ setting: "refuse", isSaas: false })).toBe(true);
  });
});

describe("isDisposableEmailDomain", () => {
  describe("when the domain or one of its parents is listed", () => {
    it("matches whatever the case and on any subdomain", () => {
      expect(isDisposableEmailDomain({ domain: "mailinator.com" })).toBe(true);
      expect(isDisposableEmailDomain({ domain: "Mailinator.COM" })).toBe(true);
      expect(isDisposableEmailDomain({ domain: "a.b.mailinator.com" })).toBe(true);
      expect(isDisposableEmailDomain({ domain: "mailinator.com." })).toBe(true);
      expect(isDisposableEmailDomain({ domain: "guerrillamail.com" })).toBe(true);
    });
  });

  describe("when the domain is reserved and can never receive mail", () => {
    /** @scenario "A reserved address that can never receive mail is refused like a disposable one" */
    it("matches example.com, .net and .org and anything under the reserved suffixes", () => {
      for (const domain of [
        "example.com",
        "Example.NET",
        "mail.example.org",
        "example.com.",
        "corp.test",
        "a.b.invalid",
        "app.localhost",
        "foo.example",
        "example",
        "test",
        "localhost",
      ]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(true);
      }
    });

    it("does not match look-alikes that merely contain a reserved name", () => {
      for (const domain of ["notexample.com", "example.com.acme.io", "testing.com", "example.co"]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(false);
      }
    });
  });

  describe("when the domain is on the hand-maintained supplement", () => {
    /** @scenario "A domain on the hand-maintained supplement is refused like a listed one" */
    it("matches whatever the case and on any subdomain, and no look-alike", () => {
      for (const domain of [
        "tempinbox.xyz",
        "TempInbox.XYZ",
        "mx.tempinbox.xyz",
        "ripelane.com",
        "mail.ripelane.com",
        "temp-mail.cc",
        "mail.temp-mail.cc",
      ]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(true);
      }
      for (const domain of ["nottempinbox.xyz", "notripelane.com", "nottemp-mail.cc"]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(false);
      }
    });
  });

  describe("when neither the domain nor a parent is listed", () => {
    it("does not match a permanent domain, a look-alike, a bare suffix or nothing", () => {
      expect(isDisposableEmailDomain({ domain: "acme.com" })).toBe(false);
      expect(isDisposableEmailDomain({ domain: "gmail.com" })).toBe(false);
      expect(isDisposableEmailDomain({ domain: "lookalikemailinator.com" })).toBe(false);
      expect(isDisposableEmailDomain({ domain: "com" })).toBe(false);
      expect(isDisposableEmailDomain({ domain: "" })).toBe(false);
    });
  });
});
