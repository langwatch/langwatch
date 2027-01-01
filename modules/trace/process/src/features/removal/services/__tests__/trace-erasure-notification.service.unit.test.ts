/**
 * @vitest-environment node
 * The erasure emails go once to the person who filed the request (ADR-217). The user and
 * notification modules and the templates are real; only the mail vendor's answer is faked.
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
import {
  initialErasureRequestState,
  type TraceErasureRequestState,
} from "../../rules/trace-erasure-request.rules.ts";
import {
  erasureFailedEmailKey,
  isFirstErasureFailure,
  type TraceErasureFailure,
} from "../../rules/trace-erasure-standing.rules.ts";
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

/** Ana's request for user ID cust_8812, finished unless told, folded into the memory repository. */
async function compose(state: Partial<TraceErasureRequestState> = {}) {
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
        ...state,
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
  const tellFailed = (failure: Partial<TraceErasureFailure> = {}) =>
    service.notifyFailed({
      organizationId: ORGANIZATION,
      failure: {
        requestId: REQUEST,
        projectId: "support-agent",
        owner: "evaluation",
        chunkIndex: 0,
        failedAt: 100,
        ...failure,
      },
    });
  return { users, ana, delivered, tellDone, tellFailed };
}

function failedEntry(owner: string): TraceErasureRequestState["timeline"][number] {
  return { at: 100, kind: "failed", projectId: "support-agent", owner };
}

/** The request once these owners gave up on its only chunk. */
function failedBy(
  owners: string[],
  timeline: TraceErasureRequestState["timeline"] = owners.map(failedEntry),
): Partial<TraceErasureRequestState> {
  const failure = { owners, reason: "Timeout exceeded: 30 s", traceIds: ["trace-secret"] };
  return {
    status: "failed",
    timeline,
    progress: {
      "support-agent": {
        chunkCount: 1,
        erasedLogged: false,
        chunks: { "0": { traceCount: 1_284, erasedBy: ["trace"], failure } },
      },
    },
  };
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

describe("given an erasure request for user ID cust_8812 on which owners gave up", () => {
  describe("when the failure is handled", () => {
    /** @scenario The requester is emailed when an erasure fails */
    it("asks Ana to press Retry on the record, without the server's error or a trace", async () => {
      const { delivered, tellFailed } = await compose(failedBy(["evaluation"]));

      await tellFailed();

      expect(delivered).toHaveLength(1);
      const [mail] = delivered;
      expect(mail?.to).toEqual(["ana@acme.test"]);
      expect(mail?.subject).toBe("Erasure request DR-7K2Q is not finished");
      const text = textOf(mail?.html ?? "");
      expect(text).toContain(
        "Some data could not be deleted yet. Open the record and press Retry to delete the rest.",
      );
      expect(text).toContain("The traces stay hidden in LangWatch in the meantime.");
      expect(text).toContain("DSR-2291");
      expect(text).not.toContain("Timeout");
      expect(text).not.toContain("trace-secret");
      expect(mail?.html).toContain(
        `href="https://app.langwatch.example/settings/data-deletion?request=${REQUEST}"`,
      );
    });
  });

  describe("when two owners gave up", () => {
    /** @scenario A request that fails in several places is one email until it is retried */
    it("sends one email", async () => {
      const { delivered, tellFailed } = await compose(failedBy(["evaluation", "log"]));

      await tellFailed();
      await tellFailed({ owner: "log" });

      expect(delivered).toHaveLength(1);
    });

    /** @scenario A request that fails in several places is one email until it is retried */
    it("asks for it from the first one alone, for a provider that ignores the key", () => {
      const asks = (owner: string, failedAt: number, timeline = [failedEntry("evaluation")]) =>
        isFirstErasureFailure({
          timeline: [...timeline, { ...failedEntry("log"), at: failedAt }],
          failure: { requestId: REQUEST, projectId: "support-agent", owner, failedAt },
        });

      expect(asks("evaluation", 100)).toBe(true);
      expect(asks("log", 120)).toBe(false);
      expect(asks("log", 200, [failedEntry("evaluation"), { at: 150, kind: "retried" }])).toBe(
        true,
      );
    });

    /** @scenario A request that fails in several places is one email until it is retried */
    it("asks for a new one when it fails again after a Retry", () => {
      const keyAfter = (timeline: TraceErasureRequestState["timeline"]) =>
        erasureFailedEmailKey({ requestId: REQUEST, timeline });
      const failed = { at: 100, kind: "failed" as const };
      const retried = { at: 200, kind: "retried" as const };

      expect(keyAfter([failed, failed])).toBe(keyAfter([failed]));
      expect(keyAfter([failed, retried, failed])).not.toBe(keyAfter([failed]));
    });
  });

  describe("when a Retry took the failure up before its email was sent", () => {
    /** @scenario No email goes out for a failure that a Retry already took up */
    it("sends nothing", async () => {
      const { delivered, tellFailed } = await compose(
        failedBy(["log"], [failedEntry("evaluation"), { at: 150, kind: "retried" }]),
      );

      await tellFailed();

      expect(delivered).toEqual([]);
    });
  });

  describe("when the owner erased the chunk since", () => {
    it("sends nothing", async () => {
      const { delivered, tellFailed } = await compose(failedBy(["evaluation"]));

      await tellFailed({ owner: "trace" });

      expect(delivered).toEqual([]);
    });
  });

  describe("when the request's row has not folded the failure yet", () => {
    it("throws so the delivery is retried", async () => {
      const { delivered, tellFailed } = await compose(failedBy(["evaluation"]));

      await expect(tellFailed({ owner: "log" })).rejects.toThrow(
        "has not applied its latest progress yet",
      );
      expect(delivered).toEqual([]);
    });
  });

  describe("when marking a project's traces stopped", () => {
    it("sends the same email", async () => {
      const { delivered, tellFailed } = await compose({
        status: "failed",
        timeline: [failedEntry("marking")],
        progress: {
          "support-agent": {
            chunkCount: null,
            erasedLogged: false,
            chunks: {},
            markingFailure: { nextChunkIndex: 1, afterTraceId: "trace-1" },
          },
        },
      });

      await tellFailed({ owner: "marking", chunkIndex: undefined });

      expect(delivered).toHaveLength(1);
    });
  });
});
