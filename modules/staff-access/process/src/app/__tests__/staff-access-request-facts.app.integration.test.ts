/**
 * The steps of a request recorded for the operators' open pages, over the memory stores.
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
} from "./support/staff-access-world.ts";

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

const changesOf = (w: World, reader = OLIVIA) =>
  w.state.steps.filter(({ tenantId }) => tenantId === reader).map(({ change }) => change);

describe("when a request moves through its life", () => {
  /** @scenario "Each step of a request is recorded once for each operator" */
  it("records each step for the owner and another operator, with the request's id alone", async () => {
    const w = world();

    const requestId = await runToItsEnd(w);

    for (const reader of [OLIVIA, PEDRO]) {
      expect(changesOf(w, reader)).toEqual(["requested", "approved", "redeemed", "ended"]);
    }
    for (const step of w.state.steps) {
      expect(Object.keys(step).toSorted()).toEqual([
        "change",
        "occurredAt",
        "requestId",
        "tenantId",
      ]);
      expect(step.requestId).toBe(requestId);
    }
  });

  /** @scenario "Each step of a request is recorded once for each operator" */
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
  /** @scenario "Each step of a request is recorded once for each operator" */
  it("takes each step all the same", async () => {
    const w = world();
    w.state.stepsRefused = true;

    const requestId = await runToItsEnd(w);

    const [row] = await w.repositories.requests.findById({ id: requestId });
    expect(row?.revokedAt).not.toBeNull();
    expect(w.state.steps).toEqual([]);
  });
});
