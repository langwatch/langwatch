/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The REST voice session runs on the platform's realtime model, as its tRPC twin does.
 */
import { describe, expect, it } from "vitest";

import { scenarioVoiceRest } from "../scenario-voice.rest.ts";

describe("scenario voice review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks the REST voice session spends", () => {
    const session = scenarioVoiceRest
      .router()
      .routes.find((route) => route.operation === "mintVoiceSession");

    expect(session?.spends).toBe(true);
  });
});
