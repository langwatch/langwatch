// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { createHash } from "node:crypto";

import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { HttpCustomerIoChannel } from "../../channels/http/http.customer-io.channel.ts";
import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { MemoryNurturingErasedUserRepository } from "../../repositories/memory/memory.nurturing-erased-user.repository.ts";
import { MemoryNurturingMilestonesRepository } from "../../repositories/memory/memory.nurturing-milestones.repository.ts";
import { MemoryNurturingOrganizationMemberRepository } from "../../repositories/memory/memory.nurturing-organization-member.repository.ts";
import { MemoryNurturingProjectDirectoryRepository } from "../../repositories/memory/memory.nurturing-project-directory.repository.ts";
import type { NurturingClaimRepository } from "../../repositories/nurturing-claim.repository.ts";
import { NurturingDeliveryService } from "../nurturing-delivery.service.ts";
import { NurturingMemberFactsService } from "../nurturing-member-facts.service.ts";
import { NurturingService } from "../nurturing.service.ts";
import { unplacedMemberFacts } from "./nurturing-member-facts.test-helpers.ts";
import { peopleWithEmails } from "./nurturing-person-email.test-helpers.ts";

// Before 6 Nov 2026, so a join sends no joined_organization beside the track under test.
const T0 = Date.UTC(2026, 9, 20, 12);
const HOUR_MS = 60 * 60 * 1000;

type Mode =
  | { kind: "up" }
  | { kind: "down"; status: number }
  | { kind: "replyLost" }
  | { kind: "hung" };

/** Customer.io over a recording fetch: each batch's tracks are kept, as Customer.io took them. */
function customerIo() {
  const tracks: { event: string; messageId?: string }[] = [];
  const identifies: { userId: string; traits: Record<string, unknown> }[] = [];
  let mode: Mode = { kind: "up" };
  const service = NurturingService.create({
    users: peopleWithEmails(),
    holds: { findHeldSignUps: async () => [] },
    channel: HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "key", customerIoRegion: "us" },
      fetchFn: async (url: string | URL | Request, init?: RequestInit) => {
        if (mode.kind === "hung") return new Promise<Response>(() => {});
        if (mode.kind === "down") return new Response(null, { status: mode.status });
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        const path = new URL(url instanceof Request ? url.url : url).pathname;
        const items: { type?: string; event: string }[] = body.batch ?? [
          { ...body, type: path.slice(4) },
        ];
        identifies.push(...(items.filter((item) => item.type === "identify") as never[]));
        const taken = items.filter((item) => item.type === "track");
        tracks.push(...taken);
        if (mode.kind === "replyLost" && taken.length > 0)
          throw new DOMException("timed out", "AbortError");
        return new Response(null, { status: 200 });
      },
    }),
  });
  return {
    service,
    setMode: (next: Mode) => {
      mode = next;
    },
    tracksOf: (event: string) => tracks.filter((track) => track.event === event),
    identifiedWith: (trait: string) =>
      identifies.filter((call) => trait in call.traits).map((call) => call.userId),
  };
}

