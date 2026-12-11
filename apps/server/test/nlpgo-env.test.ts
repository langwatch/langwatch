import { describe, expect, it } from "vitest";

import { nlpgoInheritedEnv } from "../src/services/nlpgo.ts";

describe("nlpgoInheritedEnv", () => {
  describe("when the shell and .env hold the private endpoints key pair (ADR-203)", () => {
    const env = nlpgoInheritedEnv({
      processEnv: { LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY: "from-shell", PATH: "/bin" },
      envFromFile: {
        LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY: "from-file",
        LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY: "verify",
      },
    });

    /** @scenario "Only the app and the workers hold the signing key" */
    it("keeps the signing key from the engine, which could otherwise forge bindings", () => {
      expect(env).not.toHaveProperty("LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY");
    });

    it("passes the verify key and everything else through, .env winning", () => {
      expect(env).toMatchObject({ LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY: "verify", PATH: "/bin" });
    });
  });
});
