/** @see modules/gateway/specs/gateway-realtime-session-metering.feature */
import { describe, expect, it } from "vitest";

import {
  isEmptyRealtimeUsage,
  realtimeReportSpendRecordId,
  remainingRealtimeUsage,
  sanitiseRealtimeReportKey,
  sumRealtimeUsage,
} from "../gateway-realtime-session-metering.rules.ts";
import { EMPTY_SPEND_USAGE } from "../gateway-spend-projection.rules.ts";

describe("a realtime report key", () => {
  /** @scenario "A report key is reduced to the characters a spend record id may carry" */
  it("keeps letters, digits, underscore and hyphen and is cut at 128 characters", () => {
    expect(sanitiseRealtimeReportKey({ reportKey: "resp_1.a/b c-2" })).toBe("resp_1abc-2");
    expect(sanitiseRealtimeReportKey({ reportKey: "x".repeat(300) })).toHaveLength(128);
  });

  it("answers an empty key when no character can be kept", () => {
    expect(sanitiseRealtimeReportKey({ reportKey: "../.." })).toBe("");
  });

  it("joins the session and the key into the spend record id", () => {
    expect(realtimeReportSpendRecordId({ sessionId: "sess-1", reportKey: "resp_1" })).toBe(
      "sess-1.resp_1",
    );
  });
});

describe("summing and subtracting usage", () => {
  it("adds every quantity across reports", () => {
    const total = sumRealtimeUsage({
      usages: [
        { input_tokens: 10, input_audio_tokens: 100 },
        { input_tokens: 5, output_audio_tokens: 40, audio_ms: 2000 },
      ],
    });

    expect(total).toEqual({
      ...EMPTY_SPEND_USAGE,
      input_tokens: 15,
      input_audio_tokens: 100,
      output_audio_tokens: 40,
      audio_ms: 2000,
    });
  });

  it("leaves what the reports did not record, never below zero", () => {
    const remainder = remainingRealtimeUsage({
      total: { input_tokens: 100, output_tokens: 20 },
      reported: { ...EMPTY_SPEND_USAGE, input_tokens: 60, output_tokens: 50 },
    });

    expect(remainder).toEqual({ ...EMPTY_SPEND_USAGE, input_tokens: 40, output_tokens: 0 });
  });

  it("tells a usage that measured nothing from one that measured something", () => {
    expect(isEmptyRealtimeUsage({ usage: {} })).toBe(true);
    expect(isEmptyRealtimeUsage({ usage: { audio_ms: 1 } })).toBe(false);
  });
});
