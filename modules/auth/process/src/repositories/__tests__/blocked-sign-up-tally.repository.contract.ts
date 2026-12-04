/** The cases every refused sign-up tally answers alike, in memory and in Redis. */
import { expect, it } from "vitest";

import {
  BLOCKED_SIGN_UPS_KEPT_PER_MINUTE,
  type BlockedSignUpTallyRepository,
} from "../blocked-sign-up-tally.repository.ts";

const blocked = (n: number) => ({
  email: `riley${n}@temp-mail.cc`,
  reason: "Throwaway email domain",
  country: n % 2 === 0 ? "NL" : null,
});

export function describeBlockedSignUpTallyContract({
  create,
  minute,
}: {
  create: () => BlockedSignUpTallyRepository;
  /** A minute no other run of the suite shares. */
  minute: () => number;
}): void {
  /** @scenario "A flood of refused sign-ups posts one card and one summary a minute" */
  it("numbers a minute's refusals and keeps the first few after the opener", async () => {
    const tally = create();
    const at = minute();
    const total = BLOCKED_SIGN_UPS_KEPT_PER_MINUTE + 5;

    const positions: number[] = [];
    for (let n = 1; n <= total; n++) {
      positions.push(await tally.record({ minute: at, blocked: blocked(n) }));
    }

    expect(positions).toEqual(Array.from({ length: total }, (_, index) => index + 1));
    const rest = await tally.rest({ minute: at });
    expect(rest.total).toBe(total - 1);
    expect(rest.blocked).toHaveLength(BLOCKED_SIGN_UPS_KEPT_PER_MINUTE);
    expect(rest.blocked[0]).toEqual(blocked(2));
  });

  it("starts the next minute over", async () => {
    const tally = create();
    const at = minute();
    await tally.record({ minute: at, blocked: blocked(1) });
    await tally.record({ minute: at, blocked: blocked(2) });

    expect(await tally.record({ minute: at + 1, blocked: blocked(3) })).toBe(1);
    expect(await tally.rest({ minute: at + 1 })).toEqual({ total: 0, blocked: [] });
  });

  it("answers an empty minute with nothing", async () => {
    expect(await create().rest({ minute: minute() })).toEqual({ total: 0, blocked: [] });
  });
}
