/**
 * The steps of a request recorded for its owner's open page, over the memory stores.
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { OLIVIA, requestBody, staffAccessWorld, VERIFIER } from "./support/staff-access-world.ts";

const world = () => staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });

type World = ReturnType<typeof world>;

async function ask(w: World) {
  const agent = await w.enrol();
  const body = requestBody({ scopes: ["org:metadata"] });
  const { requestId } = await w.app.createRequest({ session: agent.session, body });
  return { agent, requestId };
}

async function runToItsEnd(w: World) {
  const { agent, requestId } = await ask(w);
  await w.approve({ choice: { requestId, spendApproved: false } });
  await w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER });
  await w.app.revokeSession({ ...w.operator(OLIVIA), requestId });
  return requestId;
}

const changesOf = (w: World) => w.state.steps.map(({ change }) => change);

describe("when a request moves through its life", () => {
  /** @scenario "Each step of a request is recorded once, for its owner" */
  it("records each step under its owner, with the request's id alone", async () => {
    const w = world();

    const requestId = await runToItsEnd(w);

    expect(changesOf(w)).toEqual(["requested", "approved", "redeemed", "ended"]);
    for (const { change: _change, occurredAt: _occurredAt, ...rest } of w.state.steps) {
      expect(rest).toEqual({ tenantId: OLIVIA, requestId });
    }
  });

  /** @scenario "Each step of a request is recorded once, for its owner" */
  it("records a denied and a withdrawn request", async () => {
    const denied = world();
    const withdrawn = world();

    await denied.app.deny({ ...denied.operator(OLIVIA), requestId: (await ask(denied)).requestId });
    const { agent, requestId } = await ask(withdrawn);
    await withdrawn.app.withdrawRequest({ session: agent.session, requestId });

    expect(changesOf(denied)).toEqual(["requested", "denied"]);
    expect(changesOf(withdrawn)).toEqual(["requested", "withdrawn"]);
  });
});

describe("when the steps cannot be recorded", () => {
  /** @scenario "Each step of a request is recorded once, for its owner" */
  it("takes each step all the same", async () => {
    const w = world();
    w.state.stepsRefused = true;

    const requestId = await runToItsEnd(w);

    const [row] = await w.repositories.requests.findById({ id: requestId });
    expect(row?.revokedAt).not.toBeNull();
    expect(w.state.steps).toEqual([]);
  });
});
