/** @vitest-environment node */
/**
 * A REST route marked spends, sendsToUrl or mintsCredential asks whether the person behind the
 * caller has confirmed their address, after the permit and the second-factor step (ADR-220).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import type { Actor } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import type { RestCaller } from "../../hosting/api-door.ts";
import {
  answerOf,
  type DoorCredential,
  mounted,
  nobodyConfirmed,
  PERSON,
  REFUSED,
} from "./email-confirmed-gate.fixture.ts";

describe("given a person whose address is unconfirmed", () => {
  describe("when they call a route of each access kind that carries a gating mark", () => {
    /** @scenario "The door refuses an unconfirmed owner a gated route of every access kind on REST" */
    it("answers 403 email_confirmation_required for each before any handler runs", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const answers = {
        permission: await answerOf(await post("/api/things/project_1/run")),
        authenticated: await answerOf(await post("/api/things/keys")),
        deferred: await answerOf(
          await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
        ),
      };

      expect(answers).toEqual({ permission: REFUSED, authenticated: REFUSED, deferred: REFUSED });
      expect(ran).toEqual([]);
    });
  });

  describe("when a route sends to a URL only when the input names one", () => {
    /** @scenario "A route that sends to a URL only for some inputs gates only those inputs" */
    it("answers the call without a URL and refuses the call with one", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const withoutUrl = await answerOf(await post("/api/things/deliveries", {}));
      const withUrl = await answerOf(
        await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
      );

      expect({ withoutUrl: withoutUrl.status, withUrl }).toEqual({
        withoutUrl: 200,
        withUrl: REFUSED,
      });
      expect(ran).toEqual(["deliver"]);
    });
  });

  describe("when they call a route that sends to a URL and reads no input", () => {
    /** @scenario "A REST route that sends to a URL and reads no input is gated for every call" */
    it("answers 403 email_confirmation_required before the handler runs", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const answer = await answerOf(await post("/api/things/notifications"));

      expect(answer).toEqual(REFUSED);
      expect(ran).toEqual([]);
    });
  });

  describe("when they confirm their address and send the same request again", () => {
    /** @scenario "Confirming the address unlocks the same request at once" */
    it("is refused before and answered after, by the same running process", async () => {
      const confirmations = nobodyConfirmed();
      const { post, ran } = mounted({ actor: PERSON, confirmations });

      const before = await answerOf(await post("/api/things/project_1/run"));
      confirmations.people.add("sam");
      const after = await answerOf(await post("/api/things/project_1/run"));

      expect({ before, after: after.status }).toEqual({ before: REFUSED, after: 200 });
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a person whose address is confirmed", () => {
  describe("when they call a route that spends", () => {
    /** @scenario "A confirmed owner passes the email check on a gated route" */
    it("asks about that person once and answers 200", async () => {
      const confirmations = { ...nobodyConfirmed(), people: new Set(["sam"]) };
      const { post, ran, assertEmailConfirmed } = mounted({ actor: PERSON, confirmations });

      const answer = await answerOf(await post("/api/things/project_1/run"));

      expect(answer.status).toBe(200);
      expect(assertEmailConfirmed).toHaveBeenCalledOnce();
      expect(assertEmailConfirmed).toHaveBeenCalledWith(expect.objectContaining({ userId: "sam" }));
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a gated route that refuses an unconfirmed person", () => {
  describe("when an unattended run's system caller and an internal caller call it", () => {
    /** @scenario "System and internal callers pass a gated route with no person to check" */
    it("answers both 200 and asks about no person, while the person is refused", async () => {
      const callers: Record<string, Actor> = {
        person: PERSON,
        system: { type: "system", name: "unattendedRun" },
        internal: { type: "internal", codePath: "packages/api/email-confirmed-gate.test" },
      };
      const statuses: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
      const asked: unknown[] = [];
      for (const [name, actor] of Object.entries(callers)) {
        const { post, assertEmailConfirmed } = mounted({
          credential: "project",
          actor,
          scope: { tier: "project", id: "project_1" },
          confirmations: nobodyConfirmed(),
        });
        statuses[name] = await answerOf(await post("/api/things/project_1/run"));
        if (name !== "person") asked.push(...assertEmailConfirmed.mock.calls);
      }

      expect(statuses.person).toEqual(REFUSED);
      expect({ system: statuses.system?.status, internal: statuses.internal?.status }).toEqual({
        system: 200,
        internal: 200,
      });
      expect(asked).toEqual([]);
    });
  });
});

describe("given keys that resolve to a person whose address is unconfirmed", () => {
  describe("when a project key, an organization api key and a CLI token each send to a URL", () => {
    /** @scenario "An api key, a project key or a CLI token resolving to an unconfirmed owner is refused" */
    it("answers each 403 email_confirmation_required and asks about the owner each time", async () => {
      const answers: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
      const owners: unknown[] = [];
      const doors: readonly [DoorCredential, RestCaller["scope"]][] = [
        ["project", { tier: "project", id: "project_1" }],
        ["api_key", { tier: "organization", id: "org_acme" }],
        ["cli_token", { tier: "project", id: "project_1" }],
      ];
      for (const [credential, scope] of doors) {
        const { post, assertEmailConfirmed } = mounted({
          credential,
          actor: { type: "user", id: "key-owner" },
          scope,
          confirmations: nobodyConfirmed(),
        });
        answers[credential] = await answerOf(
          await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
        );
        owners.push(...assertEmailConfirmed.mock.calls.map(([asked]) => asked.userId));
      }

      expect(answers).toEqual({ project: REFUSED, api_key: REFUSED, cli_token: REFUSED });
      expect(owners).toEqual(["key-owner", "key-owner", "key-owner"]);
    });
  });
});
