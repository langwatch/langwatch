/** Spec: packages/eventing/specs/refused-payload-logging.feature */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { mapValidationIssues } from "../errors.ts";

describe("mapValidationIssues", () => {
  /** @scenario "A refused payload is logged by the rule and the path that refused it" */
  it("keeps the rule and the path, and no key the sender chose", () => {
    const schema = z.object({
      spans: z.array(z.strictObject({ name: z.string() })),
      metadata: z.record(z.string(), z.string()),
    });
    const refused = schema.safeParse({
      spans: [{ name: 1, zq7marka: 1 }],
      metadata: { "said zq7marka to me": 1, plain: 2 },
    });

    const issues = mapValidationIssues(refused.error?.issues ?? []);

    expect(issues.map(({ path, code }) => [path, code])).toEqual([
      ["spans[0].name", "invalid_type"],
      ["spans[0]", "unrecognized_keys"],
      ["metadata.[withheld: 19 characters]", "invalid_type"],
      ["metadata.plain", "invalid_type"],
    ]);
    expect(JSON.stringify(issues)).not.toContain("zq7marka");
  });
});
