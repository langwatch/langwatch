/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpSubsystemProbeChannel } from "../http.subsystem-probe.channel.ts";

describe("HttpSubsystemProbeChannel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("strips a trailing slash from the public base URL for POST and GET canaries", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const channel = HttpSubsystemProbeChannel.create({
      publicBaseUrl: "https://app.langwatch.test/",
    });

    await channel.post({ path: "/api/collector", headers: {}, body: "{}", signal: undefined });
    await channel.get({ path: "/api/traces/abc", headers: {}, signal: undefined });

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      "https://app.langwatch.test/api/collector",
      "https://app.langwatch.test/api/traces/abc",
    ]);
  });

  it("leaves a slash-free public base URL unchanged", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const channel = HttpSubsystemProbeChannel.create({
      publicBaseUrl: "https://app.langwatch.test",
    });

    await channel.post({ path: "/api/collector", headers: {}, body: "{}", signal: undefined });
    await channel.get({ path: "/api/traces/abc", headers: {}, signal: undefined });

    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
      "https://app.langwatch.test/api/collector",
      "https://app.langwatch.test/api/traces/abc",
    ]);
  });
});
