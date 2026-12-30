import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  assertGatewaySecretsAllOrNone,
  GATEWAY_SECRET_MIN_LENGTH,
  GatewaySecretsConfigurationError,
  isUsablePreviousGatewaySecret,
} from "../gateway.config.ts";

/** Long enough to clear the floor without writing a length into the literal. */
const provisioned = (label: string): string => label.padEnd(GATEWAY_SECRET_MIN_LENGTH, "0");

const refusalFor = (source: Record<string, string>): GatewaySecretsConfigurationError => {
  try {
    assertGatewaySecretsAllOrNone(source);
  } catch (error) {
    if (error instanceof GatewaySecretsConfigurationError) return error;
    throw error;
  }
  throw new Error("the configuration was accepted");
};

/** The KEY=value lines of the repository's .env.example, quotes stripped. */
const envExampleValues = (): Record<string, string> => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(path.join(here, "../../../../../.env.example"), "utf-8");
  const entries = text.split("\n").flatMap((line) => {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match?.[1]) return [];
    return [[match[1], (match[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2")] as const];
  });
  return Object.fromEntries(entries);
};

describe("given a fresh .env copied from .env.example", () => {
  describe("when the gateway secrets are validated", () => {
    /** @scenario "A fresh clone with no gateway secrets set boots clean" */
    it("accepts the configuration without any gateway secret", () => {
      expect(() => assertGatewaySecretsAllOrNone(envExampleValues())).not.toThrow();
    });
  });
});

describe("given the AI Gateway secrets", () => {
  describe("when none of them is set", () => {
    it("accepts the configuration", () => {
      expect(() => assertGatewaySecretsAllOrNone({})).not.toThrow();
    });

    it("reads a blank export as unset rather than as a value", () => {
      expect(() =>
        assertGatewaySecretsAllOrNone({
          LW_GATEWAY_INTERNAL_SECRET: "",
          LW_GATEWAY_JWT_SECRET: "   ",
        }),
      ).not.toThrow();
    });
  });

  describe("when all three are set", () => {
    it("accepts the configuration", () => {
      expect(() =>
        assertGatewaySecretsAllOrNone({
          LW_GATEWAY_INTERNAL_SECRET: provisioned("internal"),
          LW_GATEWAY_JWT_SECRET: provisioned("jwt"),
          LW_VIRTUAL_KEY_PEPPER: provisioned("pepper"),
        }),
      ).not.toThrow();
    });
  });

  describe("when only some of them are set", () => {
    /** @scenario "Setting only some gateway secrets surfaces a self-documenting error" */
    it("names every missing variable and the all-or-none rule", () => {
      const refusal = refusalFor({
        LW_GATEWAY_INTERNAL_SECRET: provisioned("internal"),
      });

      expect(refusal.envs).toEqual(["LW_GATEWAY_JWT_SECRET", "LW_VIRTUAL_KEY_PEPPER"]);
      expect(refusal.message).toContain("LW_GATEWAY_JWT_SECRET");
      expect(refusal.message).toContain("LW_VIRTUAL_KEY_PEPPER");
      expect(refusal.message).toContain("Set all three");
      expect(refusal.message).toContain("or none of them");
    });
  });

  describe("when a value is shorter than the floor", () => {
    /** @scenario "A gateway secret shorter than the minimum length is refused" */
    it("names the variable, the minimum, and the command that generates one", () => {
      const refusal = refusalFor({
        LW_GATEWAY_INTERNAL_SECRET: "too-short",
      });

      expect(refusal.envs).toEqual(["LW_GATEWAY_INTERNAL_SECRET"]);
      expect(refusal.message).toContain("LW_GATEWAY_INTERNAL_SECRET");
      expect(refusal.message).toContain(`${GATEWAY_SECRET_MIN_LENGTH} characters`);
      expect(refusal.message).toContain("openssl rand -hex 32");
    });

    it("reports the length rather than the two variables not reached yet", () => {
      const refusal = refusalFor({ LW_GATEWAY_JWT_SECRET: "short" });

      expect(refusal.message).not.toContain("or none of them");
    });
  });
});

describe("given a previous gateway secret set for a rotation", () => {
  const current = {
    LW_GATEWAY_INTERNAL_SECRET: provisioned("internal"),
    LW_GATEWAY_JWT_SECRET: provisioned("jwt"),
    LW_VIRTUAL_KEY_PEPPER: provisioned("pepper"),
  };

  describe("when it is shorter than the floor", () => {
    /** @scenario "A previous gateway secret shorter than the minimum length is refused" */
    it("refuses a placeholder previous secret and names the variable", () => {
      for (const env of [
        "LW_GATEWAY_INTERNAL_SECRET_PREVIOUS",
        "LW_GATEWAY_JWT_SECRET_PREVIOUS",
      ] as const) {
        const refusal = refusalFor({ ...current, [env]: "unset" });

        expect(refusal.envs).toEqual([env]);
        expect(refusal.message).toContain(`${GATEWAY_SECRET_MIN_LENGTH} characters`);
      }
    });

    /** @scenario "A previous gateway secret shorter than the minimum length is refused" */
    it("is not usable as a previous secret", () => {
      expect(isUsablePreviousGatewaySecret("unset")).toBe(false);
      expect(
        isUsablePreviousGatewaySecret(`  ${"x".repeat(GATEWAY_SECRET_MIN_LENGTH - 1)}  `),
      ).toBe(false);
    });
  });

  describe("when it clears the floor", () => {
    it("accepts the configuration and keeps the value usable", () => {
      const previous = provisioned("previous");

      expect(() =>
        assertGatewaySecretsAllOrNone({
          ...current,
          LW_GATEWAY_INTERNAL_SECRET_PREVIOUS: previous,
        }),
      ).not.toThrow();
      expect(isUsablePreviousGatewaySecret(previous)).toBe(true);
    });
  });

  describe("when it is blank", () => {
    it("reads it as unset", () => {
      expect(() =>
        assertGatewaySecretsAllOrNone({ ...current, LW_GATEWAY_INTERNAL_SECRET_PREVIOUS: "  " }),
      ).not.toThrow();
      expect(isUsablePreviousGatewaySecret("  ")).toBe(false);
      expect(isUsablePreviousGatewaySecret(undefined)).toBe(false);
    });
  });
});
