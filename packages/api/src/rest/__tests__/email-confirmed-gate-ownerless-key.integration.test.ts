/** @vitest-environment node */
/**
 * An ownerless key on a REST route marked spends, sendsToUrl or mintsCredential is judged by its
 * project's organization, or its own when it names no project (ADR-220 decision 4).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { describe, expect, it } from "vitest";

import { answerOf, mounted, nobodyConfirmed, REFUSED } from "./email-confirmed-gate.fixture.ts";

describe("given a legacy project key that belongs to no person", () => {
  describe("when its project's organization holds no confirmed member", () => {
    /** @scenario "An ownerless project key is refused when its organization holds no confirmed member" */
    it("asks about the key's project and answers 403 email_confirmation_required", async () => {
      const { post, ran, assertEmailConfirmed } = mounted({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_unconfirmed_org" },
        confirmations: nobodyConfirmed(),
      });

      const answer = await answerOf(await post("/api/things/project_unconfirmed_org/run"));

      expect(answer).toEqual(REFUSED);
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, projectId: "project_unconfirmed_org" }),
      );
      expect(ran).toEqual([]);
    });
  });

  describe("when its project's organization holds a confirmed member", () => {
    /** @scenario "An ownerless project key passes when its organization holds a confirmed member" */
    it("answers 200, having asked about the key's project", async () => {
      const { post, ran, assertEmailConfirmed } = mounted({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_confirmed_org" },
        confirmations: {
          people: new Set(),
          organizationsWithAConfirmedMember: new Set(["org_confirmed"]),
        },
      });

      const answer = await answerOf(await post("/api/things/project_confirmed_org/run"));

      expect(answer.status).toBe(200);
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, projectId: "project_confirmed_org" }),
      );
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given an organization api key that belongs to no person and names no project", () => {
  describe("when it calls a route that mints a credential", () => {
    /** @scenario "An ownerless organization key is judged by its organization" */
    it("passes where its organization holds a confirmed member and is refused where none", async () => {
      const keyOf = (organization: string, confirmed: readonly string[]) =>
        mounted({
          credential: "api_key",
          actor: null,
          scope: { tier: "organization", id: organization },
          confirmations: {
            people: new Set(),
            organizationsWithAConfirmedMember: new Set(confirmed),
          },
        });
      const holding = keyOf("org_confirmed", ["org_confirmed"]);
      const empty = keyOf("org_unconfirmed", ["org_confirmed"]);

      const answers = {
        holding: (await answerOf(await holding.post("/api/things/keys"))).status,
        empty: await answerOf(await empty.post("/api/things/keys")),
      };

      expect(answers).toEqual({ holding: 200, empty: REFUSED });
      expect(holding.assertEmailConfirmed).toHaveBeenCalledWith({
        userId: null,
        projectId: null,
        organizationId: "org_confirmed",
      });
      expect({ holding: holding.ran, empty: empty.ran }).toEqual({
        holding: ["mintKey"],
        empty: [],
      });
    });
  });
});
