import { describe, expect, it } from "vitest";

import {
  HTTP_CLOSE_PHASE_MS,
  httpClosePhaseMs,
} from "../lifecycle/shutdown-deadline.ts";
import { LocalFeatureApis } from "../local-feature-api.ts";

describe("graceful shutdown peer APIs", () => {
  it("derives httpClosePhaseMs from queueDrainMs when positive, falling back to HTTP_CLOSE_PHASE_MS", () => {
    expect(httpClosePhaseMs(undefined)).toBe(HTTP_CLOSE_PHASE_MS);
    expect(httpClosePhaseMs(0)).toBe(HTTP_CLOSE_PHASE_MS);
    expect(httpClosePhaseMs(25_000)).toBe(25_000);
  });

  it("keeps feature APIs accessible until close() is called", () => {
    const apis = new LocalFeatureApis();
    const token = { name: "scenario" } as const;
    apis.declare(token);
    apis.bind(token, { ping: () => "pong" });
    apis.ready();

    const ref = apis.reference<{ ping: () => string }>(token);
    expect(ref.ping()).toBe("pong");

    apis.close();
    expect(() => ref.ping()).toThrow(/while the process is closed/);
  });
});
