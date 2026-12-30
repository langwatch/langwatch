/**
 * @vitest-environment node
 * `POST /api/webhooks/stripe`: its address, its door, and its four answers.
 * @see enterprise/modules/billing/specs/stripe-webhook.feature
 */
import { createRestRuntime, canonicalErrorResponse } from "@langwatch/api/rest";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  StripeWebhookReceiptService,
  type StripeWebhookEvents,
} from "../../services/billing-stripe-webhook-receipt.service.ts";
import { billingStripeWebhookRest } from "../billing-stripe-webhook.rest.ts";

const declaration = billingStripeWebhookRest.router();

const EVENT: Stripe.Event = {
  id: "evt_1",
  object: "event",
  type: "account.application.deauthorized",
  api_version: null,
  created: 0,
  data: { object: { id: "ca_1", object: "application", name: "Test application" } },
  livemode: false,
  pending_webhooks: 1,
  request: null,
};

const dispatchesEvents = vi.fn<() => boolean>();
const hasSigningSecret = vi.fn<() => boolean>();
const constructEvent = vi.fn<StripeWebhookEvents["constructEvent"]>();
const isLiveMode = vi.fn<StripeWebhookEvents["isLiveMode"]>();
const handOff = vi.fn<StripeWebhookEvents["handOff"]>();
const handleEvent = vi.fn<StripeWebhookEvents["handleEvent"]>();

function mounted() {
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("The provider callback answers with no credential resolved.");
      },
    },
  });

  return runtime.mount(declaration, {
    app: () =>
      StripeWebhookReceiptService.create({
        dispatchesEvents,
        hasSigningSecret,
        isLiveMode,
        constructEvent,
        handOff,
        handleEvent,
      }),
    credential: "public",
    onError: canonicalErrorResponse,
  });
}

function deliver(
  headers: Record<string, string> = { "stripe-signature": "t=1,v1=abc" },
  path = "/api/webhooks/stripe",
) {
  return mounted().request(path, {
    method: "POST",
    headers,
    body: '{"id":"evt_1"}',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  dispatchesEvents.mockReturnValue(true);
  hasSigningSecret.mockReturnValue(true);
  isLiveMode.mockReturnValue(false);
  constructEvent.mockReturnValue(EVENT);
  handOff.mockResolvedValue(undefined);
});

describe("given the provider callback declaration", () => {
  describe("when its addresses are read", () => {
    /** @scenario "The callback answers only at the address the provider's dashboard holds" */
    it("publishes the one path the provider's dashboard holds, and no /api/v1 twin", async () => {
      expect(declaration.addressing).toBe("literal");
      expect(declaration.v1Twin).toBe(false);
      expect((await deliver(void 0, "/api/v1/webhooks/stripe")).status).toBe(404);
      expect(constructEvent).not.toHaveBeenCalled();
      expect(declaration.routes.map((route) => `${route.method} ${route.path}`)).toEqual([
        "post /api/webhooks/stripe",
      ]);
    });
  });

  describe("when the door it answers behind is read", () => {
    it("resolves no credential and never parses the body it verifies", () => {
      const route = declaration.routes[0];

      expect(route?.access?.kind).toBe("public");
      expect(route?.permission).toBeUndefined();
      // The signature is computed over these bytes: a parse-then-reserialise
      // verifies nothing.
      expect(route?.rawBody).toEqual({ form: "bytes", mediaType: "application/octet-stream" });
      expect(route?.rawResponse).toBeUndefined();
      expect(route?.output.validate({ received: true })).toBe(true);
    });
  });
});

describe("given a deployment that dispatches no provider events", () => {
  describe("when a delivery arrives", () => {
    /** @scenario "A deployment with no Stripe composed answers the callback with 404" */
    it("answers not found, and verifies nothing", async () => {
      dispatchesEvents.mockReturnValue(false);

      const response = await deliver();

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toMatchObject({ code: "not_found" });
      expect(constructEvent).not.toHaveBeenCalled();
    });
  });
});

describe("given a deployment that bills through the provider", () => {
  describe("when a delivery carries no signature", () => {
    /** @scenario "A delivery with no signature is refused before anything is parsed" */
    it("refuses in the words the provider's delivery log shows an operator", async () => {
      const response = await deliver({});

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toMatchObject({ code: "bad_request" });
      expect(handOff).not.toHaveBeenCalled();
    });
  });

  describe("when this deployment holds no signing secret", () => {
    it("refuses with the same sentence rather than verifying against nothing", async () => {
      hasSigningSecret.mockReturnValue(false);

      const response = await deliver();

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "bad_request" });
      expect(constructEvent).not.toHaveBeenCalled();
    });
  });

  describe("when the signature does not match the bytes that were sent", () => {
    it("refuses without telling the sender which half was wrong", async () => {
      constructEvent.mockImplementation(() => {
        throw new Error("No signatures found matching the expected signature for payload");
      });

      const response = await deliver();

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "bad_request" });
      expect(handOff).not.toHaveBeenCalled();
    });
  });

  describe("when a signed delivery arrives", () => {
    /** @scenario "A signed delivery is answered once it is queued, and handled by the worker afterwards" */
    it("verifies over the exact bytes it was sent, queues the event and answers", async () => {
      const response = await deliver();

      expect(handleEvent).not.toHaveBeenCalled();
      expect(constructEvent).toHaveBeenCalledTimes(1);
      const verified = constructEvent.mock.calls[0]?.[0];
      expect(new TextDecoder().decode(verified?.rawBody)).toBe('{"id":"evt_1"}');
      expect(verified?.signature).toBe("t=1,v1=abc");
      expect(handOff).toHaveBeenCalledWith(EVENT);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual({ received: true });
    });
  });

  describe("when a signed event comes from the other Stripe mode", () => {
    /** @scenario "An event from the other Stripe mode is refused" */
    it("refuses it as a bad request and queues nothing", async () => {
      isLiveMode.mockReturnValue(true);

      const response = await deliver();

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "bad_request" });
      expect(handOff).not.toHaveBeenCalled();
    });
  });

  describe("when the event cannot be queued", () => {
    /** @scenario "A delivery that cannot be queued makes Stripe send it again" */
    it("answers a server error, so the provider retries", async () => {
      handOff.mockRejectedValue(new Error("queue unavailable"));

      const response = await deliver();

      expect(handOff).toHaveBeenCalledWith(EVENT);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ code: "internal_error" });
    });
  });
});
