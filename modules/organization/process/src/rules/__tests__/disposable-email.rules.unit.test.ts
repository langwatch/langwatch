/**
 * @vitest-environment node
 * @see specs/auth/sign-up-disposable-email.feature
 */
import { describe, expect, it } from "vitest";

import DISPOSABLE_SOURCE from "../disposable-email-domains.source.json" with { type: "json" };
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
        "ripelane.com",
        "mail.ripelane.com",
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
      for (const domain of [
        "notexample.com",
        "example.com.acme.io",
        "testing.com",
        "example.co",
        "notripelane.com",
      ]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(false);
      }
    });
  });

  describe("when the domain is a throwaway inbox only the larger community list carries", () => {
    /** @scenario "A throwaway inbox service only the larger community list carries is refused" */
    it("matches each service, on any subdomain", () => {
      for (const domain of [
        "thepiratebay.cloud",
        "temp-mail.cc",
        "Temp-Mail.IO",
        "tempmail.net",
        "tempmail.dev",
        "tempm.com",
        "10minutemail.org",
        "mx.temp-mail.cc",
      ]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(true);
      }
      expect(isDisposableEmailDomain({ domain: "nottemp-mail.cc" })).toBe(false);
    });
  });

  describe("when the domain is a real provider the curated list dropped", () => {
    /** @scenario "A real domain with paid mail that only the larger list carries is admitted" */
    it("does not match a domain the refresh left open for its paid mail", () => {
      expect(DISPOSABLE_SOURCE.leftOpen.length).toBeGreaterThan(1000);
      for (const domain of DISPOSABLE_SOURCE.leftOpen) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(false);
        expect(isDisposableEmailDomain({ domain: `${domain.toUpperCase()}.` }), domain).toBe(false);
      }
    });

    /** @scenario "A throwaway service whose mail a paid provider receives stays refused" */
    it("still matches a service whose name says throwaway, wherever its mail goes", () => {
      for (const domain of [
        "mytemp-mail.com",
        "tempemail.cloud",
        "spambox.pl",
        "tempgbox.net",
        "mailtempo.com",
        "minutemail.co",
        "temp.qwertz.me",
      ]) {
        expect(isDisposableEmailDomain({ domain }), domain).toBe(true);
      }
    });

    /** @scenario "A real mail provider the curated list dropped stays admitted" */
    it("does not match it, though the larger list still carries it", () => {
      for (const domain of ["sify.com", "hola.org", "99.com", "21cn.com"]) {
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
