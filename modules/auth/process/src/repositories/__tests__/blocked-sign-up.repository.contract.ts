/** The cases every refused sign-up store answers alike, in memory and in Redis. */
import { expect, it } from "vitest";

import type {
  BlockedSignUpRecord,
  BlockedSignUpRepository,
} from "../blocked-sign-up.repository.ts";

export function describeBlockedSignUpContract({
  create,
  blockId,
}: {
  create: () => BlockedSignUpRepository;
  /** A blockId no other run of the suite shares. */
  blockId: () => string;
}): void {
  it("finds the refused address it kept under its blockId", async () => {
    const store = create();
    const record: BlockedSignUpRecord = {
      blockId: blockId(),
      email: "morgan@temp-mail.example",
      reason: "challenge_failed",
      door: "email",
      country: "NL",
      at: 1_765_000_000_000,
    };

    await store.record(record);

    await expect(store.find({ blockId: record.blockId })).resolves.toEqual([record]);
  });

  it("finds nothing for a blockId it never kept", async () => {
    await expect(create().find({ blockId: blockId() })).resolves.toEqual([]);
  });
}
