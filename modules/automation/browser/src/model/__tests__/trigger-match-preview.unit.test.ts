import { describe, expect, it } from "vitest";

import { slackPayloadText } from "../slack-payload-text.ts";
import { clippedText, matchedTracesFilter, messageMatchesOf } from "../trigger-match-preview.ts";

const trace = (traceId: string, input: string) => ({ traceId, timestamp: 1, input });

describe("trigger match preview", () => {
  it("names each id in the filter and leaves out one the filter would misread", () => {
    expect(matchedTracesFilter(["a", 'b" OR trace:*', "c"])).toBe('trace:"a" OR trace:"c"');
    expect(matchedTracesFilter(['"'])).toBe("");
  });

  it("cuts text without leaving half an emoji", () => {
    expect(clippedText({ text: " short ", max: 10 })).toBe("short");
    expect(clippedText({ text: "abc😀def", max: 7 })).toBe("abc...");
  });

  it("keeps a grouped message's text inside one budget", () => {
    const traces = ["1", "2", "3", "4", "5"].map((id) => trace(id, "x".repeat(900)));

    const grouped = messageMatchesOf({ traces, cadence: "hourly_digest" });

    expect(grouped.map((match) => match.input.length)).toEqual([100, 100, 100, 100, 100]);
    expect(messageMatchesOf({ traces, cadence: "immediate" })[0]?.input).toHaveLength(500);
  });
});

describe("a Slack payload as text", () => {
  it("reads headers, sections, fields, contexts and buttons in order", () => {
    const text = slackPayloadText({
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Refunds" } },
        { type: "divider" },
        { type: "section", text: { type: "mrkdwn", text: "Hi" }, fields: [{ text: "Cost" }] },
        { type: "context", elements: [{ text: "one" }, { text: "two" }] },
        { type: "actions", elements: [{ text: { text: "Open" }, url: "https://acme.com" }] },
      ],
    });

    expect(text).toBe("*Refunds*\n\nHi\nCost\n\none · two\n\n<https://acme.com|Open>");
    expect(slackPayloadText({ text: "plain" })).toBe("plain");
  });
});
