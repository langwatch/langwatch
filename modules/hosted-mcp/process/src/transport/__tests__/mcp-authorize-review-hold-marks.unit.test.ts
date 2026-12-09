/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Approving an MCP client mints its token, so the approval carries `mintsCredential`.
 */
import { describe, expect, it } from "vitest";

import { mcpAuthorizeRest } from "../mcp-authorize.rest.ts";

describe("MCP authorize review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks the MCP approval mintsCredential", () => {
    const approve = mcpAuthorizeRest
      .router()
      .routes.find((route) => route.operation === "approveMcpAuthorization");

    expect(approve?.mintsCredential).toBe(true);
  });
});
