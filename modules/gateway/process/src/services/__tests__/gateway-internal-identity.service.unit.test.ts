/**
 * The app's check of a gateway-signed request agrees with the one signer every app-side caller
 * uses, so a request signed by `@langwatch/process/gateway-internal-signature` is admitted.
 */
import {
  GATEWAY_NONCE_HEADER,
  GATEWAY_SIGNATURE_HEADER,
  GATEWAY_SIGNATURE_V2_HEADER,
  gatewayInternalSignatureHeaders,
} from "@langwatch/process/gateway-internal-signature";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { GatewayInternalNonceRepository } from "../../repositories/gateway-internal-nonce.repository.ts";
import { MemoryGatewayInternalNonceRepository } from "../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayAuthDecisionService } from "../gateway-auth-decision.service.ts";
import { GatewayInternalIdentityService } from "../gateway-internal-identity.service.ts";

const SECRET = "gateway-internal-test-secret";
const PATH = "/api/internal/gateway/changes";
const QUERY = "organization_id=org-1";

function signedRequest({
  secret = SECRET,
  body = "",
  sentBody = body,
  headers = {},
  method = "POST",
  query = QUERY,
  signedQuery = query,
}: {
  secret?: string;
  body?: string;
  sentBody?: string;
  headers?: Record<string, string>;
  method?: "GET" | "HEAD" | "POST";
  query?: string;
  signedQuery?: string;
}): { request: Request; rawBody: string } {
  const request = new Request(`http://api.test${PATH}?${query}`, {
    method,
    ...(method === "POST" ? { body: sentBody } : {}),
    headers: {
      ...gatewayInternalSignatureHeaders({
        secret,
        method,
        path: PATH,
        query: signedQuery,
        body,
        nowMs: Date.now(),
      }),
      ...headers,
    },
  });

  return { request, rawBody: sentBody };
}

const INVALID_SIGNATURE = { code: "permission_denied", meta: { reason: "invalid_signature" } };

/** What `identify` threw; a call that admitted the request answers that instead. */
async function refusalOf(identify: () => Promise<unknown>): Promise<unknown> {
  try {
    return { admitted: await identify() };
  } catch (error) {
    return error;
  }
}

