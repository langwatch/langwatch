/**
 * @vitest-environment node
 * An ownerless key on a REST route marked spends, sendsToUrl or mintsCredential is judged by auth's
 * real door on its project's organization, or its own when it names no project (ADR-220 decision
 * 4). @see packages/api/specs/email-confirmed-door.feature
 */
import { describe, expect, it } from "vitest";

import { answerOf, gatedDoor, REFUSED } from "./api-door-rest-email-gate.fixture.ts";

/** A door where only `org_confirmed` holds a confirmed member; `org_unconfirmed` holds none. */
async function doorWithOneConfirmedOrganization() {
  const door = await gatedDoor();
  await door.person({ name: "ada", confirmed: true, organizationId: "org_confirmed" });
  await door.person({ name: "bo", confirmed: false, organizationId: "org_unconfirmed" });
  return door;
}

describe("given a legacy project key that belongs to no person", () => {
  describe("when its project's organization holds no confirmed member", () => {
    /** @scenario "An ownerless project key is refused when its organization holds no confirmed member" */
    it("answers 403 email_confirmation_required, while another organization holds one", async () => {
      const door = await doorWithOneConfirmedOrganization();
      const { post, ran } = door.mount({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_unconfirmed_org" },
      });

      const answer = await answerOf(await post("/api/things/project_unconfirmed_org/run"));

      expect(answer).toEqual(REFUSED);
      expect(ran).toEqual([]);
    });
  });

  describe("when its project's organization holds a confirmed member", () => {
    /** @scenario "An ownerless project key passes when its organization holds a confirmed member" */
    it("answers 200", async () => {
      const door = await doorWithOneConfirmedOrganization();
      const { post, ran } = door.mount({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_confirmed_org" },
      });

      const answer = await answerOf(await post("/api/things/project_confirmed_org/run"));

      expect(answer.status).toBe(200);
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given an organization api key that belongs to no person and names no project", () => {
  describe("when it calls a route that mints a credential", () => {
    /** @scenario "An ownerless organization key is judged by its organization" */
    it("passes where its organization holds a confirmed member and is refused where none", async () => {
      const door = await doorWithOneConfirmedOrganization();
      const keyOf = (organization: string) =>
        door.mount({
          credential: "api_key",
          actor: null,
          scope: { tier: "organization", id: organization },
        });
      const holding = keyOf("org_confirmed");
      const empty = keyOf("org_unconfirmed");

      const answers = {
        holding: (await answerOf(await holding.post("/api/things/keys"))).status,
        empty: await answerOf(await empty.post("/api/things/keys")),
      };

      expect(answers).toEqual({ holding: 200, empty: REFUSED });
      expect({ holding: holding.ran, empty: empty.ran }).toEqual({
        holding: ["mintKey"],
        empty: [],
      });
    });
  });
});
