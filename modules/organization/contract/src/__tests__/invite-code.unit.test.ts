import { describe, expect, it } from "vitest";

import { organizationApiAcceptInviteInputSchema } from "../organization.trpc-schemas.ts";

const accepts = (inviteCode: string) =>
  organizationApiAcceptInviteInputSchema.validate({ inviteCode });

describe("given an invitation code sent to be accepted", () => {
  /** @scenario "An invitation code holding a control character is refused before any read" */
  it.each(["", "\u0000", "code\u0000", "co\nde", "code\u007f", "\uD800"])(
    "refuses %j",
    (inviteCode) => {
      expect(accepts(inviteCode)).toBe(false);
    },
  );

  it.each(["code-1", "invite_00ABcd1234EfGh5678IjKl", "V1StGXR8_Z5jdHi6B-myT"])(
    "takes %j",
    (inviteCode) => {
      expect(accepts(inviteCode)).toBe(true);
    },
  );
});
