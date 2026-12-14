/**
 * @vitest-environment node
 * Identity's fact that single sign-on admitted a person (ADR-228, ADR-179): ids only, on the
 * person's own aggregate, and one per person and organization however often it is sent.
 */
import { createTenantId } from "@langwatch/eventing";
import {
  SSO_JOINED_EVENT_TYPE,
  type SsoJoinedEventData,
  USER_IDENTITY_AGGREGATE_TYPE,
} from "@langwatch/identity-contract";
import { describe, expect, it } from "vitest";

import { SsoJoinFactService } from "../../features/sso-arrival/services/sso-join-fact.service.ts";
import type { IdentityEventing } from "../identity-command-senders.store.ts";
import { RecordSsoJoinedCommand } from "../record-sso-joined.intent.ts";

const JOINED: SsoJoinedEventData = {
  tenantId: "user-kim",
  userId: "user-kim",
  organizationId: "org-acme",
  occurredAt: Date.UTC(2026, 11, 9, 9),
};

describe("RecordSsoJoinedCommand", () => {
  it("records one event on the person's aggregate, keyed so a retry collapses", () => {
    const [event] = new RecordSsoJoinedCommand().handle({
      tenantId: createTenantId(JOINED.tenantId),
      aggregateId: JOINED.userId,
      type: RecordSsoJoinedCommand.schema.type,
      data: JOINED,
    });

    expect(event?.type).toBe(SSO_JOINED_EVENT_TYPE);
    expect(event?.aggregateType).toBe(USER_IDENTITY_AGGREGATE_TYPE);
    expect(event?.aggregateId).toBe("user-kim");
    expect(event?.data).toEqual(JOINED);
    expect(event?.idempotencyKey).toBe("org-acme:user-kim:sso_joined");
  });
});

describe("SsoJoinFactService", () => {
  it("sends the join through identity's own pipeline, carrying no address", async () => {
    const sent: unknown[] = [];
    const eventing: IdentityEventing = {
      resolvePipelineCommand: async () => ({
        kind: "registered",
        sender: { send: async (data: unknown) => void sent.push(data) },
      }),
    };

    await SsoJoinFactService.create({ eventing }).recordJoined({
      userId: "user-kim",
      organizationId: "org-acme",
    });

    // Exactly these keys: no address reaches the event log.
    expect(sent).toEqual([
      {
        tenantId: "user-kim",
        userId: "user-kim",
        organizationId: "org-acme",
        occurredAt: expect.any(Number),
      },
    ]);
  });

  it("throws by name where the identity pipeline is not registered", async () => {
    const eventing: IdentityEventing = {
      resolvePipelineCommand: async () => ({ kind: "unregistered" }),
    };

    await expect(
      SsoJoinFactService.create({ eventing }).recordJoined({
        userId: "user-kim",
        organizationId: "org-acme",
      }),
    ).rejects.toThrow("identity is not registered in this process");
  });
});
