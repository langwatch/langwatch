/**
 * @vitest-environment node
 * Spec: modules/data-privacy/specs/data-privacy-service.feature
 */
import { describe, expect, it } from "vitest";

import { readStoredDataPrivacyConfig } from "../stored-data-privacy-config.rules.ts";

const read = (stored: unknown) => readStoredDataPrivacyConfig(stored).config;

describe("readStoredDataPrivacyConfig", () => {
  describe("given a rule this release knows whole", () => {
    it("answers it as stored, with nothing unread", () => {
      const config = {
        categories: { input: { disposition: "capture" } },
        pii: { level: "disabled" },
        secrets: { enabled: false },
      };

      expect(readStoredDataPrivacyConfig(config)).toEqual({ config, unread: [] });
    });
  });

  describe("given a rule with one PII option of a later release", () => {
    const stored = {
      categories: { input: { disposition: "drop" }, output: { disposition: "capture" } },
      pii: { level: "strict", exceptPatterns: ["ACME-\\d+"], readLater: { secret: "value" } },
      secrets: { enabled: true, customPatterns: ["tok_\\w+"] },
      customAttributes: [{ pattern: "user.*", disposition: "restrict" }],
      laterPart: true,
    };

    /** @scenario "A stored rule with an option of a later release keeps every part this one knows" */
    it("keeps every other part, and names the option without its value", () => {
      const { config, unread } = readStoredDataPrivacyConfig(stored);

      expect(config).toEqual({
        categories: stored.categories,
        pii: { level: "strict", exceptPatterns: ["ACME-\\d+"] },
        secrets: stored.secrets,
        customAttributes: stored.customAttributes,
      });
      expect(unread.toSorted()).toEqual(["laterPart", "pii.readLater"]);
    });
  });

  describe("given a part this release cannot read", () => {
    const cases = [
      {
        part: "an unknown content handling drops the content",
        stored: { categories: { input: { disposition: "hash" } } },
        expected: { categories: { input: { disposition: "drop" } } },
      },
      {
        part: "content captured under an unknown condition is hidden",
        stored: { categories: { input: { disposition: "capture", onlyIf: "x" } } },
        expected: { categories: { input: { disposition: "restrict", audience: {} } } },
      },
      {
        part: "an unknown reader is left out and the known one stays",
        stored: {
          categories: {
            tools: { disposition: "restrict", audience: { admins: true, bots: true } },
          },
        },
        expected: {
          categories: { tools: { disposition: "restrict", audience: { admins: true } } },
        },
      },
      {
        part: "a restriction with an unknown condition is not open to all members",
        stored: {
          categories: {
            input: { disposition: "restrict", audience: { allMembers: true }, onlyIf: "x" },
          },
          customAttributes: [
            {
              pattern: "user.*",
              disposition: "restrict",
              audience: { allMembers: true, groupIds: ["group-1"] },
              onlyIf: "x",
            },
          ],
        },
        expected: {
          categories: { input: { disposition: "restrict", audience: {} } },
          customAttributes: [
            { pattern: "user.*", disposition: "restrict", audience: { groupIds: ["group-1"] } },
          ],
        },
      },
      {
        part: "an unknown PII level is strict and keeps the known options",
        stored: { pii: { level: "paranoid", fields: ["note"] } },
        expected: { pii: { level: "strict", fields: ["note"] } },
      },
      {
        part: "a custom list naming an unknown entity is strict",
        stored: { pii: { level: "custom", entities: ["PERSON", "SHOE_SIZE"] } },
        expected: { pii: { level: "strict" } },
      },
      {
        part: "PII redaction turned off under an unknown condition is strict",
        stored: { pii: { level: "disabled", onlyIf: "x" } },
        expected: { pii: { level: "strict" } },
      },
      {
        part: "secrets turned off under an unknown condition stay redacted",
        stored: { secrets: { enabled: false, customPatterns: ["tok_\\w+", 7], onlyIf: "x" } },
        expected: { secrets: { enabled: true, customPatterns: ["tok_\\w+"] } },
      },
      {
        part: "an attribute with an unknown handling is dropped, one with no pattern skipped",
        stored: { customAttributes: [{ pattern: "user.*", disposition: "hash" }, { path: "x" }] },
        expected: { customAttributes: [{ pattern: "user.*", disposition: "drop" }] },
      },
      {
        part: "a rule that is no object redacts and drops all it can",
        stored: "v2:abc",
        expected: {
          categories: {
            input: { disposition: "drop" },
            output: { disposition: "drop" },
            system: { disposition: "drop" },
            tools: { disposition: "drop" },
          },
          pii: { level: "strict" },
          secrets: { enabled: true },
        },
      },
    ];

    /** @scenario "A part of a stored rule this release cannot read takes the stricter reading" */
    it.each(cases)("$part", ({ stored, expected }) => {
      expect(read(stored)).toEqual(expected);
    });
  });
});
