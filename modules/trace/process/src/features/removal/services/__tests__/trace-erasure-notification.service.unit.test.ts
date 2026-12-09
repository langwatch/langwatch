/**
 * @vitest-environment node
 * The erasure-done email goes once to the person who filed the request (ADR-217). The user and
 * notification modules and the template are real; only the mail vendor's answer is faked.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { EventSourcing } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import { notificationsOverResend } from "@langwatch/notification-process/testing";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { UserApi } from "@langwatch/user-contract";
import { userProcessModule } from "@langwatch/user-process";
import { afterEach, describe, expect, it } from "vitest";

import { MemoryTraceErasureRequestRepository } from "../../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { initialErasureRequestState } from "../../rules/trace-erasure-request.rules.ts";
import { TraceErasureNotificationService } from "../trace-erasure-notification.service.ts";

const REQUEST = "traceerasure_2xY7K2Q";
const ORGANIZATION = "organization-1";

/** The user module installed over memory stores; no one here is a platform operator. */
async function bootUsers() {
  const runtime = await createApp({ role: "api" })
    .withModules([userProcessModule])
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        executionTarget: "api",
        consumersEnabled: false,
        processManagerMode: "producer-only",
      }),
    )
    .withConfig({
      user: {
        publicBaseUrl: undefined,
        passkeysEnabled: false,
        mfaEnrollmentOpen: false,
        localPasswords: false,
      },
    })
    .provide({
      auth: createApiFixture({}, "AuthApi"),
      authz: createApiFixture({ listPlatformOperators: async () => [] }, "AuthzApi"),
      notification: createApiFixture({}, "NotificationService"),
      organization: createApiFixture({}, "OrganizationApi"),
      "stored-object": createApiFixture({}, "StoredObjectApi"),
    })
    .boot();
  return { users: runtime.service(UserApi), stop: () => runtime.stop() };
}

const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** Ana's finished request for user ID cust_8812, folded into the memory repository. */
async function compose() {
  const { users, stop: stopUsers } = await bootUsers();
  stops.push(stopUsers);
  const { notifications, delivered, stop: stopMail } = await notificationsOverResend();
  stops.push(stopMail);
  const ana = await users.create({ name: "Ana", email: "ana@acme.test" });
  const requests = MemoryTraceErasureRequestRepository.create();
  await requests.storeProjection({
    projection: {
      state: {
        ...initialErasureRequestState(),
        requestId: REQUEST,
        organizationId: ORGANIZATION,
        requestedByUserId: ana.id,
        reference: "DSR-2291",
        subjectKind: "user_id",
        subjectUserId: "cust_8812",
        source: "settings",
        projectIds: ["support-agent"],
        traceCount: 1_284,
        status: "done",
      },
      cursor: { acceptedAt: 1, eventId: "event-1" },
      occurredAt: 1,
      createdAt: 1,
      updatedAt: 1,
      version: "2026-12-02",
    },
  });
  const service = TraceErasureNotificationService.create({
    requests,
    users,
    mail: notifications,
    renderer: ReactEmailMailRenderer.create(),
    publicBaseUrl: "https://app.langwatch.example/",
  });
  const tellDone = (requestId = REQUEST) =>
    service.notifyRequester({
      organizationId: ORGANIZATION,
      completed: { requestId, erasedTraceCount: 1_284 },
    });
  return { users, ana, delivered, tellDone };
}

/** The rendered message as a person reads it: its text, without markup. */
function textOf(html: string): string {
  return html
    .split("<")
    .map((piece) => piece.slice(piece.indexOf(">") + 1))
    .join(" ")
    .replace(/\s+/g, " ");
}

describe("given a finished erasure request for user ID cust_8812 filed by Ana", () => {
  describe("when its completion is told twice, as a redelivery does", () => {
    /** @scenario The requester is emailed when the erasure is done */
    it("emails Ana once, with the count, the reference and a link to the record", async () => {
      const { delivered, tellDone } = await compose();

      await tellDone();
      await tellDone();

      expect(delivered).toHaveLength(1);
      const [mail] = delivered;
      expect(mail?.to).toEqual(["ana@acme.test"]);
      expect(mail?.subject).toBe("Erasure request DR-7K2Q is done");
      const text = textOf(mail?.html ?? "");
      expect(text).toContain("We erased 1,284 traces from storage.");
      expect(text).toContain("User ID cust_8812");
      expect(text).toContain("DSR-2291");
      expect(mail?.html).toContain(
        `href="https://app.langwatch.example/settings/data-deletion?request=${REQUEST}"`,
      );
    });
  });

  describe("when Ana's account is deactivated", () => {
    it("sends nothing", async () => {
      const { users, ana, delivered, tellDone } = await compose();
      await users.deactivate({ id: ana.id, actor: { type: "user", id: "user-ben" } });

      await tellDone();

      expect(delivered).toEqual([]);
    });
  });

  describe("when the request's row has not been folded yet", () => {
    it("throws so the delivery is retried", async () => {
      const { delivered, tellDone } = await compose();

      await expect(tellDone("traceerasure_missing")).rejects.toThrow(
        "has not applied its latest progress yet",
      );
      expect(delivered).toEqual([]);
    });
  });
});
