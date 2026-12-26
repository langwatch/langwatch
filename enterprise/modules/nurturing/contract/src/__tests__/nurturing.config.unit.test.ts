// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** @see enterprise/modules/nurturing/specs/email-verified-sync.feature */
import { ConfigParseError, parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { nurturingConfig } from "../nurturing.config.ts";

const read = (environment: Record<string, string>) =>
  parseProcessConfig({ owners: [{ name: "nurturing", config: nurturingConfig }], environment });

describe("nurturing server configuration", () => {
  describe("given an email verified sync setting the config cannot read", () => {
    /** @scenario "A bad email verified sync setting stops the boot and names the setting" */
    it.each([
      { env: "NURTURING_EMAIL_VERIFIED_SYNC", value: "true" },
      { env: "NURTURING_EMAIL_VERIFIED_SYNC_SCOPE", value: "all" },
      {
        env: "NURTURING_EMAIL_VERIFIED_SYNC_USER_IDS",
        value: Array.from({ length: 501 }, (_, index) => `user-${index}`).join(","),
      },
      { env: "NURTURING_EMAIL_VERIFIED_SYNC_MAX_PER_RUN", value: "10001" },
      { env: "NURTURING_EMAIL_VERIFIED_SYNC_LATER_RUNS_BEFORE_ALARM", value: "0" },
    ])("refuses the boot naming $env", ({ env, value }) => {
      expect(() => read({ [env]: value })).toThrow(ConfigParseError);
      expect(() => read({ [env]: value })).toThrow(env);
    });
  });

  describe("given who the email verified sync covers", () => {
    /** @scenario "Everyone is synced only when the scope says so" */
    it("is the list unless the scope setting, spelt right, says everyone", () => {
      const scopeOf = (environment: Record<string, string>) =>
        read(environment).nurturing.emailVerifiedSync.scope;

      expect(scopeOf({})).toBe("list");
      expect(scopeOf({ NURTURING_EMAIL_VERIFIED_SYNC_SCOP: "everyone" })).toBe("list");
      expect(scopeOf({ NURTURING_EMAIL_VERIFIED_SYNC_SCOPE: "" })).toBe("list");
      expect(scopeOf({ NURTURING_EMAIL_VERIFIED_SYNC_SCOPE: "everyone" })).toBe("everyone");
    });
  });

  describe("given a Customer.io base with an @ after the host", () => {
    it("is taken, as it names no user", () => {
      const { schema } = nurturingConfig.customerIoBaseUrl;

      expect(schema.validate("https://proxy.example/v1/a@b")).toBe(true);
    });
  });
});
