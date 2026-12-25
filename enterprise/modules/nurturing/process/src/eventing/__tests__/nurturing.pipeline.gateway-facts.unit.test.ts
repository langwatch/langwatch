// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Gateway's key facts through nurturing's own lanes and copies, as the worker hands them over, to
 * the requests a recording Customer.io received.
 * @see enterprise/modules/nurturing/specs/gateway-facts.feature
 */
import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";
import {
  GATEWAY_BUDGET_CROSSING_EVENT_TYPE,
  GATEWAY_VK_LIFECYCLE_EVENT_TYPE,
  type RecordBudgetCrossingCommandData,
  type RecordVkLifecycleCommandData,
} from "@langwatch/gateway-contract";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryNurturingClaimRepository } from "../../repositories/memory/memory.nurturing.repositories.ts";
import type { NurturingClaimRepository } from "../../repositories/nurturing-claim.repository.ts";
import { UNCONFIRMED_WINDOW_SECONDS } from "../../rules/nurturing-delivered-window.rules.ts";
import {
  ADMIN_USER_ID,
  crossingFact,
  gatewayEvent,
  gatewayFactsOver,
  inviteAcceptedEvent,
  lifecycleFact,
  ORGANIZATION_ID,
  userErasedEvent,
} from "./nurturing-gateway-facts.test-helpers.ts";

const created = (overrides: Partial<RecordVkLifecycleCommandData> = {}) =>
  gatewayEvent({ type: GATEWAY_VK_LIFECYCLE_EVENT_TYPE, data: lifecycleFact(overrides) });

const crossed = (overrides: Partial<RecordBudgetCrossingCommandData> = {}) =>
  gatewayEvent({ type: GATEWAY_BUDGET_CROSSING_EVENT_TYPE, data: crossingFact(overrides) });

/** A later lifecycle action on vk_1, at `at`. */
const changed = (
  action: RecordVkLifecycleCommandData["action"],
  at: number,
  overrides: Partial<RecordVkLifecycleCommandData> = {},
) => created({ action, occurred_at: at, ...overrides });

/** Each call as its type, recipient and event, the shape every recipient assertion reads. */
const callsOf = (sent: readonly CioBatchCall[]) =>
  sent.map((call) => [call.type, call.userId, call.type === "track" ? call.event : null]);

/** The properties of every key_budget_threshold track, in the order sent. */
function thresholdProperties(sent: readonly CioBatchCall[]) {
  return sent.flatMap((call) =>
    call.type === "track" && call.event === "key_budget_threshold" ? [call.properties] : [],
  );
}

/** Everything Customer.io was told of a key: a call's traits or properties, no recipient or address. */
const attributesOf = (sent: readonly CioBatchCall[]) =>
  JSON.stringify(
    sent.map((call) => {
      if (call.type === "track") return call.properties;
      if (call.type === "group") return call.traits;
      const { email: _address, ...traits } = call.traits;
      return traits;
    }),
  );

/** A claim store whose `confirm` fails, while armed, for the keys `refuses` names. */
function claimsFailingToConfirm(refuses: (key: string) => boolean) {
  const claims = MemoryNurturingClaimRepository.create();
  const confirm = claims.confirm.bind(claims);
  const saving = { fails: false };
  vi.spyOn(claims, "confirm").mockImplementation((key, ttlSeconds) =>
    saving.fails && refuses(key)
      ? Promise.reject(new Error("claim store unavailable"))
      : confirm(key, ttlSeconds),
  );
  return { claims, saving };
}

/** The message id of every key_budget_threshold track, in the order sent. */
function thresholdMessageIds(sent: readonly CioBatchCall[]) {
  return sent.flatMap((call) =>
    call.type === "track" && call.event === "key_budget_threshold" ? [call.messageId] : [],
  );
}

const KEY_PROPERTIES = {
  key_name: "Jane's key",
  virtual_key_id: "vk_1",
  organization_id: ORGANIZATION_ID,
};