describe("GatewayInternalIdentityService", () => {
  const identity = GatewayInternalIdentityService.create({
    nonces: MemoryGatewayInternalNonceRepository.create(),
    secret: SECRET,
  });

  describe("when a request carries the shared signer's headers", () => {
    it("admits it as the gateway's internal caller", async () => {
      expect(await identity.identify(signedRequest({ body: '{"ok":true}' }))).toEqual({
        actor: null,
        scope: null,
        internal: { type: "internalSecret", secretName: "gateway-internal" },
      });
    });
  });

  describe("when the shared signer used another secret", () => {
    it("refuses it as a signature mismatch", async () => {
      expect(
        await refusalOf(async () => identity.identify(signedRequest({ secret: "another-secret" }))),
      ).toMatchObject(INVALID_SIGNATURE);
    });
  });

  describe("given a previous secret beside the current one", () => {
    const PREVIOUS = "gateway-internal-previous-secret";
    const rotating = GatewayInternalIdentityService.create({
      nonces: MemoryGatewayInternalNonceRepository.create(),
      secret: SECRET,
      previousSecret: PREVIOUS,
    });

    /** @scenario the control plane accepts internal calls signed with the current or the previous internal secret */
    it("admits a request signed with the current or the previous secret", async () => {
      for (const secret of [SECRET, PREVIOUS]) {
        expect(await rotating.identify(signedRequest({ secret }))).toMatchObject({
          internal: { type: "internalSecret", secretName: "gateway-internal" },
        });
      }
    });

    /** @scenario the control plane refuses internal calls signed with any other secret during a rotation */
    it("refuses a request signed with any other secret", async () => {
      expect(
        await refusalOf(async () => rotating.identify(signedRequest({ secret: "another-secret" }))),
      ).toMatchObject(INVALID_SIGNATURE);
    });
  });

  describe("when no previous secret is set", () => {
    /** @scenario without a previous internal secret the control plane accepts the current one only */
    it("refuses a request signed with the retired secret", async () => {
      const steady = GatewayInternalIdentityService.create({
        nonces: MemoryGatewayInternalNonceRepository.create(),
        secret: SECRET,
        previousSecret: "",
      });
      expect(
        await refusalOf(async () =>
          steady.identify(signedRequest({ secret: "gateway-internal-retired" })),
        ),
      ).toMatchObject(INVALID_SIGNATURE);
    });
  });

  describe("when the previous secret is shorter than the minimum length", () => {
    /** @scenario the control plane ignores a previous internal secret shorter than the minimum length */
    it("refuses a request signed with that placeholder value", async () => {
      const placeholder = GatewayInternalIdentityService.create({
        nonces: MemoryGatewayInternalNonceRepository.create(),
        secret: SECRET,
        previousSecret: "unset",
      });
      expect(
        await refusalOf(async () => placeholder.identify(signedRequest({ secret: "unset" }))),
      ).toMatchObject(INVALID_SIGNATURE);
      expect(await placeholder.identify(signedRequest({ secret: SECRET }))).toMatchObject({
        internal: { type: "internalSecret", secretName: "gateway-internal" },
      });
    });
  });

  describe("when the body differs from the one signed", () => {
    it("refuses it as a signature mismatch", async () => {
      expect(
        await refusalOf(async () =>
          identity.identify(signedRequest({ body: '{"ok":true}', sentBody: '{"ok":false}' })),
        ),
      ).toMatchObject(INVALID_SIGNATURE);
    });
  });

  describe("when a call names its gateway node", () => {
    const CALLER = {
      "X-LangWatch-Gateway-Node": "gw-node-1",
      "user-agent": "langwatch-gateway/3.31",
      "cf-ray": "8f1-AMS",
    };

    /** @scenario "the admitted caller names the gateway node it declared" */
    it("admits it naming the secret and the node", async () => {
      expect((await identity.identify(signedRequest({ headers: CALLER }))).internal).toEqual({
        type: "internalSecret",
        secretName: "gateway-internal",
        callerNode: "gw-node-1",
      });
    });

    /** @scenario "an admitted call logs one info line with its node" */
    it("logs one info line for the admitted call", async () => {
      const { logger, lines } = createTestLogger();
      const recorded = GatewayInternalIdentityService.create({
        nonces: MemoryGatewayInternalNonceRepository.create(),
        secret: SECRET,
        decisions: GatewayAuthDecisionService.create({ logger }),
      });

      await recorded.identify(signedRequest({ headers: CALLER }));

      expect(lines.findLine("info", "gateway-internal auth: admitted")).toMatchObject({
        code: "admitted",
        path: PATH,
        gatewayNodeId: "gw-node-1",
        userAgent: "langwatch-gateway/3.31",
      });
    });

    /** @scenario "a refused signed call logs its code, address, user agent and cf-ray" */
    it("logs a refusal with its code and where the call came from", async () => {
      const { logger, lines } = createTestLogger();
      const recorded = GatewayInternalIdentityService.create({
        nonces: MemoryGatewayInternalNonceRepository.create(),
        secret: SECRET,
        decisions: GatewayAuthDecisionService.create({ logger }),
      });

      await refusalOf(async () =>
        recorded.identify(signedRequest({ secret: "another-secret", headers: CALLER })),
      );

      expect(lines.findLine("warn", "gateway-internal auth: invalid_signature")).toMatchObject({
        code: "invalid_signature",
        status: 401,
        path: PATH,
        gatewayNodeId: "gw-node-1",
        userAgent: "langwatch-gateway/3.31",
        cfRay: "8f1-AMS",
        clientAddress: null,
      });
    });
  });

  describe("when a call carries the v2 signature", () => {
    /** @scenario "a v2 signature covers the query string" */
    it("refuses it when the query differs from the one signed", async () => {
      expect(
        await refusalOf(async () =>
          identity.identify(
            signedRequest({ query: "organization_id=org-2", signedQuery: "organization_id=org-1" }),
          ),
        ),
      ).toMatchObject(INVALID_SIGNATURE);
    });

    /** @scenario "a v2 call that writes is admitted once and refused when sent again" */
    it("admits a POST once and refuses the same nonce the second time", async () => {
      const once = signedRequest({ body: '{"ok":true}' });
      const again = { request: once.request.clone(), rawBody: once.rawBody };

      expect(await identity.identify(once)).toMatchObject({ internal: { type: "internalSecret" } });
      expect(await refusalOf(async () => identity.identify(again))).toMatchObject({
        code: "permission_denied",
        meta: { reason: "replayed_nonce" },
      });
    });

    /** @scenario "a v2 GET or HEAD resent unchanged is admitted again" */
    it("admits a GET or a HEAD resent with the same nonce", async () => {
      for (const method of ["GET", "HEAD"] as const) {
        const first = signedRequest({ method });
        const resent = { request: first.request.clone(), rawBody: "" };

        expect(await identity.identify(first)).toMatchObject({
          internal: { type: "internalSecret" },
        });
        expect(await identity.identify(resent)).toMatchObject({
          internal: { type: "internalSecret" },
        });
      }
    });

    /** @scenario "a v2 signature made with the previous secret is admitted during a rotation" */
    it("admits v1 and v2 made with the previous secret, and v2 alone when v1 does not match", async () => {
      const rotating = GatewayInternalIdentityService.create({
        nonces: MemoryGatewayInternalNonceRepository.create(),
        secret: SECRET,
        previousSecret: "gateway-internal-previous-secret",
      });

      expect(
        await rotating.identify(
          signedRequest({ secret: "gateway-internal-previous-secret", body: "{}" }),
        ),
      ).toMatchObject({ internal: { type: "internalSecret" } });
      const signed = signedRequest({ secret: "gateway-internal-previous-secret", body: "{}" });
      const headers = new Headers(signed.request.headers);
      headers.set(GATEWAY_SIGNATURE_HEADER, "0".repeat(64));

      expect(
        await rotating.identify({
          request: new Request(signed.request, { headers }),
          rawBody: "{}",
        }),
      ).toMatchObject({ internal: { type: "internalSecret" } });
    });

    /** @scenario "a valid v2 signature is checked instead of the v1 signature" */
    it("admits a call whose v2 signature matches and whose v1 signature does not", async () => {
      const signed = signedRequest({ body: "{}" });
      const headers = new Headers(signed.request.headers);
      headers.set(GATEWAY_SIGNATURE_HEADER, "0".repeat(64));

      expect(
        await identity.identify({
          request: new Request(signed.request, { headers }),
          rawBody: "{}",
        }),
      ).toMatchObject({ internal: { type: "internalSecret" } });
    });

    /** @scenario "a nonce store that cannot answer admits the call" */
    it("admits the call and logs nonce_store_unavailable when the store throws", async () => {
      const { logger, lines } = createTestLogger();
      const unreachable = GatewayInternalIdentityService.create({
        secret: SECRET,
        nonces: new UnreachableNonceRepository(),
        decisions: GatewayAuthDecisionService.create({ logger }),
      });

      expect(await unreachable.identify(signedRequest({ body: "{}" }))).toMatchObject({
        internal: { type: "internalSecret" },
      });
      expect(
        lines.findLine("warn", "gateway-internal auth: nonce_store_unavailable"),
      ).toMatchObject({ code: "nonce_store_unavailable" });
    });
  });

  describe("when the nonce store never answers", () => {
    /** @scenario "a nonce store that cannot answer admits the call" */
    it("admits the call within the claim timeout and logs nonce_store_unavailable", async () => {
      const { logger, lines } = createTestLogger();
      const hanging = GatewayInternalIdentityService.create({
        secret: SECRET,
        nonces: new HangingNonceRepository(),
        decisions: GatewayAuthDecisionService.create({ logger }),
      });
      const started = Date.now();

      expect(await hanging.identify(signedRequest({ body: "{}" }))).toMatchObject({
        internal: { type: "internalSecret" },
      });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(
        lines.findLine("warn", "gateway-internal auth: nonce_store_unavailable"),
      ).toMatchObject({ code: "nonce_store_unavailable" });
    });
  });

  describe("when a call carries only the v1 signature", () => {
    /** @scenario "a v1-only signature is admitted while strict is off" */
    it("admits it while strict is off", async () => {
      expect(await identity.identify(v1Only(signedRequest({ body: "{}" })))).toMatchObject({
        internal: { type: "internalSecret" },
      });
    });

    /** @scenario "a strict control plane refuses a v1-only signature" */
    it("refuses it as missing_signature when strict is on", async () => {
      const strict = GatewayInternalIdentityService.create({
        secret: SECRET,
        strict: true,
        nonces: MemoryGatewayInternalNonceRepository.create(),
      });

      expect(
        await refusalOf(async () => strict.identify(v1Only(signedRequest({ body: "{}" })))),
      ).toMatchObject({
        code: "permission_denied",
        meta: { reason: "missing_signature" },
      });
      expect(await strict.identify(signedRequest({ body: "{}" }))).toMatchObject({
        internal: { type: "internalSecret" },
      });
    });
  });
});

/** The same call as an older gateway signs it: the v2 signature and the nonce dropped. */
function v1Only({ request, rawBody }: { request: Request; rawBody: string }): {
  request: Request;
  rawBody: string;
} {
  const headers = new Headers(request.headers);
  headers.delete(GATEWAY_NONCE_HEADER);
  headers.delete(GATEWAY_SIGNATURE_V2_HEADER);

  return { request: new Request(request, { headers }), rawBody };
}

/** A store whose every claim fails, as Redis does when it cannot be reached. */
class UnreachableNonceRepository extends GatewayInternalNonceRepository {
  claimOnce(): Promise<boolean> {
    return Promise.reject(new Error("connect ECONNREFUSED"));
  }
}

/** A store whose claim never settles, as a Redis client queueing offline commands does. */
class HangingNonceRepository extends GatewayInternalNonceRepository {
  claimOnce(): Promise<boolean> {
    return new Promise<boolean>(() => {});
  }
}
