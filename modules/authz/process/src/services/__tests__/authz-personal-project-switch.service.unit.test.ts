import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { MemoryReleaseFlagsChannel } from "../../channels/memory/memory.release-flags.channel.ts";
import {
  AuthzPersonalProjectSwitchService,
  PERSONAL_PROJECTS_OVERSEER_FLAG as flag,
} from "../authz-personal-project-switch.service.ts";

const ORG = "org-1";

type Turn = "on" | "off" | "unreadable";

function world() {
  const flags = MemoryReleaseFlagsChannel.create();
  const { logger } = createTestLogger();
  const service = AuthzPersonalProjectSwitchService.create({ flags, logger });
  return {
    read: (organizationId = ORG) => service.findSwitches({ organizationId }),
    turn: (to: Turn, organizationId = ORG) => {
      const target = { flag, organizationId } as const;
      if (to === "on") flags.release(target);
      if (to === "off") flags.withhold(target);
      if (to === "unreadable") flags.makeUnreadable(target);
    },
  };
}

const TURNS = [
  { to: "off", isOpen: false },
  { to: "on", isOpen: true },
] as const;

describe("AuthzPersonalProjectSwitchService", () => {
  /** @scenario "PP14 Who is let in, by state" */
  it("is closed where nobody has set the flag", async () => {
    expect(await world().read()).toEqual({ isOpen: false });
  });

  it.each(TURNS)("reads the flag $to", async ({ to, isOpen }) => {
    const { read, turn } = world();
    turn(to);

    expect(await read()).toEqual({ isOpen });
  });

  /** @scenario "PP14b One organisation's switch leaves the others as they are" */
  it("reads each organization's own", async () => {
    const { read, turn } = world();
    turn("on");

    expect(await read()).toEqual({ isOpen: true });
    expect(await read("org-2")).toEqual({ isOpen: false });
  });

  describe("given the flag cannot be read", () => {
    /** @scenario "PP16 A switch that cannot be read keeps its last answer" */
    it.each(TURNS)("keeps the last read, $to", async ({ to, isOpen }) => {
      const { read, turn } = world();
      turn(to);
      await read();
      turn("unreadable");

      expect(await read()).toEqual({ isOpen });
      expect(await read()).toEqual({ isOpen });
    });

    /** @scenario "PP16 A switch that cannot be read keeps its last answer" */
    it("counts as off where never read, whatever another organization read", async () => {
      const { read, turn } = world();
      turn("on", "org-2");
      await read("org-2");
      turn("unreadable");

      expect(await read()).toEqual({ isOpen: false });
    });
  });
});
