/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Every change to an endpoint's delivery address carries `sendsToUrl`, on tRPC and REST (ADR-220).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { webhookEndpointTrpcTransport } from "../webhook-endpoint.trpc.ts";
import { webhookRest } from "../webhook.rest.ts";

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
  webhookEndpointTrpcTransport.router(capture, refuse);

  return requests;
}

/** One REST route's `sendsToUrl` predicate, by operation. */
function restWhen(operation: string) {
  return webhookRest.router().routes.find((route) => route.operation === operation)?.sendsToUrl
    ?.when;
}

describe("webhook endpoint gating marks", () => {
  describe("given the tRPC update procedure", () => {
    /** @scenario "A webhook endpoint update that changes only its queue address is gated" */
    it("marks sendsToUrl for a new HTTP address or any queue field, and nothing else", () => {
      const when = declared().get("update")?.sendsToUrl?.when;
      const scope = { organizationId: "org_acme", endpointId: "we_1" };

      expect({
        url: when?.({ ...scope, url: "https://hooks.example.test" }),
        queueUrl: when?.({ ...scope, sqs: { queueUrl: "https://sqs.example.test/1/q" } }),
        roleArn: when?.({ ...scope, sqs: { roleArn: "arn:aws:iam::1:role/r" } }),
        eventsOnly: when?.({ ...scope, enabledEvents: ["trace.created"] }),
      }).toEqual({ url: true, queueUrl: true, roleArn: true, eventsOnly: false });
    });
  });

  describe("given the REST update route", () => {
    /** @scenario "A webhook endpoint update that changes only its queue address is gated" */
    it("marks sendsToUrl for a new HTTP address or any queue field, and nothing else", () => {
      const when = restWhen("patchApiWebhooksV1EndpointsById");

      expect({
        url: when?.({ id: "we_1", url: "https://hooks.example.test" }),
        queueUrl: when?.({ id: "we_1", sqs: { queue_url: "https://sqs.example.test/1/q" } }),
        roleArn: when?.({ id: "we_1", sqs: { role_arn: "arn:aws:iam::1:role/r" } }),
        eventsOnly: when?.({ id: "we_1", enabled_events: ["trace.created"] }),
      }).toEqual({ url: true, queueUrl: true, roleArn: true, eventsOnly: false });
    });
  });

  describe("given the create procedure and its REST twin", () => {
    /** @scenario "A webhook endpoint update that changes only its queue address is gated" */
    it("marks sendsToUrl for every create, HTTP or queue", () => {
      const trpc = declared().get("create")?.sendsToUrl?.when;
      const rest = restWhen("postApiWebhooksV1Endpoints");

      expect({
        trpcQueue: trpc?.({ destinationKind: "sqs", sqs: { queueUrl: "https://sqs.test/1/q" } }),
        restQueue: rest?.({ destination_kind: "sqs", sqs: { queue_url: "https://sqs.test/1/q" } }),
      }).toEqual({ trpcQueue: true, restQueue: true });
    });
  });
});
