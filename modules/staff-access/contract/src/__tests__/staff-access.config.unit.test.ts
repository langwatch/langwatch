/**
 * @see modules/staff-access/specs/staff-access-functions-infra.feature
 */
import { describe, expect, it } from "vitest";

import { OPS_INFRA_MAX_LAMBDA_ARNS, opsInfraLambdaArnsSchema } from "../staff-access.config.ts";

const arns = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `arn:aws:lambda:eu-central-1:123456789012:function:fn${index}`,
  ).join(",");

describe("LANGWATCH_OPS_INFRA_LAMBDA_ARNS", () => {
  describe("when the allowlist names more functions than the cap", () => {
    /** @scenario "A Lambda allowlist over 50 functions refuses the configuration" */
    it("refuses it with a message naming the cap", () => {
      const parsed = opsInfraLambdaArnsSchema.safeParse(arns(OPS_INFRA_MAX_LAMBDA_ARNS + 1));

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toContain(`more than ${OPS_INFRA_MAX_LAMBDA_ARNS}`);
    });
  });

  describe("when the allowlist is at the cap or blank", () => {
    /** @scenario "A Lambda allowlist over 50 functions refuses the configuration" */
    it("accepts 50 functions, ignoring empty entries", () => {
      const parsed = opsInfraLambdaArnsSchema.safeParse(`${arns(OPS_INFRA_MAX_LAMBDA_ARNS)},, `);

      expect(parsed.success).toBe(true);
    });

    it("reads a blank value as unset", () => {
      expect(opsInfraLambdaArnsSchema.parse("  ")).toBeUndefined();
    });
  });
});
