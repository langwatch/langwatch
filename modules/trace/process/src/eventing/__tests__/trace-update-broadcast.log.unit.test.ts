/** @see modules/trace/specs/trace-tenant-broadcast-worker-composition.feature */
import type * as observabilityModule from "@langwatch/observability";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTraceUpdateBroadcastHandler } from "../trace-update-broadcast.subscriber.ts";
import {
  createContext,
  createFoldState,
  createOtlpSpan,
  createSpanReceivedEvent,
} from "./trace-subscriber.fixtures.ts";

/** The application's logger with its filter, at the level production writes. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "info" }) };
});

const MARKER = "zq7marka";
const CHANNEL = "broadcast:trace_updated";
/** Redis's own sentence for a command its access rules hide; it repeats the arguments. */
const UNKNOWN = "ERR unknown command 'publish', with args beginning with:";

describe("a trace update that cannot be published", () => {
  afterEach(() => vi.restoreAllMocks());

  /** @scenario "The log of a failed publish does not hold the message" */
  it("logs the command and its channel, never the message", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const refused = Object.assign(new Error(`${UNKNOWN} '${CHANNEL}' '${MARKER}'`), {
      name: "ReplyError",
      command: { name: "publish", args: [CHANNEL, MARKER] },
    });
    const handler = createTraceUpdateBroadcastHandler({
      broadcast: { publishProjectEvent: () => Promise.reject(refused) },
    });

    await handler(createSpanReceivedEvent(createOtlpSpan()), createContext(createFoldState()));
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");

    expect(line).toContain("Failed to broadcast trace update");
    expect(line).toContain(CHANNEL);
    expect(line).not.toContain(MARKER);
  });
});
