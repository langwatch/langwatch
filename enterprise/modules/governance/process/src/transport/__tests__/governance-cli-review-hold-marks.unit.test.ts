/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The CLI's virtual key and ingestion key doors mint a credential, as the tRPC ones do.
 */
import { describe, expect, it } from "vitest";

import { governanceCliRest } from "../governance-cli.rest.ts";

describe("governance CLI review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks the CLI virtual key and ingestion key mintsCredential", () => {
    const marks = Object.fromEntries(
      governanceCliRest
        .router()
        .routes.filter((route) =>
          ["issueCliVirtualKey", "mintCliIngestionKey"].includes(route.operation),
        )
        .map((route) => [route.operation, route.mintsCredential]),
    );

    expect(marks).toEqual({ issueCliVirtualKey: true, mintCliIngestionKey: true });
  });
});