/** A claim repository whose clock the test moves, with the real window semantics. */
class ClockedClaims implements NurturingClaimRepository {
  now = T0;
  readonly #until = new Map<string, number>();
  async claim(key: string, ttlSeconds: number | null): Promise<boolean> {
    const until = this.#until.get(key);
    if (until !== undefined && until > this.now) return false;
    this.#until.set(key, ttlSeconds === null ? Infinity : this.now + ttlSeconds * 1000);
    return true;
  }
  async exists(key: string): Promise<boolean> {
    return (this.#until.get(key) ?? 0) > this.now;
  }
  async confirm(key: string, ttlSeconds: number | null): Promise<void> {
    if (!(await this.exists(key))) return;
    this.#until.set(key, ttlSeconds === null ? Infinity : this.now + ttlSeconds * 1000);
  }
  async release(key: string): Promise<void> {
    this.#until.delete(key);
  }
}

function deliveryOver(claims: NurturingClaimRepository, memberFacts = unplacedMemberFacts()) {
  const cio = customerIo();
  const delivery = NurturingDeliveryService.create({
    erasedUsers: MemoryNurturingErasedUserRepository.create(),
    claims,
    users: createApiFixture<UserApi>({}),
    memberFacts,
    members: MemoryNurturingOrganizationMemberRepository.create(),
    customerIo: cio.service,
    posthog: MemoryPostHogChannel.create(),
  });
  return { delivery, cio };
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const keyOf = (signal: NurturingSignal) => `${signal.kind}:${signal.sourceEventId}`;
const deliver = (delivery: NurturingDeliveryService, signal: NurturingSignal): Promise<void> =>
  delivery.deliver({ key: keyOf(signal), signal });

const join = { organizationId: "org-1", organizationName: "Acme", role: "MEMBER" };
const sends = [
  [
    "first_trace_integrated",
    {
      kind: "first_trace_integrated",
      sourceEventId: "project-1",
      tenantId: "project-1",
      occurredAt: T0,
      userId: "admin-1",
      projectId: "project-1",
      sdkLanguage: "python",
      sdkFramework: "openai",
    },
    "first_trace_integrated",
    "first_trace_integrated:admin-1:project-1",
  ],
  [
    "coding_agent_first_session",
    {
      kind: "coding_agent_first_session",
      sourceEventId: "org-1",
      tenantId: "project-1",
      occurredAt: T0,
      userId: "admin-1",
      projectId: "project-1",
      agentType: "claude_code",
      agentTypes: ["claude_code"],
      memberUserIds: [],
    },
    "coding_agent_first_session",
    // The messageId it already carried, unchanged.
    createHash("sha256")
      .update("nurturing-once:coding_agent_first_session:org-1:admin-1")
      .digest("hex"),
  ],
  [
    "invite_accepted",
    {
      kind: "invite_accepted",
      sourceEventId: "invite-1",
      tenantId: "org-1",
      occurredAt: T0,
      userId: "user-2",
      ...join,
    },
    "joined_via_invite",
    "joined_via_invite:user-2:org-1",
  ],
  [
    "sso_auto_added",
    {
      kind: "sso_auto_added",
      sourceEventId: "sso-1",
      tenantId: "org-1",
      occurredAt: T0,
      userId: "user-3",
      ...join,
    },
    "joined_via_sso",
    "joined_via_sso:user-3:org-1",
  ],
] as const satisfies readonly (readonly [string, NurturingSignal, string, string])[];

describe("NurturingDeliveryService awaited first-trace, first-session and join sends", () => {
  describe.each(sends)("when Customer.io refuses the %s send", (_kind, signal, event) => {
    /** @scenario "A refused first trace, first coding-agent session or join is sent once by the retry" */
    it("fails the delivery with its claim free, and the retry sends it once", async () => {
      const claims = new ClockedClaims();
      const { delivery, cio } = deliveryOver(claims);
      cio.setMode({ kind: "down", status: 503 });

      await expect(deliver(delivery, signal)).rejects.toThrow("HTTP 503");
      expect(await claims.exists(`nurturing:${keyOf(signal)}`)).toBe(false);
      cio.setMode({ kind: "up" });
      await deliver(delivery, signal);
      await settle();

      expect(cio.tracksOf(event)).toHaveLength(1);
    });
  });

  describe.each(sends)("when the %s send succeeded", (_kind, signal, event) => {
    /** @scenario "A sent first trace, first coding-agent session or join is not sent again" */
    it("sends nothing when the same event is processed again past the hour", async () => {
      const claims = new ClockedClaims();
      const { delivery, cio } = deliveryOver(claims);

      await deliver(delivery, signal);
      claims.now = T0 + 2 * HOUR_MS;
      await deliver(delivery, signal);
      await settle();

      expect(cio.tracksOf(event)).toHaveLength(1);
    });
  });

  describe.each(sends)(
    "when Customer.io takes the %s track but the reply times out",
    (_kind, signal, event, messageId) => {
      /** @scenario "A resent first trace, first coding-agent session or join is the same event to Customer.io" */
      it("repeats its fixed messageId on the retry", async () => {
        const { delivery, cio } = deliveryOver(new ClockedClaims());
        cio.setMode({ kind: "replyLost" });

        await expect(deliver(delivery, signal)).rejects.toThrow("no answer");
        cio.setMode({ kind: "up" });
        await deliver(delivery, signal);
        await settle();

        expect(cio.tracksOf(event).map((track) => track.messageId)).toEqual([messageId, messageId]);
      });
    },
  );

  describe.each(sends)("when Customer.io answers 400 to %s", (_kind, signal, event) => {
    /** @scenario "A permanently refused first trace, first coding-agent session or join is not retried" */
    it("resolves the delivery, gives back its claim, and a later delivery sends it", async () => {
      const claims = new ClockedClaims();
      const { delivery, cio } = deliveryOver(claims);
      cio.setMode({ kind: "down", status: 400 });

      await expect(deliver(delivery, signal)).resolves.toBeUndefined();
      expect(await claims.exists(`nurturing:${keyOf(signal)}`)).toBe(false);
      cio.setMode({ kind: "up" });
      await deliver(delivery, signal);
      await settle();

      expect(cio.tracksOf(event)).toHaveLength(1);
    });
  });

  describe.each(sends)(
    "when a delivery of %s dies before Customer.io answers",
    (_kind, signal, event) => {
      /** @scenario "A first trace, first coding-agent session or join whose send never finished is sent after the hour" */
      it("sends it on a delivery past the hour", async () => {
        const claims = new ClockedClaims();
        const { delivery, cio } = deliveryOver(claims);
        cio.setMode({ kind: "hung" });

        void deliver(delivery, signal);
        await settle();
        cio.setMode({ kind: "up" });
        claims.now = T0 + HOUR_MS + 1000;
        await deliver(delivery, signal);
        await settle();

        expect(cio.tracksOf(event)).toHaveLength(1);
      });
    },
  );

  describe("when a first trace's own send fails in an organization with members", () => {
    /** @scenario "A failed first trace send still tells the organization's members" */
    it("tells each member has_traces once, though the delivery fails", async () => {
      const claims = new ClockedClaims();
      const memberFacts = NurturingMemberFactsService.create({
        claims,
        milestones: MemoryNurturingMilestonesRepository.create(),
        projects: MemoryNurturingProjectDirectoryRepository.create({
          placed: new Map([["project-1", "org-1"]]),
        }),
        organizations: createApiFixture<OrganizationApi>({
          getAllMembers: async () => [{ id: "admin-1" }, { id: "member-2" }] as never,
          organizationIdsForMember: async () => [],
        }),
      });
      const { delivery, cio } = deliveryOver(claims, memberFacts);
      const [, firstTrace] = sends[0];
      cio.setMode({ kind: "replyLost" });

      await expect(deliver(delivery, firstTrace)).rejects.toThrow("no answer");
      await settle();
      cio.setMode({ kind: "up" });
      await deliver(delivery, firstTrace);
      await settle();

      expect(cio.identifiedWith("last_trace_at").filter((id) => id === "member-2")).toHaveLength(1);
    });
  });
});
