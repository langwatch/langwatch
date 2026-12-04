/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Webhook writes and test fires here carry `sendsToUrl`, as the REST twins do (ADR-219).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { automationTrpcTransport } from "../automation.trpc.ts";

/** Each procedure's declared request, by member name, read without running one. */
function declared(): ReadonlyMap<string, TrpcProcedureRequest<object>> {
  const requests = new Map<string, TrpcProcedureRequest<object>>();
  const capture: TrpcProcedureFactory<object> = {
    procedure: (request) =>
      requests.set(request.procedure.slice(request.procedure.lastIndexOf(".") + 1), request),
    router: (record) => record,
  };
  const refuse = () => {
    throw new Error("no procedure runs while its declaration is read");
  };
  automationTrpcTransport.router(capture, refuse);

  return requests;
}

describe("automation tRPC gating marks", () => {
  describe("given upsert", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks sendsToUrl exactly when the automation delivers to a webhook or names a URL", () => {
      const when = declared().get("upsert")?.sendsToUrl?.when;

      expect({
        webhook: when?.({ action: "SEND_WEBHOOK", actionParams: {} }),
        namesUrl: when?.({ action: "SEND_SLACK_MESSAGE", actionParams: { url: "https://x.test" } }),
        email: when?.({ action: "SEND_EMAIL", actionParams: { members: ["ana@acme.test"] } }),
      }).toEqual({ webhook: true, namesUrl: true, email: false });
    });
  });

  describe("given testFireTemplate", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks sendsToUrl exactly when the test fire carries a webhook destination", () => {
      const when = declared().get("testFireTemplate")?.sendsToUrl?.when;

      expect({
        webhook: when?.({ channel: "webhook", webhookDestination: { url: "https://x.test" } }),
        email: when?.({ channel: "email", webhookDestination: null }),
      }).toEqual({ webhook: true, email: false });
    });
  });
});
