/**
 * An open socket is held to the decision that let it in, asked again before it is sent anything.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import { ProjectInvalidCredentialsError } from "../../errors.ts";
import { OPEN_ACCESS_MAX_AGE_MS } from "../open-access.ts";
import { OpenSocketAccess } from "../open-socket-access.ts";

function openSocket() {
  const door: { failure: Error | null; asked: number } = { failure: null, asked: 0 };
  let now = 0;
  const access = OpenSocketAccess.create({
    path: "/sockets",
    now: () => now,
    askAgain: async () => {
      door.asked += 1;
      if (door.failure) throw door.failure;
    },
  });
  return { access, door, wait: (ms: number) => (now += ms) };
}

describe("given a socket the door let in", () => {
  /** @scenario "PP61e An agent's open connection is sent no call once its access has ended" */
  it("keeps an answer for two minutes, then asks once for all who wait", async () => {
    const { access, door, wait } = openSocket();

    wait(OPEN_ACCESS_MAX_AGE_MS - 1);
    expect(await access.findRefusal()).toBeNull();
    expect(door.asked).toBe(0);

    wait(1);
    expect(await Promise.all([access.findRefusal(), access.findRefusal()])).toEqual([null, null]);
    expect(await access.findRefusal()).toBeNull();
    expect(door.asked).toBe(1);
  });

  /** @scenario "PP61e An agent's open connection is sent no call once its access has ended" */
  it("stays refused once refused", async () => {
    const { access, door, wait } = openSocket();
    const refusal = new ProjectInvalidCredentialsError();
    door.failure = refusal;
    wait(OPEN_ACCESS_MAX_AGE_MS);

    expect(await access.findRefusal()).toBe(refusal);
    door.failure = null;
    expect(await access.findRefusal()).toBe(refusal);
    expect(door.asked).toBe(1);
  });

  /** @scenario "PP61f An agent's open connection outlasts a check that cannot be made" */
  it("goes on while the door cannot answer, and asks again later", async () => {
    const { access, door, wait } = openSocket();
    door.failure = new Error("the store is away");
    wait(OPEN_ACCESS_MAX_AGE_MS);
    expect(await access.findRefusal()).toBeNull();

    door.failure = new ProjectInvalidCredentialsError();
    expect(await access.findRefusal()).toBeNull();
    wait(OPEN_ACCESS_MAX_AGE_MS);
    expect(await access.findRefusal()).toBe(door.failure);
  });
});