describe("gateway's key facts in nurturing", () => {
  describe("when gateway records a USER key created for a current member", () => {
    /** @scenario "A created person's key sets has_virtual_key and sends virtual_key_created" */
    it("identifies the holder with has_virtual_key and tracks virtual_key_created to them", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");

      await facts.deliverFact(created());

      expect(facts.sent).toEqual([
        {
          type: "identify",
          userId: "user-holder",
          traits: { has_virtual_key: true, email: "user-holder@example.com" },
        },
        {
          type: "track",
          userId: "user-holder",
          event: "virtual_key_created",
          properties: KEY_PROPERTIES,
        },
      ]);
    });
  });

  describe("when the key is then revoked, the person's last", () => {
    /** @scenario "has_virtual_key stays true after the person's last key is revoked" */
    it("sends nothing, so has_virtual_key is never set false", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      await facts.deliverFact(changed("revoked", 2_000));

      expect(callsOf(facts.sent)).toEqual([
        ["identify", "user-holder", null],
        ["track", "user-holder", "virtual_key_created"],
      ]);
      expect(attributesOf(facts.sent)).not.toContain('"has_virtual_key":false');
    });
  });

  describe("when the key is rotated under a new name, disabled, enabled and revoked", () => {
    /** @scenario "Rotating, disabling, enabling or revoking a key sends nothing and updates the key copy" */
    it("sends nothing and folds each into the key copy, its creator unchanged", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const afterCreated = facts.sent.length;

      const renamed = { name: "Renamed", actor_user_id: "user-other" };
      await facts.deliverFact(changed("rotated", 2_000, renamed));
      await facts.deliverFact(changed("disabled", 3_000, { ...renamed, reason: "billing hold" }));
      await facts.deliverFact(changed("enabled", 4_000, renamed));
      await facts.deliverFact(changed("revoked", 5_000, renamed));

      expect(facts.sent).toHaveLength(afterCreated);
      await expect(
        facts.virtualKeys.findKey({ organizationId: ORGANIZATION_ID, virtualKeyId: "vk_1" }),
      ).resolves.toMatchObject([
        {
          name: "Renamed",
          creatorUserId: "user-creator",
          principalUserId: "user-holder",
          disabledAt: 3_000,
          enabledAt: 4_000,
          revokedAt: 5_000,
        },
      ]);
    });
  });

  describe("when a copied key's budget crosses its warn line, then breaches", () => {
    /** @scenario "A threshold crossing sends key_budget_threshold with every attribute" */
    it("tracks key_budget_threshold to the holder with every attribute, reached only on the breach", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      await facts.deliverFact(crossed());
      await facts.deliverFact(crossed({ kind: "breached", spent_usd: "120.000000" }));

      expect(thresholdProperties(facts.sent)).toEqual([
        {
          ...KEY_PROPERTIES,
          key_budget: 100,
          key_spend: 84.5,
          budget_reached: false,
          on_breach: "warn",
          window: "month",
          scope_type: "virtual_key",
          budget_period_end: "1970-01-01T00:33:20.000Z",
        },
        expect.objectContaining({ key_spend: 120, budget_reached: true }),
      ]);
      expect(callsOf(facts.sent).slice(-2)).toEqual([
        ["track", "user-holder", "key_budget_threshold"],
        ["track", "user-holder", "key_budget_threshold"],
      ]);
    });
  });

  describe("when a copied key's budget crosses, 62% of its spend on gpt-5-mini, then breaches", () => {
    let facts: Awaited<ReturnType<typeof gatewayFactsOver>>;

    beforeEach(async () => {
      facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
    });

    /** @scenario "A threshold crossing names the model the key spent most on" */
    it("tracks key_top_model and key_top_model_share with every attribute sent today, on both", async () => {
      const topModel = { top_model: "gpt-5-mini", top_model_spend_share: 0.62 };

      await facts.deliverFact(crossed(topModel));
      await facts.deliverFact(crossed({ ...topModel, kind: "breached", spent_usd: "120.000000" }));

      expect(thresholdProperties(facts.sent)).toEqual([
        {
          ...KEY_PROPERTIES,
          key_budget: 100,
          key_spend: 84.5,
          budget_reached: false,
          on_breach: "warn",
          window: "month",
          scope_type: "virtual_key",
          budget_period_end: "1970-01-01T00:33:20.000Z",
          key_top_model: "gpt-5-mini",
          key_top_model_share: 62,
        },
        expect.objectContaining({
          budget_reached: true,
          key_top_model: "gpt-5-mini",
          key_top_model_share: 62,
        }),
      ]);
      expect(callsOf(facts.sent).slice(-2)).toEqual([
        ["track", "user-holder", "key_budget_threshold"],
        ["track", "user-holder", "key_budget_threshold"],
      ]);
    });

    /** @scenario "A threshold crossing names the model the key spent most on" */
    it("tracks the crossing once when the same fact is delivered twice", async () => {
      const named = crossed({ top_model: "gpt-5-mini", top_model_spend_share: 0.62 });

      for (let delivery = 0; delivery < 2; delivery++) await facts.deliverFact(named);

      expect(thresholdProperties(facts.sent)).toEqual([
        expect.objectContaining({ key_top_model: "gpt-5-mini", key_top_model_share: 62 }),
      ]);
    });

    /** @scenario "A threshold crossing names the model the key spent most on" */
    it("sends gateway's model at 50 when the spend was split evenly", async () => {
      await facts.deliverFact(crossed({ top_model: "claude-sonnet", top_model_spend_share: 0.5 }));

      expect(thresholdProperties(facts.sent)).toEqual([
        expect.objectContaining({ key_top_model: "claude-sonnet", key_top_model_share: 50 }),
      ]);
    });
  });

  describe("when a crossing names no top model, its read having failed or the fact predating it", () => {
    /** @scenario "A crossing that names no top model sends no top-model properties" */
    it("tracks every property sent today and neither top-model property, never null", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      await facts.deliverFact(crossed());
      await facts.deliverFact(
        crossed({ kind: "breached", top_model: null, top_model_spend_share: null }),
      );

      const sent = thresholdProperties(facts.sent);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toEqual({
        ...KEY_PROPERTIES,
        key_budget: 100,
        key_spend: 84.5,
        budget_reached: false,
        on_breach: "warn",
        window: "month",
        scope_type: "virtual_key",
        budget_period_end: "1970-01-01T00:33:20.000Z",
      });
      for (const properties of sent) {
        expect(properties).not.toHaveProperty("key_top_model");
        expect(properties).not.toHaveProperty("key_top_model_share");
      }
    });
  });

  describe("when a budget anchored on the 31st crosses in the period from 28 February", () => {
    /** @scenario "A monthly budget anchored on the 31st sends gateway's period end" */
    it("sends gateway's 31 March end as ISO-8601 UTC, and null for a TOTAL budget", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      await facts.deliverFact(
        crossed({
          period_started_at_ms: Temporal.Instant.from("2027-02-28T00:00:00Z").epochMilliseconds,
          period_ends_at_ms: Temporal.Instant.from("2027-03-31T00:00:00Z").epochMilliseconds,
        }),
      );
      await facts.deliverFact(
        crossed({ budget_id: "budget-hidden-2", window: "TOTAL", period_ends_at_ms: null }),
      );

      const ends = thresholdProperties(facts.sent).map((sent) => sent?.budget_period_end);
      expect(ends).toEqual(["2027-03-31T00:00:00.000Z", null]);
    });
  });

  describe("when a rolling budget's crossing was stored before gateway recorded its end", () => {
    it("leaves budget_period_end out rather than sending null, and warns", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const stored: Partial<RecordBudgetCrossingCommandData> = { period_ends_at_ms: undefined };

      await facts.deliverFact(crossed(stored));

      const sent = thresholdProperties(facts.sent);
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty("budget_period_end");
      expect(facts.logLines.findLine("warn", "names no period end")).toBeDefined();
    });
  });

  describe("when the budget of a held holder's key crosses", () => {
    /** @scenario "A held owner's budget warning is not sent and its claim is left to lapse" */
    it("tracks nothing and leaves the delivered claim unconfirmed", async () => {
      const claims = MemoryNurturingClaimRepository.create();
      const claim = vi.spyOn(claims, "claim");
      const confirm = vi.spyOn(claims, "confirm");
      const facts = await gatewayFactsOver({
        claims,
        holds: { findHeldSignUps: async () => ["user-holder"] },
      });
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      await facts.deliverFact(crossed());

      expect(facts.requests.join()).not.toContain("key_budget_threshold");
      expect(claim).toHaveBeenCalledWith(
        expect.stringMatching(/^nurturing:key_budget_threshold:[^:]/),
        UNCONFIRMED_WINDOW_SECONDS,
      );
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  describe("when the hold cannot be read as a budget crosses", () => {
    /** @scenario "A budget warning is dropped, not retried, when the hold cannot be read" */
    it("resolves with its claim given back, so only a later debit's figures are sent", async () => {
      const claims = MemoryNurturingClaimRepository.create();
      const release = vi.spyOn(claims, "release");
      let unreadable = false;
      const facts = await gatewayFactsOver({
        claims,
        holds: {
          findHeldSignUps: async () => {
            if (unreadable) throw new Error("database unavailable");
            return [];
          },
        },
      });
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      unreadable = true;
      await expect(facts.deliverFact(crossed())).resolves.toBeUndefined();
      unreadable = false;

      expect(thresholdProperties(facts.sent)).toEqual([]);
      expect(release).toHaveBeenCalledWith(
        expect.stringMatching(/^nurturing:key_budget_threshold:/),
      );

      await facts.deliverFact(crossed({ spent_usd: "90.000000", occurred_at: 6_000 }));

      expect(thresholdProperties(facts.sent)).toEqual([expect.objectContaining({ key_spend: 90 })]);
    });
  });

  describe("when a copied key is revoked, or disabled and not enabled again", () => {
    /** @scenario "A crossing for a revoked or disabled key sends nothing" */
    it("sends no crossing for either", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      await facts.deliverFact(created({ virtual_key_id: "vk_2", occurred_at: 1_100 }));
      await facts.deliverFact(changed("revoked", 2_000));
      await facts.deliverFact(changed("disabled", 2_000, { virtual_key_id: "vk_2" }));
      const beforeCrossings = facts.sent.length;

      await facts.deliverFact(crossed());
      await facts.deliverFact(crossed({ budget_id: "budget-2", virtual_key_id: "vk_2" }));

      expect(facts.sent).toHaveLength(beforeCrossings);
    });
  });

  describe("when a key stays over its budget's line and keeps spending", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const START = Temporal.Instant.from("2027-03-01T00:00:00Z").epochMilliseconds;
    const END = Temporal.Instant.from("2027-04-01T00:00:00Z").epochMilliseconds;
    const monthly = { period_started_at_ms: START, period_ends_at_ms: END };
    let facts: Awaited<ReturnType<typeof gatewayFactsOver>>;

    /** The same crossing as a later debit records it, `days` into March. */
    const crossedOnDay = async (
      days: number,
      overrides: Partial<RecordBudgetCrossingCommandData> = {},
    ) => {
      vi.setSystemTime(START + days * DAY_MS);
      await facts.deliverFact(
        crossed({ ...monthly, occurred_at: START + days * DAY_MS, ...overrides }),
      );
    };

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(START);
      facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A key over its budget's line is told once for the whole period" */
    it("sends nothing more 8 days later in the same period", async () => {
      await crossedOnDay(1);
      await crossedOnDay(9);

      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "A new budget period sends the crossing again" */
    it("sends one more once the period has ended and the next one crosses", async () => {
      await crossedOnDay(1);
      await crossedOnDay(33, {
        period_started_at_ms: END,
        period_ends_at_ms: Temporal.Instant.from("2027-05-01T00:00:00Z").epochMilliseconds,
      });

      expect(thresholdProperties(facts.sent)).toHaveLength(2);
    });

    /** @scenario "A raised limit that is crossed again sends the warning again" */
    it("sends one more once the limit is raised and crossed again", async () => {
      await crossedOnDay(1);
      await crossedOnDay(2, { limit_usd: "200.000000", spent_usd: "170.000000" });

      expect(thresholdProperties(facts.sent)).toHaveLength(2);
    });

    /** @scenario "A budget reset by hand that is crossed again sends the warning again" */
    it("sends one more once a reset by hand starts a new period and it is crossed again", async () => {
      const total = { window: "TOTAL", period_ends_at_ms: null };

      await crossedOnDay(1, { ...total, period_started_at_ms: 0 });
      await crossedOnDay(3, { ...total, period_started_at_ms: START + 2 * DAY_MS });

      expect(thresholdProperties(facts.sent)).toHaveLength(2);
    });

    /** @scenario "A warning claimed but never sent is sent by a debit an hour later" */
    it("sends the warning an hour after a process died between claiming and sending it", async () => {
      const claims = MemoryNurturingClaimRepository.create();
      // A dead process gives nothing back: its claims stay as it took them.
      vi.spyOn(claims, "release").mockResolvedValue(undefined);
      facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };
      facts.refusing.add("track");
      await expect(crossedOnDay(1, total)).rejects.toThrow("HTTP 500");
      facts.refusing.clear();
      const diedAt = START + DAY_MS;

      vi.setSystemTime(diedAt + 59 * 60 * 1000);
      await facts.deliverFact(crossed(total));
      expect(thresholdProperties(facts.sent)).toHaveLength(0);

      vi.setSystemTime(diedAt + 61 * 60 * 1000);
      await facts.deliverFact(crossed(total));
      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "A warning whose send an earlier attempt still held is sent an hour later" */
    it("sends a TOTAL budget's warning an hour after an attempt found its send still held", async () => {
      const claims = MemoryNurturingClaimRepository.create();
      const claim = claims.claim.bind(claims);
      let crashedAttemptHolds = false;
      // A crashed attempt's claim on the track itself, outliving the crossing's own claim.
      vi.spyOn(claims, "claim").mockImplementation((key, ttlSeconds) =>
        crashedAttemptHolds && key.includes(":track:")
          ? Promise.resolve(false)
          : claim(key, ttlSeconds),
      );
      facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };
      crashedAttemptHolds = true;
      await crossedOnDay(1, total);
      crashedAttemptHolds = false;
      expect(thresholdProperties(facts.sent)).toHaveLength(0);

      vi.setSystemTime(START + DAY_MS + 61 * 60 * 1000);
      await facts.deliverFact(crossed(total));

      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "A sent warning whose crossing claim alone was not saved is not sent again a week later" */
    it("sends a TOTAL budget's warning once when saving its claim failed after the send", async () => {
      // The send went; saving the crossing's own claim then failed, so it lapses in an hour.
      const { claims, saving } = claimsFailingToConfirm((key) => !key.includes(":track:"));
      facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };
      saving.fails = true;
      await expect(crossedOnDay(1, total)).rejects.toThrow("claim store unavailable");
      saving.fails = false;

      await crossedOnDay(9, total);

      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "A warning whose send claim was not saved is sent again with the same message id" */
    it("resends with the same messageId when saving the sent call's claim failed", async () => {
      // Accepted at-least-once case: Customer.io took the track, its claim lapses unsaved.
      const { claims, saving } = claimsFailingToConfirm((key) => key.includes(":track:"));
      facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };
      saving.fails = true;
      await expect(crossedOnDay(1, total)).rejects.toThrow("claim store unavailable");
      saving.fails = false;

      vi.setSystemTime(START + DAY_MS + 61 * 60 * 1000);
      await facts.deliverFact(crossed(total));

      const messageIds = thresholdMessageIds(facts.sent);
      expect(messageIds).toHaveLength(2);
      expect(messageIds[0]).toEqual(expect.any(String));
      expect(messageIds[1]).toBe(messageIds[0]);
    });

    /** @scenario "A warning not sent for want of Customer.io is not held for good" */
    it("holds no crossing for good on a deploy with PostHog and no Customer.io", async () => {
      const claims = MemoryNurturingClaimRepository.create();
      facts = await gatewayFactsOver({ claims, postHogOnly: true });
      await facts.joined("user-holder");
      await facts.deliverFact(created());

      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };
      await crossedOnDay(1, total);

      // The same claim store, now behind a deploy that has Customer.io.
      vi.setSystemTime(START + DAY_MS + 61 * 60 * 1000);
      facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      await facts.deliverFact(crossed(total));

      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "A budget whose window never rolls sends each crossing once" */
    it("sends nothing more for a TOTAL budget 30 days later", async () => {
      const total = { window: "TOTAL", period_started_at_ms: 0, period_ends_at_ms: null };

      await crossedOnDay(1, total);
      await crossedOnDay(31, total);

      expect(thresholdProperties(facts.sent)).toHaveLength(1);
    });

    /** @scenario "The warn line and the limit are each told in one period" */
    it("sends the breach after the warn line in the same period", async () => {
      await crossedOnDay(1);
      await crossedOnDay(2, { kind: "breached", spent_usd: "120.000000" });

      expect(thresholdProperties(facts.sent)).toHaveLength(2);
    });

    describe("when the previous release claimed a warning under its key without the limit", () => {
      let claims: MemoryNurturingClaimRepository;

      /** The claim v3.37.0 took for vk_1's warn line in a period, held its 7 days from now. */
      const warnedBeforeRelease = (periodStartedAtMs: number) =>
        claims.claim(
          `nurturing:key_budget_threshold:budget-hidden-1:threshold_crossed:${periodStartedAtMs}:vk_1`,
          (7 * DAY_MS) / 1000,
        );

      beforeEach(async () => {
        claims = MemoryNurturingClaimRepository.create();
        facts = await gatewayFactsOver({ claims });
        await facts.joined("user-holder");
        await facts.deliverFact(created());
      });

      /** @scenario "A key warned under the previous release's claim is not warned again while it holds" */
      it("sends nothing on the next debit, and one once that claim has lapsed", async () => {
        await warnedBeforeRelease(START);

        await crossedOnDay(1);
        expect(thresholdProperties(facts.sent)).toHaveLength(0);

        await crossedOnDay(8);
        expect(thresholdProperties(facts.sent)).toHaveLength(1);
      });

      /** @scenario "A key the previous release never warned is warned once" */
      it("sends one warning for the period", async () => {
        await crossedOnDay(1);
        await crossedOnDay(2);

        expect(thresholdProperties(facts.sent)).toHaveLength(1);
      });

      /** @scenario "A previous release's warning for an earlier period does not hold back the new one" */
      it("sends the new period's warning while the earlier period's claim still holds", async () => {
        await warnedBeforeRelease(Temporal.Instant.from("2027-02-01T00:00:00Z").epochMilliseconds);

        await crossedOnDay(1);

        expect(thresholdProperties(facts.sent)).toHaveLength(1);
      });

      /** @scenario "A raised limit crossed while the previous release's warning holds is warned once it lapses" */
      it("sends nothing for the raised limit until that claim lapses, then one", async () => {
        const raised = { limit_usd: "200.000000", spent_usd: "170.000000" };
        await warnedBeforeRelease(START);

        await crossedOnDay(2, raised);
        expect(thresholdProperties(facts.sent)).toHaveLength(0);

        await crossedOnDay(8, raised);
        await crossedOnDay(9, raised);
        expect(thresholdProperties(facts.sent)).toHaveLength(1);
      });
    });
  });

  describe("when an organization, project or team budget crosses", () => {
    /** @scenario "A crossing of an organization, project or team budget sends nothing" */
    it("sends nothing, the crossing naming no key", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const beforeCrossings = facts.sent.length;

      for (const scope of ["organization", "project", "team"]) {
        await facts.deliverFact(
          crossed({ budget_id: `budget-${scope}`, scope_type: scope, virtual_key_id: null }),
        );
      }

      expect(facts.sent).toHaveLength(beforeCrossings);
    });
  });

  describe("when one end user's bucket of a budget attributed to the key crosses", () => {
    /** @scenario "A crossing of a budget attributed per end user sends nothing" */
    it("sends nothing, the spend being one end user's and not the key's", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      const beforeCrossings = facts.sent.length;

      for (const endUser of ["end-user-1", "end-user-2"]) {
        await facts.deliverFact(
          crossed({
            budget_id: "budget-attributed",
            scope_type: "attributed_user",
            bucket_scope_id: `vk_1:${endUser}`,
            end_user_id: endUser,
          }),
        );
      }

      expect(facts.sent).toHaveLength(beforeCrossings);
    });
  });

  describe("when a crossing names a key nurturing holds no copy of", () => {
    /** @scenario "A crossing for a key nurturing never copied sends nothing and warns" */
    it("sends nothing and logs a warning", async () => {
      const facts = await gatewayFactsOver();

      await facts.deliverFact(crossed({ virtual_key_id: "vk_uncopied" }));

      expect(facts.sent).toEqual([]);
      expect(facts.logLines.findLine("warn", "holds no copy of")).toBeDefined();
    });
  });

  describe("when the key's holder is a disabled member and its creator a current one", () => {
    /** @scenario "The key's holder hears it first, then its creator, then the organization's admin" */
    it("sends the creation and the crossing to the creator", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.disabled("user-holder");
      await facts.joined("user-creator");

      await facts.deliverFact(created());
      await facts.deliverFact(crossed());

      expect(new Set(facts.sent.map(({ userId }) => userId))).toEqual(new Set(["user-creator"]));
      expect(facts.sent).toHaveLength(3);
    });
  });

  describe("when neither the key's holder nor its creator is a member", () => {
    /** @scenario "The key's holder hears it first, then its creator, then the organization's admin" */
    it("sends the creation and the crossing to the organization's copied admin", async () => {
      const facts = await gatewayFactsOver();

      await facts.deliverFact(created());
      await facts.deliverFact(crossed());

      expect(callsOf(facts.sent)).toEqual([
        ["track", ADMIN_USER_ID, "virtual_key_created"],
        ["track", ADMIN_USER_ID, "key_budget_threshold"],
      ]);
    });
  });

  describe("when the key's holder has no row in nurturing's member copy", () => {
    it("falls back to the admin and warns with the organization and key, never a person's id", async () => {
      const facts = await gatewayFactsOver();

      await facts.deliverFact(created());

      expect(callsOf(facts.sent)).toEqual([["track", ADMIN_USER_ID, "virtual_key_created"]]);
      const line = facts.logLines.findLine("warn", "no row in nurturing's member copy");
      expect(line).toMatchObject({ organizationId: ORGANIZATION_ID, virtualKeyId: "vk_1" });
      expect(JSON.stringify(line)).not.toMatch(/user-/);
    });
  });

  describe("when the key's holder is chosen and its creator has no row in the member copy", () => {
    it("tells the holder and warns of no one passed over", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");

      await facts.deliverFact(created());

      expect(callsOf(facts.sent)).toContainEqual(["track", "user-holder", "virtual_key_created"]);
      expect(facts.logLines.findLine("warn", "no row in nurturing's member copy")).toBeUndefined();
    });
  });

  describe("when no one matches and the organization has no copied admin", () => {
    /** @scenario "The key's holder hears it first, then its creator, then the organization's admin" */
    it("sends nothing and logs the dropped fact at debug level", async () => {
      const facts = await gatewayFactsOver();

      await facts.deliverFact(created({ organization_id: "org-without-admin" }));

      expect(facts.sent).toEqual([]);
      expect(facts.logLines.findLine("debug", "no current member to tell")).toBeDefined();
    });
  });

  describe("when no one matches and the copied admin is no current member", () => {
    /** @scenario "The key's holder hears it first, then its creator, then the organization's admin" */
    it("sends nothing to the admin either, and logs the dropped fact at debug level", async () => {
      const facts = await gatewayFactsOver();
      await facts.disabled(ADMIN_USER_ID);

      await facts.deliverFact(created());

      expect(facts.sent).toEqual([]);
      expect(facts.logLines.findLine("debug", "no current member to tell")).toBeDefined();
    });
  });

  describe("when gateway creates a Connect licence's key or Langy's", () => {
    /** @scenario "CONNECT and LANGY keys send nothing" */
    it("sends nothing for either key's creation or its budget's crossing", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-creator");

      await facts.deliverFact(
        created({ purpose: "CONNECT", actor_user_id: null, principal_user_id: null }),
      );
      await facts.deliverFact(created({ virtual_key_id: "vk_langy", purpose: "LANGY" }));
      await facts.deliverFact(crossed());
      await facts.deliverFact(crossed({ budget_id: "budget-langy", virtual_key_id: "vk_langy" }));

      expect(facts.sent).toEqual([]);
    });
  });

  describe("when a fact stored before gateway recorded the purpose names a key", () => {
    it("treats the key as a USER key", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");

      await facts.deliverFact(created({ purpose: undefined }));

      expect(callsOf(facts.sent)).toContainEqual(["track", "user-holder", "virtual_key_created"]);
    });
  });

  describe("when Customer.io takes the identify and refuses the track", () => {
    /** @scenario "A refused Customer.io call is retried without repeating the call that went" */
    it("fails the delivery, and its retry sends the track and no second identify", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      facts.refusing.add("track");

      await expect(facts.deliverFact(created())).rejects.toThrow(
        "Customer.io /batch failed: HTTP 500",
      );
      facts.refusing.clear();
      await facts.deliverFact(created());

      expect(callsOf(facts.sent)).toEqual([
        ["identify", "user-holder", null],
        ["track", "user-holder", "virtual_key_created"],
      ]);
    });
  });

  describe("when the holder's identify went and the track was refused, and the retry finds the holder disabled", () => {
    /** @scenario "A retry that picks another recipient identifies them too" */
    it("identifies and tracks the creator on the retry, the holder's identify not standing in", async () => {
      const memory = MemoryNurturingClaimRepository.create();
      const claimed: string[] = [];
      const claims: NurturingClaimRepository = {
        claim: (key, ttlSeconds) => {
          claimed.push(key);
          return memory.claim(key, ttlSeconds);
        },
        exists: (key) => memory.exists(key),
        confirm: (key, ttlSeconds) => memory.confirm(key, ttlSeconds),
        release: (key) => memory.release(key),
      };
      const facts = await gatewayFactsOver({ claims });
      await facts.joined("user-holder");
      await facts.joined("user-creator");
      facts.refusing.add("track");

      await expect(facts.deliverFact(created())).rejects.toThrow(
        "Customer.io /batch failed: HTTP 500",
      );
      await facts.disabled("user-holder");
      facts.refusing.clear();
      await facts.deliverFact(created());

      expect(callsOf(facts.sent)).toEqual([
        ["identify", "user-holder", null],
        ["identify", "user-creator", null],
        ["track", "user-creator", "virtual_key_created"],
      ]);
      const callClaims = claimed.filter((key) => /:(identify|track):/.test(key));
      expect(new Set(callClaims.filter((key) => key.includes(":identify:"))).size).toBe(2);
      expect(callClaims.join("\n")).not.toMatch(/user-/);
    });
  });

  describe("when the same creation and the same crossing are each delivered twice", () => {
    /** @scenario "The same fact delivered twice sends each call once" */
    it("sends one identify and one track for the creation, and one track for the crossing", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");

      for (let delivery = 0; delivery < 2; delivery++) await facts.deliverFact(created());
      for (let delivery = 0; delivery < 2; delivery++) await facts.deliverFact(crossed());

      expect(callsOf(facts.sent)).toEqual([
        ["identify", "user-holder", null],
        ["track", "user-holder", "virtual_key_created"],
        ["track", "user-holder", "key_budget_threshold"],
      ]);
    });
  });

  describe("when the key's holder and creator is erased, then its budget crosses", () => {
    /** @scenario "An erased person's key falls to the organization's admin" */
    it("clears them from the key copy and sends the crossing to the organization's admin", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-jane");
      await facts.deliverFact(
        created({ actor_user_id: "user-jane", principal_user_id: "user-jane" }),
      );

      await facts.deliverFact(userErasedEvent("user-jane"));
      await facts.deliverFact(crossed());

      await expect(
        facts.virtualKeys.findKey({ organizationId: ORGANIZATION_ID, virtualKeyId: "vk_1" }),
      ).resolves.toMatchObject([{ creatorUserId: null, principalUserId: null }]);
      expect(callsOf(facts.sent).at(-1)).toEqual(["track", ADMIN_USER_ID, "key_budget_threshold"]);
    });
  });

  describe("when a person is erased, their late invite acceptance lands, then a key's created fact names them", () => {
    /** @scenario "A key fact naming an erased person sends nothing to them" */
    it("keeps them out of the member copy, tells them nothing and sends the creation to the admin", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-jane");
      await facts.deliverFact(userErasedEvent("user-jane"));
      await facts.deliverFact(inviteAcceptedEvent("user-jane", 3));

      await facts.deliverFact(
        created({ actor_user_id: "user-jane", principal_user_id: "user-jane" }),
      );
      // The join's identify and track are sent fire-and-forget: let any of them land first.
      for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));

      await expect(
        facts.members.findMembershipsOfUsers({ userIds: ["user-jane"] }),
      ).resolves.toEqual([]);
      // Every request, single calls included (joined_organization, the join's identify and track).
      expect(facts.requests.filter((body) => body.includes("user-jane"))).toEqual([]);
      expect(callsOf(facts.sent)).toEqual([["track", ADMIN_USER_ID, "virtual_key_created"]]);
      expect(facts.logLines.findLine("warn", "no row in nurturing's member copy")).toBeUndefined();
    });
  });

  describe("when a key's created fact names an erased person, whose member row is gone", () => {
    /** @scenario "A key fact naming an erased person sends nothing to them" */
    it("sends the creation to the organization's admin and warns of no one passed over", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-jane");
      await facts.deliverFact(userErasedEvent("user-jane"));

      await facts.deliverFact(
        created({ actor_user_id: "user-jane", principal_user_id: "user-jane" }),
      );

      expect(callsOf(facts.sent)).toEqual([["track", ADMIN_USER_ID, "virtual_key_created"]]);
      expect(facts.logLines.findLine("warn", "no row in nurturing's member copy")).toBeUndefined();
    });
  });

  describe("when a key's holder is marked erased but their member row survived", () => {
    /** @scenario "A key fact naming a marked holder whose member row survived goes to the admin" */
    it("sends the creation to the organization's admin and nothing to the holder", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-jane");
      // Marked with no DELETE, as a join whose worker stopped before its re-check leaves it.
      await facts.erasedUsers.markErased({ userId: "user-jane" });

      await facts.deliverFact(
        created({ actor_user_id: "user-jane", principal_user_id: "user-jane" }),
      );

      await expect(
        facts.members.findMembershipsOfUsers({ userIds: ["user-jane"] }),
      ).resolves.toHaveLength(1);
      expect(facts.requests.filter((body) => body.includes("user-jane"))).toEqual([]);
      expect(callsOf(facts.sent)).toEqual([["track", ADMIN_USER_ID, "virtual_key_created"]]);
    });
  });

  describe("when every fact above has been delivered", () => {
    it("never sends the secret, prefix, reason, end user, bucket, budget, project or a person's id", async () => {
      const facts = await gatewayFactsOver();
      await facts.joined("user-holder");
      await facts.deliverFact(created());
      await facts.deliverFact(changed("disabled", 2_000, { reason: "billing hold" }));
      await facts.deliverFact(changed("enabled", 3_000));
      const hidden = {
        bucket_scope_id: "bucket-hidden-9",
        end_user_id: "end-user-9",
        anchor_project_id: "project-anchor-9",
      };
      await facts.deliverFact(crossed(hidden));
      await facts.deliverFact(crossed({ ...hidden, kind: "breached", spent_usd: "120.000000" }));

      const requests = facts.requests.join("\n");
      expect(facts.requests.length).toBeGreaterThan(0);
      for (const forbidden of [
        "vk-lw-",
        "display_prefix",
        "reason",
        "billing hold",
        "end_user_id",
        "end-user-9",
        "bucket_scope_id",
        "bucket-hidden-9",
        "budget_id",
        "budget-hidden-1",
        "anchor_project_id",
        "project-anchor-9",
        "user-creator",
      ]) {
        expect(requests, forbidden).not.toContain(forbidden);
      }
      expect(attributesOf(facts.sent)).not.toContain("user-holder");
    });
  });
});
