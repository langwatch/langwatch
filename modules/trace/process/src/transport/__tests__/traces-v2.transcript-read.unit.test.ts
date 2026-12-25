/**
 * The protections-parameterized transcript read shared by the tRPC
 * procedure and the REST route. Span/log stores are mocked; the visibility
 * gate and transcript derivation run for real, pinning the actual document.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { TraceTranscriptReadService } from "../../features/read/services/trace-transcript-read.service.ts";
import { openProtections } from "../../repositories/clickhouse/__tests__/open-protections.ts";
import {
  createTranscriptApp,
  createTranscriptReadPorts,
} from "./support/transcript-read.support.ts";

const PROJECT_ID = "project_test";
const TRACE_ID = "a3c6656cf433e97549f654034be02955";
const traceTranscriptReadService = TraceTranscriptReadService.create();

const { app, getSpansByTraceId, getSpansWithTotalByTraceId, getLogsByTraceId } =
  createTranscriptApp();
const ports = createTranscriptReadPorts();

function claudeLogRow(attributes: Record<string, string>, timeUnixMs: number) {
  return {
    traceId: TRACE_ID,
    spanId: "77bb432be48046f6",
    timeUnixMs,
    body: attributes["event.name"] ?? "",
    attributes,
    resourceAttributes: { "service.name": "claude-code" },
    scopeName: "com.anthropic.claude_code.events",
    scopeVersion: null,
  };
}

describe("readCodingAgentTranscript", () => {
  beforeEach(() => {
    getSpansByTraceId.mockReset();
    getLogsByTraceId.mockReset();
    getSpansByTraceId.mockResolvedValue([]);
  });

  describe("given a coding-agent trace with stored log records", () => {
    /** @scenario "transcript endpoint returns the derived transcript for a coding-agent trace" */
    it("returns the derived transcript the terminal view derives", async () => {
      getLogsByTraceId.mockResolvedValue([
        claudeLogRow(
          {
            "event.name": "claude_code.user_prompt",
            prompt: "summarise the repo",
            "session.id": "session-123",
          },
          100,
        ),
        claudeLogRow(
          {
            "event.name": "claude_code.assistant_response",
            response: "Here is the summary.",
          },
          300,
        ),
      ]);

      const transcript = await traceTranscriptReadService.readCodingAgentTranscript({
        reads: app,
        ports,
        authorization: ownProof({ projectId: PROJECT_ID }),
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections: openProtections,
      });

      expect(transcript.agent).toBe("claude_code");
      expect(transcript.sessionId).toBe("session-123");
      const kinds = transcript.entries.map((entry) => entry.kind);
      expect(kinds).toContain("user_prompt");
      const prompt = transcript.entries.find((entry) => entry.kind === "user_prompt");
      expect(prompt && "text" in prompt ? prompt.text : null).toBe("summarise the repo");
    });
  });

  describe("given a trace without coding-agent content", () => {
    /** @scenario "transcript endpoint answers empty for a trace without coding-agent content" */
    it("answers an empty transcript rather than an error", async () => {
      getLogsByTraceId.mockResolvedValue([
        {
          spanId: "aaaa432be48046f6",
          timeUnixMs: 100,
          body: "GET /users",
          attributes: { "http.method": "GET" },
          resourceAttributes: { "service.name": "my-app" },
          scopeName: "my-app-logger",
          scopeVersion: null,
        },
      ]);

      const transcript = await traceTranscriptReadService.readCodingAgentTranscript({
        reads: app,
        ports,
        authorization: ownProof({ projectId: PROJECT_ID }),
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections: openProtections,
      });

      expect(transcript.entries).toEqual([]);
      expect(transcript.totals.modelCalls).toBe(0);
    });
  });

  describe("given a trace whose span read was cut at its ceiling", () => {
    /** @scenario "The transcript API says when its spans were cut" */
    it("adds the truncation field naming the spans read and the trace's total", async () => {
      getLogsByTraceId.mockResolvedValue([]);
      getSpansWithTotalByTraceId.mockResolvedValueOnce({
        spans: [],
        total: 4000,
        totalOwnerProjectIds: [],
      });

      const transcript = await traceTranscriptReadService.readCodingAgentTranscript({
        reads: app,
        ports,
        authorization: ownProof({ projectId: PROJECT_ID }),
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections: openProtections,
      });

      expect(transcript.truncation).toEqual({ shownSpanCount: 0, totalSpanCount: 4000 });
    });
  });

  describe("given a trace whose span read held every span", () => {
    /** @scenario "The transcript API says when its spans were cut" */
    it("answers without the truncation field, exactly as before", async () => {
      getLogsByTraceId.mockResolvedValue([]);

      const transcript = await traceTranscriptReadService.readCodingAgentTranscript({
        reads: app,
        ports,
        authorization: ownProof({ projectId: PROJECT_ID }),
        projectId: PROJECT_ID,
        traceId: TRACE_ID,
        protections: openProtections,
      });

      expect(transcript).not.toHaveProperty("truncation");
    });
  });
});
