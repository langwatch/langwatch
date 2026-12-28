import { describe, expect, it } from "vitest";

import { gatewayInternalReserveSessionSchema } from "../gateway-internal.schemas.ts";

const reservation = {
  session_id: "req_1",
  project_id: "project-1",
  organization_id: "org-1",
  virtual_key_id: "vk-1",
  model_provider_id: "provider-1",
  model: "gemini-live-duplex-1",
  kind: "live",
  metering: "gateway",
};

describe("gatewayInternalReserveSessionSchema", () => {
  /** @scenario "The control plane books a session for Google" */
  it.each(["openai", "elevenlabs", "gemini"])("books a session for %s", (vendor) => {
    const parsed = gatewayInternalReserveSessionSchema.safeParse({ ...reservation, vendor });
    expect(parsed.success).toBe(true);
  });

  it("refuses a vendor the gateway has no voice route for", () => {
    const parsed = gatewayInternalReserveSessionSchema.safeParse({
      ...reservation,
      vendor: "acme",
    });
    expect(parsed.success).toBe(false);
  });
});
