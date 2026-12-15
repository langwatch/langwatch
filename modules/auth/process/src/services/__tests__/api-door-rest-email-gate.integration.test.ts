/**
 * @vitest-environment node
 * A REST route marked spends, sendsToUrl or mintsCredential asks auth's real door whether the
 * person behind the caller has confirmed their address, after the permit and the second-factor
 * step (ADR-220). @see packages/api/specs/email-confirmed-door.feature
 */
import type { RestCaller } from "@langwatch/api/hosting";
import type { Actor } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import {
  answerOf,
  type DoorCredential,
  gatedDoor,
  REFUSED,
} from "./api-door-rest-email-gate.fixture.ts";

const user = (id: string): Actor => ({ type: "user", id });

describe("given a person whose address is unconfirmed", () => {
  describe("when they call a route of each access kind that carries a gating mark", () => {
    /** @scenario "The door refuses an unconfirmed owner a gated route of every access kind on REST" */
    it("answers 403 email_confirmation_required for each before any handler runs", async () => {
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: false });
      const { post, ran } = door.mount({ actor: user(sam) });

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
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: false });
      const { post, ran } = door.mount({ actor: user(sam) });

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
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: false });
      const { post, ran } = door.mount({ actor: user(sam) });

      const answer = await answerOf(await post("/api/things/notifications"));

      expect(answer).toEqual(REFUSED);
      expect(ran).toEqual([]);
    });
  });

  describe("when they confirm their address and send the same request again", () => {
    /** @scenario "Confirming the address unlocks the same request at once" */
    it("is refused before and answered after, by the same running process", async () => {
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: false });
      const { post, ran } = door.mount({ actor: user(sam) });

      const before = await answerOf(await post("/api/things/project_1/run"));
      const confirmed = await door.confirm(sam);
      const after = await answerOf(await post("/api/things/project_1/run"));

      expect({ before, confirmed, after: after.status }).toEqual({
        before: REFUSED,
        confirmed: "confirmed",
        after: 200,
      });
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a person whose address is confirmed", () => {
  describe("when they and an unconfirmed colleague in the same organization call a route that spends", () => {
    /** @scenario "A confirmed owner passes the email check on a gated route" */
    it("answers the confirmed person 200 and still refuses the colleague", async () => {
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: true });
      const bo = await door.person({ name: "bo", confirmed: false });
      const confirmed = door.mount({ actor: user(sam) });
      const colleague = door.mount({ actor: user(bo) });

      const answers = {
        confirmed: (await answerOf(await confirmed.post("/api/things/project_1/run"))).status,
        colleague: await answerOf(await colleague.post("/api/things/project_1/run")),
      };

      expect(answers).toEqual({ confirmed: 200, colleague: REFUSED });
      expect({ confirmed: confirmed.ran, colleague: colleague.ran }).toEqual({
        confirmed: ["run"],
        colleague: [],
      });
    });
  });
});

describe("given a gated route whose project's organization holds nobody confirmed", () => {
  describe("when an unattended run's system caller, an internal caller and an unconfirmed person call it", () => {
    /** @scenario "System and internal callers pass a gated route with no person to check" */
    it("answers the system and internal callers 200 and refuses the person", async () => {
      const door = await gatedDoor();
      const sam = await door.person({ name: "sam", confirmed: false });
      const callers: Record<string, Actor> = {
        person: user(sam),
        system: { type: "system", name: "unattendedRun" },
        internal: { type: "internal", codePath: "auth/api-door-rest-email-gate.test" },
      };
      const answers: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
      for (const [name, actor] of Object.entries(callers)) {
        const { post } = door.mount({
          credential: "project",
          actor,
          scope: { tier: "project", id: "project_1" },
        });
        answers[name] = await answerOf(await post("/api/things/project_1/run"));
      }

      expect({
        person: answers.person,
        system: answers.system?.status,
        internal: answers.internal?.status,
      }).toEqual({ person: REFUSED, system: 200, internal: 200 });
    });
  });
});

describe("given keys whose owner's address is unconfirmed, in an organization holding a confirmed member", () => {
  const doors: readonly [DoorCredential, RestCaller["scope"]][] = [
    ["project", { tier: "project", id: "project_1" }],
    ["api_key", { tier: "organization", id: "org_acme" }],
    ["cli_token", { tier: "project", id: "project_1" }],
  ];
  const deliveries = async ({ ownerConfirmed }: { ownerConfirmed: boolean }) => {
    const door = await gatedDoor();
    await door.person({ name: "ada", confirmed: true });
    const owner = await door.person({ name: "key-owner", confirmed: false });
    if (ownerConfirmed) await door.confirm(owner);
    const answers: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
    for (const [credential, scope] of doors) {
      const { post } = door.mount({ credential, actor: user(owner), scope });
      answers[credential] = await answerOf(
        await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
      );
    }
    return answers;
  };

  describe("when a project key, an organization api key and a CLI token each send to a URL", () => {
    /** @scenario "An api key, a project key or a CLI token resolving to an unconfirmed owner is refused" */
    it("answers each 403 email_confirmation_required, judged by the owner and not the organization", async () => {
      await expect(deliveries({ ownerConfirmed: false })).resolves.toEqual({
        project: REFUSED,
        api_key: REFUSED,
        cli_token: REFUSED,
      });
    });

    /** @scenario "An api key, a project key or a CLI token resolving to an unconfirmed owner is refused" */
    it("answers each 200 once the owner confirms", async () => {
      const answers = await deliveries({ ownerConfirmed: true });

      expect(Object.values(answers).map(({ status }) => status)).toEqual([200, 200, 200]);
    });
  });
});
