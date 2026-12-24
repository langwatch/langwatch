import { describe, expect, it } from "vitest";

import {
  extractShellCommand,
  type LangyToolFrame,
  normalizeToolFrame,
} from "../langy-cli-envelope.rules.ts";

const bashFrame = (overrides: Partial<LangyToolFrame>): LangyToolFrame => ({
  id: "call_1",
  name: "bash",
  phase: "start",
  ...overrides,
});

describe("the CLI envelope rules", () => {
  describe("given a bash frame running the LangWatch CLI", () => {
    it("re-types the start frame as the capability it invoked", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          input: { command: "langwatch trace search --format json" },
        }),
      });

      expect(frame.name).toBe("langwatch.trace.search");
      expect(frame.id).toBe("call_1");
      expect(frame.input).toEqual({
        command: "langwatch trace search --format json",
      });
    });

    it("re-types the end frame and reduces its output to the JSON document", () => {
      const stdout = [
        "⠋ Searching traces...",
        '{"traces":[{"trace_id":"trace_1"}],"pagination":{"totalHits":1}}',
        "Use langwatch trace get <traceId> to view full details",
      ].join("\n");

      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace search -f json" },
          output: stdout,
        }),
      });

      expect(frame.name).toBe("langwatch.trace.search");
      expect(JSON.parse(frame.output!)).toEqual({
        kind: "card",
        card: "traces",
        payload: {
          traces: [{ trace_id: "trace_1" }],
          pagination: { totalHits: 1 },
        },
      });
      expect(frame.result).toMatchObject({ kind: "card", card: "traces" });
    });

    it("computes the result digest on a successful end frame", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: {
            command: 'langwatch trace search -q "refund policy" --limit 2 --format json',
          },
          output:
            '{"traces":[{"trace_id":"trace_1"},{"trace_id":"trace_2"}],"pagination":{"totalHits":34}}',
        }),
      });

      expect(frame.digest).toEqual({
        resource: "trace",
        verb: "search",
        strategy: "id-ref",
        ids: ["trace_1", "trace_2"],
        counts: { returned: 2, total: 34 },
        query: { q: "refund policy", limit: "2", format: "json" },
      });
    });

    it("accepts a worker-emitted typed result without reparsing stdout", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace search --format json" },
          output: "noisy worker stdout",
          result: {
            kind: "card",
            card: "traces",
            payload: { traces: [], pagination: { totalHits: 0 } },
          },
        }),
      });

      expect(frame.result).toMatchObject({ kind: "card", card: "traces" });
      expect(JSON.parse(frame.output!)).toEqual(frame.result);
    });

    it("computes no digest on a start frame — the result does not exist yet", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          input: { command: "langwatch trace search --format json" },
        }),
      });
      expect(frame.digest).toBeUndefined();
    });

    it("reads a command passed as a bare string input", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({ input: "langwatch dataset list --format json" }),
      });

      expect(frame.name).toBe("langwatch.dataset.list");
    });

    it("re-types the other shell-tool spellings too", () => {
      for (const name of ["shell", "execute", "Bash"]) {
        const frame = normalizeToolFrame({
          frame: bashFrame({
            name,
            input: { command: "langwatch monitor list" },
          }),
        });
        expect(frame.name).toBe("langwatch.monitor.list");
      }
    });

    it("re-types a call run in the shared folder and keeps its local marker", () => {
      const local = bashFrame({
        name: "local_bash",
        local: true,
        input: { command: "langwatch scenario create Checkout --format json" },
      });

      expect(extractShellCommand(local)).toBe("langwatch scenario create Checkout --format json");
      const frame = normalizeToolFrame({ frame: local });
      expect(frame.name).toBe("langwatch.scenario.create");
      expect(frame.local).toBe(true);
    });
  });

  describe("given a CLI frame whose output holds no JSON document", () => {
    /** @scenario "Output with no JSON in it is recorded as it came" */
    it("keeps the raw output and still re-types the frame", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace search" },
          output: "Trace ID   Input\ntrace_1    hi",
        }),
      });

      expect(frame.name).toBe("langwatch.trace.search");
      expect(frame.result).toEqual({
        kind: "text",
        text: "Trace ID   Input\ntrace_1    hi",
      });
      expect(JSON.parse(frame.output!)).toEqual(frame.result);
    });

    it("still records a text-tier digest so the card knows what ran", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace search" },
          output: "Trace ID   Input\ntrace_1    hi",
        }),
      });
      expect(frame.digest).toEqual({
        resource: "trace",
        verb: "search",
        strategy: "text",
      });
    });
  });

  describe("given a CLI frame with a JSON document for the wrong capability", () => {
    it("does not promote it to a typed analytics result", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch analytics query --format json" },
          output: '{"value":"a previous tool output"}',
        }),
      });

      expect(frame.name).toBe("langwatch.analytics.query");
      expect(frame.result).toEqual({
        kind: "json",
        payload: { value: "a previous tool output" },
      });
      expect(JSON.parse(frame.output!)).toEqual(frame.result);
    });
  });

  describe("given a CLI frame that errored", () => {
    /** @scenario "A failed CLI call keeps its error text" */
    /** @scenario "A failure with no explanation keeps the summary line" */
    it("keeps the error text the CLI printed", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace get missing" },
          output: "✖ Failed to fetch trace: not found",
          isError: true,
        }),
      });

      expect(frame.name).toBe("langwatch.trace.get");
      expect(frame.output).toBe("✖ Failed to fetch trace: not found");
      expect(frame.isError).toBe(true);
    });

    /** @scenario "A command that fails outright still keeps its explanation" */
    it("keeps the failure document when the CLI printed one before exiting", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch scenario create Support --format json" },
          output: JSON.stringify({
            ok: false,
            error: {
              code: "api_key_permission_denied",
              message: "denied",
              httpStatus: 403,
              meta: { permission: "scenarios:create" },
              isHandled: true,
            },
          }),
          isError: true,
        }),
      });

      expect(JSON.parse(frame.output!)).toMatchObject({
        ok: false,
        error: {
          code: "api_key_permission_denied",
          meta: { permission: "scenarios:create" },
        },
      });
    });

    it("computes no digest — there is no result to reference", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch trace get missing" },
          output: "✖ Failed to fetch trace: not found",
          isError: true,
        }),
      });
      expect(frame.digest).toBeUndefined();
    });
  });

  // The CLI writes `{ok:false, error:{…}}` on stdout and exits cleanly, so the
  // worker never marks the frame as failed. Reducing that document to its
  // sentence threw away the code, the meta and the remediation the card needs.
  describe("given a CLI frame reporting its own failure document", () => {
    const failure = JSON.stringify({
      ok: false,
      error: {
        code: "api_key_permission_denied",
        message: "API Key does not grant required permission: scenarios:manage",
        httpStatus: 403,
        meta: { permission: "scenarios:manage" },
        isHandled: true,
        suggestions: ["Ask an admin to raise your role"],
        docUrl: "https://docs.langwatch.ai/api-reference/api-keys",
      },
    });

    it("marks the frame as failed", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch scenario create Support --format json" },
          output: failure,
        }),
      });
      expect(frame.isError).toBe(true);
    });

    /** @scenario "A failure the CLI reported keeps everything it reported" */
    it("keeps everything the platform reported about the failure", () => {
      const frame = normalizeToolFrame({
        frame: bashFrame({
          phase: "end",
          input: { command: "langwatch scenario create Support --format json" },
          output: failure,
        }),
      });

      expect(JSON.parse(frame.output!)).toMatchObject({
        ok: false,
        error: {
          code: "api_key_permission_denied",
          httpStatus: 403,
          meta: { permission: "scenarios:manage" },
          suggestions: ["Ask an admin to raise your role"],
          docUrl: "https://docs.langwatch.ai/api-reference/api-keys",
        },
      });
    });
  });

  describe("given a shell frame that is not a LangWatch CLI call", () => {
    /** @scenario "A shell command that is not a LangWatch CLI call is left alone" */
    it("passes a plain shell command through untouched", () => {
      const original = bashFrame({ input: { command: "pnpm test:unit" } });
      expect(normalizeToolFrame({ frame: original })).toBe(original);
    });

    it("passes a bash frame carrying no command through untouched", () => {
      const original = bashFrame({ input: { description: "run the tests" } });
      expect(normalizeToolFrame({ frame: original })).toBe(original);
    });
  });

  describe("given a CLI call wrapped in shell syntax", () => {
    const recordedAs = (command: string) =>
      normalizeToolFrame({ frame: bashFrame({ input: { command } }) }).name;

    /** @scenario "A CLI call wrapped in a directory change is still recognised" */
    it("records a call after a directory change as the capability it invoked", () => {
      expect(recordedAs("cd /work/repo && langwatch trace search --format json")).toBe(
        "langwatch.trace.search",
      );
    });

    /** @scenario "A CLI call piped into another program is still recognised" */
    it("records a call piped into another program as the capability it invoked", () => {
      expect(recordedAs("langwatch trace search --format json | jq '.traces'")).toBe(
        "langwatch.trace.search",
      );
    });

    /** @scenario "A CLI call with environment variables in front is still recognised" */
    it("records a call with environment variables in front as the capability it invoked", () => {
      expect(
        recordedAs(
          "LANGWATCH_ENDPOINT=http://localhost LANGWATCH_API_KEY=k langwatch trace search",
        ),
      ).toBe("langwatch.trace.search");
    });

    /** @scenario "A CLI invocation that names no resource and verb is left alone" */
    it("records a call naming no resource and verb as the plain shell command", () => {
      expect(recordedAs("langwatch --help")).toBe("bash");
      expect(recordedAs("langwatch")).toBe("bash");
    });
  });

  describe("given a frame from a tool that is not a shell", () => {
    it("passes a file-writing tool through even when its input mentions the CLI", () => {
      const original: LangyToolFrame = {
        id: "call_9",
        name: "write",
        phase: "start",
        input: { filePath: "run.sh", content: "langwatch trace search" },
      };
      expect(normalizeToolFrame({ frame: original })).toBe(original);
    });
  });
});

describe("given a bash frame that ran the CLI in a one-line loop", () => {
  it("keeps the call untyped with every document it printed", () => {
    const output = [
      '{"ok":false,"error":{"code":"x"}}',
      '{"currentPeriod":[],"previousPeriod":[]}',
    ].join("\n");
    const original = bashFrame({
      phase: "end",
      input: {
        command:
          "for d in 1 2; do langwatch analytics query --metric total-cost --format json; done",
      },
      output,
    });

    const frame = normalizeToolFrame({ frame: original });

    expect(frame.name).toBe("bash");
    expect(frame.output).toBe(output);
  });
});
