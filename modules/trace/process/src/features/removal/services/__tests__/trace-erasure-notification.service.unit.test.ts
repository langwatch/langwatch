/**
 * @vitest-environment node
 * The erasure-done email goes once to the person who filed the request (ADR-217).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import type { TraceErasureCompletedEmailProps } from "@langwatch/mail";
import type { SendEmailCommand } from "@langwatch/notification-contract";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import type { TraceErasureRequestRecord } from "../../repositories/trace-erasure-request.repository.ts";
import { initialErasureRequestState } from "../../rules/trace-erasure-request.rules.ts";
import { TraceErasureNotificationService } from "../trace-erasure-notification.service.ts";

const REQUEST = "traceerasure_2xY7K2Q";

const record: TraceErasureRequestRecord = {
  ...initialErasureRequestState(),
  requestId: REQUEST,
  organizationId: "organization-1",
  requestedByUserId: "user-ana",
  reference: "DSR-2291",
  subjectKind: "user_id",
  subjectUserId: "cust_8812",
  source: "settings",
  projectIds: ["support-agent"],
  traceCount: 1_284,
  status: "done",
  lastAppliedEventId: "event-1",
};

function compose({ deactivated = false }: { deactivated?: boolean } = {}) {
  const sent: SendEmailCommand[] = [];
  const rendered: TraceErasureCompletedEmailProps[] = [];
  const users: Pick<UserApi, "getProfiles"> = {
    getProfiles: async ({ userIds }) =>
      userIds.map(
        (id) =>
          ({
            id,
            name: "Ana",
            email: "ana@acme.test",
            deactivatedAt: deactivated ? new Date() : null,
          }) as never,
      ),
  };
  const service = TraceErasureNotificationService.create({
    requests: { findById: async ({ requestId }) => (requestId === REQUEST ? record : null) },
    users,
    mail: { sendEmail: async (input) => void sent.push(input) },
    renderer: {
      renderTraceErasureCompleted: async (props) => {
        rendered.push(props);
        return { subject: `Erasure request ${props.requestLabel} is done`, html: "<p>done</p>" };
      },
    },
    publicBaseUrl: "https://app.langwatch.example/",
  });
  return { service, sent, rendered };
}

describe("given a finished erasure request for user ID cust_8812 filed by Ana", () => {
  describe("when its completion is told", () => {
    /** @scenario The requester is emailed when the erasure is done */
    it("emails Ana the count, the reference and a link to the record, keyed by the request", async () => {
      const { service, sent, rendered } = compose();
      await service.notifyRequester({
        organizationId: "organization-1",
        completed: { requestId: REQUEST, erasedTraceCount: 1_284 },
      });

      expect(rendered).toEqual([
        {
          requestLabel: "DR-7K2Q",
          erasedTraceCount: 1_284,
          subjectUserId: "cust_8812",
          reference: "DSR-2291",
          recordUrl: `https://app.langwatch.example/settings/data-deletion?request=${REQUEST}`,
        },
      ]);
      expect(sent).toHaveLength(1);
      const [mail] = sent;
      expect(mail?.to).toBe("ana@acme.test");
      expect(mail?.subject).toBe("Erasure request DR-7K2Q is done");
      expect(mail?.idempotencyKey).toBe(`trace-erasure-completed:${REQUEST}`);
    });
  });

  describe("when Ana's account is deactivated", () => {
    it("sends nothing", async () => {
      const { service, sent } = compose({ deactivated: true });
      await service.notifyRequester({
        organizationId: "organization-1",
        completed: { requestId: REQUEST, erasedTraceCount: 1_284 },
      });
      expect(sent).toEqual([]);
    });
  });

  describe("when the request's row has not been folded yet", () => {
    it("throws so the delivery is retried", async () => {
      const { service } = compose();
      await expect(
        service.notifyRequester({
          organizationId: "organization-1",
          completed: { requestId: "traceerasure_missing", erasedTraceCount: 1 },
        }),
      ).rejects.toThrow("has not applied its latest progress yet");
    });
  });
});
