/**
 * What an agent's request tells its owner's browsers, through the module over its memory stores.
 * @see modules/staff-access/specs/staff-access-notifications.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const world = () => staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });

type World = ReturnType<typeof world>;

async function ask(
  w: World,
  scopes: Parameters<typeof requestBody>[0]["scopes"] = ["org:metadata"],
) {
  const agent = await w.enrol();
  w.state.mail.length = 0;
  const body = requestBody({ scopes });
  return { body, created: await w.app.createRequest({ session: agent.session, body }) };
}

describe("when an agent asks for access", () => {
  describe("given its owner and another operator both turned notifications on", () => {
    /** @scenario "A request pushes to the owner alone" */
    it("pushes to the owner alone, opening the approval page", async () => {
      const w = world();
      w.state.notificationChoices.set(OLIVIA, "enabled").set(PEDRO, "enabled");

      const { created } = await ask(w);

      expect(w.state.pushes.map((push) => [push.userId, push.message.url])).toEqual([
        [OLIVIA, `/ops/agents/approve/${created.requestId}`],
      ]);
    });

    /** @scenario "The push names the agent and nothing the agent wrote" */
    it("names the agent and nothing about the customer, the reason or the machine", async () => {
      const w = world();
      w.state.notificationChoices.set(OLIVIA, "enabled");

      const { body } = await ask(w);

      const [push] = w.state.pushes;
      expect(push?.message.title).toBe("laptop agent asks for access");
      const shown = JSON.stringify(push);
      for (const secret of [ACME.name, ACME.id, body.reason, body.machine]) {
        expect(secret).not.toBe("");
        expect(shown).not.toContain(secret);
      }
    });

    /** @scenario "A request push belongs to no customer's project" */
    it.each([[["org:metadata"]], [["ops:read"]]] as const)(
      "names no project for %s",
      async (scopes) => {
        const w = world();
        w.state.notificationChoices.set(OLIVIA, "enabled");

        await ask(w, [...scopes]);

        expect(w.state.pushes.map((push) => push.projectId)).toEqual([null]);
      },
    );

    /** @scenario "The push is worth nothing once the request expires" */
    it("expires with the request", async () => {
      const w = world();
      w.state.notificationChoices.set(OLIVIA, "enabled");

      const { created } = await ask(w);

      expect(w.state.pushes[0]?.expiresAtMs).toBe(Date.parse(created.expiresAt));
    });
  });

  describe("given its owner did not turn notifications on", () => {
    /** @scenario "An owner who has not turned notifications on is only emailed" */
    it.each([null, "declined"] as const)(
      "only emails an owner whose choice is %s",
      async (choice) => {
        const w = world();
        if (choice) w.state.notificationChoices.set(OLIVIA, choice);
        w.state.notificationChoices.set(PEDRO, "enabled");

        await ask(w);

        expect(w.state.pushes).toEqual([]);
        expect(w.state.mail).toHaveLength(1);
      },
    );
  });

  describe("given its owner lost the operator grant", () => {
    /** @scenario "An owner who lost the operator grant is not pushed" */
    it("pushes nothing", async () => {
      const w = world();
      w.state.notificationChoices.set(OLIVIA, "enabled");
      const agent = await w.enrol();
      await w.revokeOperator(OLIVIA);

      await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["org:metadata"] }),
      });

      expect(w.state.pushes).toEqual([]);
    });
  });

  describe("given notifications cannot be queued", () => {
    /** @scenario "A push that cannot be queued leaves the request and the email standing" */
    it("creates the request and emails the owner", async () => {
      const w = world();
      w.state.notificationChoices.set(OLIVIA, "enabled");
      w.state.pushRefused = true;

      const { created } = await ask(w);

      expect(created.requestId).not.toBe("");
      expect(w.state.pushes).toEqual([]);
      expect(w.state.mail).toHaveLength(1);
    });
  });

  describe("given the owner's choice cannot be read", () => {
    /** @scenario "A notification choice that cannot be read leaves the request and the email standing" */
    it("creates the request and emails the owner", async () => {
      const w = world();
      w.state.notificationChoicesRefused = true;

      const { created } = await ask(w);

      expect(created.requestId).not.toBe("");
      expect(w.state.mail).toHaveLength(1);
    });
  });
});
