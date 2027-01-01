/**
 * What an edit of a guardrail looks like once it has crossed the wire.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { describe, expect, it } from "vitest";

import { gatewayGuardrailTrpc } from "../gateway-guardrail.trpc.ts";

describe("a guardrail edit", () => {
  it("reads the version its form was filled from out of JSON", () => {
    const seenUpdatedAt = new Date("2026-12-24T10:00:00.123Z");
    const sent = JSON.parse(JSON.stringify({ projectId: "project-1", id: "gr-1", seenUpdatedAt }));

    expect(gatewayGuardrailTrpc.members.update.input.parse(sent)).toMatchObject({ seenUpdatedAt });
  });
});
