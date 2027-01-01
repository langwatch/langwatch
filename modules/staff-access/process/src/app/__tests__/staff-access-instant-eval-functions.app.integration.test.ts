/**
 * @vitest-environment node
 * The staff function that sets an organization's Instant Evals monthly maximum, over the real
 * module: request, approve, redeem, call. The judge is a stand-in.
 * @see modules/instant-eval/specs/instant-eval-monthly-maximum.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  OLIVIA,
  redeemedSession,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const SET = "instant_eval.set_monthly_maximum";

async function caller() {
  const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({
    world: w,
    scopes: ["org:support"],
    functions: [SET],
    typedOrganizationName: ACME.name,
  });
  return { w, call: (input: unknown) => w.app.callFunction({ session, name: SET, input }) };
}

describe("given a redeemed org:support session on ACME naming instant_eval.set_monthly_maximum", () => {
  /** @scenario "instant_eval.set_monthly_maximum sets and clears the approved organization's maximum" */
  it("sets the amount, then clears it, on ACME after the audit row", async () => {
    const { w, call } = await caller();

    const set = await call({ monthlyMaximumUsd: 50 });
    const cleared = await call({});

    expect(set.output).toEqual({
      monthlyMaximumUsd: 50,
      isApplied: true,
      usedNanoUsd: 2_000_000_000,
    });
    expect(cleared.output).toMatchObject({ monthlyMaximumUsd: null, isApplied: false });
    expect(w.state.judgeMaximums).toMatchObject([
      { organizationId: ACME.id, monthlyMaximumUsd: 50 },
      { organizationId: ACME.id, monthlyMaximumUsd: null },
    ]);
    const write = w.state.audit.findIndex(
      (row) => row.action === "staffAccess.write" && row.organizationId === ACME.id,
    );
    expect(w.state.audit[write]).toMatchObject({
      userId: OLIVIA,
      metadata: { functionName: SET, reason: expect.any(String) },
    });
    expect(write).toBeLessThan(w.state.judgeMaximums[0]?.auditRowsBefore ?? 0);
  });

  /** @scenario "instant_eval.set_monthly_maximum refuses zero and another organization" */
  it("refuses a zero amount and an organization, asking the judge nothing", async () => {
    const { w, call } = await caller();

    for (const input of [
      { monthlyMaximumUsd: 0 },
      { monthlyMaximumUsd: 5, organizationId: GLOBEX.id },
    ]) {
      await expect(codeOf(call(input)), JSON.stringify(input)).resolves.toBe(
        "staff_function_bad_input",
      );
    }
    expect(w.state.judgeMaximums).toEqual([]);
  });
});
