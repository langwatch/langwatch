/**
 * What a run's judge sends of a long trace, from the job to the request: LangWatch Judge (preview)
 * gets the contents, another judge model gets the scenario SDK's span list and its reading tools.
 * @vitest-environment node
 * @see modules/scenario/specs/judge-preview.feature
 */

import { createServer, type Server } from "node:http";

import { createLogger } from "@langwatch/observability";
import * as ScenarioRunner from "@langwatch/scenario";
import {
  ChildProcessJobDataSchema,
  isJudgePreviewValueCut,
  JUDGE_PREVIEW_LITELLM_MODEL,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioHttp } from "../channels/http/http.serialized-http-agent.channel.ts";
import { executeScenarioChild } from "../services/scenario-child-execution.service.ts";

vi.mock("@langwatch/scenario", async (importOriginal) => ({
  ...(await importOriginal<typeof ScenarioRunner>()),
  run: vi.fn(),
}));

/** The endpoint's own body limit (judge-preview.rest.ts). */
const ENDPOINT_MAX_BYTES = 16 * 1024 * 1024;
const TOOL_ARGUMENT = "return-label-for-order-4471";
const TOOL_RESULT = "label-sent-to-the-old-address";

interface SentRequest {
  bytes: number;
  text: string;
  tools: string[];
}

const sent: SentRequest[] = [];
let engine: Server;
let engineUrl = "";

/** Stands in for the engine proxy: keeps the request, and refuses it so the judge stops there. */
beforeAll(async () => {
  engine = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks);
      const body = JSON.parse(raw.toString("utf8")) as {
        messages: { content: unknown }[];
        tools: { function: { name: string } }[];
      };
      sent.push({
        bytes: raw.length,
        text: body.messages.map(({ content }) => JSON.stringify(content)).join("\n"),
        tools: body.tools.map((tool) => tool.function.name),
      });
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "stop here" } }));
    });
  });
  await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
  const address = engine.address();
  engineUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

const tracing = new TracerProvider({ spanProcessors: [ScenarioRunner.judgeSpanCollector] });

afterAll(async () => {
  await tracing.shutdown();
  await new Promise<void>((resolve) => engine.close(() => resolve()));
});

/** What came before the tool call: `values` other answers of `bytesEach`. */
interface Filler {
  values: number;
  bytesEach: number;
}

/** One agent turn on the judge's thread: a tool call between two halves of the filler spans. */
function recordTurn({ threadId, filler }: { threadId: string; filler: Filler }): void {
  const tracer = tracing.getTracer("agent");
  const attributes = { "langwatch.thread.id": threadId };
  const searchTo = (from: number, to: number) => {
    for (let value = from; value < to; value++) {
      const lines = Array.from({ length: Math.ceil(filler.bytesEach / 50) }, (_, line) =>
        `handbook ${value} line ${line} on returns`.padEnd(49, "."),
      );
      const result = { ...attributes, "gen_ai.tool.call.result": lines.join("\n") };
      tracer.startSpan("execute_tool search", { attributes: result }).end();
    }
  };
  const half = Math.ceil(filler.values / 2);
  searchTo(0, half);
  tracer
    .startSpan("execute_tool send_label", {
      attributes: {
        ...attributes,
        "gen_ai.tool.call.arguments": JSON.stringify({ label: TOOL_ARGUMENT }),
        "gen_ai.tool.call.result": JSON.stringify({ status: TOOL_RESULT }),
      },
    })
    .end();
  searchTo(half, filler.values);
}

/** Runs a job up to the SDK's run, then asks the judge it built for its verdict. */
async function verdictRequestOf({
  judgeModel,
  filler,
}: {
  judgeModel: string;
  filler: Filler;
}): Promise<SentRequest> {
  const threadId = `thread-${judgeModel}-${filler.values}-${filler.bytesEach}`;
  recordTurn({ threadId, filler });
  const params = { model: judgeModel, api_key: "run-key", api_base: "https://judge.test/v1" };
  await executeScenarioChild({
    jobData: ChildProcessJobDataSchema.parse({
      context: { projectId: "proj_1", scenarioId: "scen_1", setId: "set_1", batchRunId: "batch_1" },
      scenario: {
        id: "scen_1",
        name: "Return label",
        situation: "A customer asks for a return label",
        criteria: ["The agent sends the label"],
        labels: [],
      },
      adapterData: {
        type: "http",
        agentId: "agent_1",
        url: "http://agent.test",
        method: "POST",
        headers: [],
      },
      modelParams: params,
      nlpServiceUrl: engineUrl,
      target: { type: "http", referenceId: "agent_1" },
    }),
    runtime: {
      langwatchEndpoint: "https://app.langwatch.test",
      langwatchApiKey: "sk-lw-run",
      verbose: false,
      logger: createLogger("test"),
      httpPort: createApiFixture<ScenarioHttp>({}, "httpPort"),
      voiceAgents: () => {
        throw new Error("no voice agent in this test");
      },
      endVoiceCall: async () => {},
    },
  });

  const scenarioConfig: ScenarioRunner.ScenarioConfig = {
    name: "Return label",
    description: "A customer asks for a return label",
    agents: [],
  };
  const agents = vi.mocked(ScenarioRunner.run).mock.calls.at(-1)?.[0].agents ?? [];
  const judge = agents.find(
    (agent): agent is ScenarioRunner.AgentAdapter =>
      "role" in agent && agent.role === ScenarioRunner.AgentRole.JUDGE,
  );
  if (!judge) throw new Error("the run has no judge");
  await Promise.resolve(
    judge.call({
      threadId,
      messages: [
        { role: "user", content: "send me a return label" },
        { role: "assistant", content: "Done, it is on its way" },
      ],
      newMessages: [],
      requestedRole: ScenarioRunner.AgentRole.JUDGE,
      judgmentRequest: {},
      scenarioConfig,
      scenarioState: new ScenarioRunner.ScenarioExecutionState(scenarioConfig),
    }),
  ).catch(() => undefined);
  const request = sent[0];
  if (!request) throw new Error("the judge sent nothing");
  return request;
}

describe("given a run whose trace digest is past the scenario SDK's limit", () => {
  beforeEach(() => {
    sent.length = 0;
    vi.mocked(ScenarioRunner.run)
      .mockReset()
      .mockResolvedValue({
        success: true,
      } as Awaited<ReturnType<typeof ScenarioRunner.run>>);
  });

  afterEach(() => {
    vi.mocked(ScenarioRunner.run).mockReset();
  });

  describe("when LangWatch Judge (preview) is asked for its verdict", () => {
    /** @scenario "LangWatch Judge (preview) is shown a long trace with its contents" */
    it("sends every span's contents and no tool to read the trace with", async () => {
      const request = await verdictRequestOf({
        judgeModel: JUDGE_PREVIEW_LITELLM_MODEL,
        filler: { values: 1, bytesEach: 60_000 },
      });

      expect(request.text).toContain(TOOL_ARGUMENT);
      expect(request.text).toContain(TOOL_RESULT);
      expect(isJudgePreviewValueCut(request.text)).toBe(false);
      expect(request.text).not.toContain("Only the span structure is shown");
      expect(request.tools).toEqual(["finish_test"]);
    });

    /** @scenario "A huge tool result gives up its middle, and no other span" */
    it("shortens the huge results alone, in words, and keeps the call between them", async () => {
      const request = await verdictRequestOf({
        judgeModel: JUDGE_PREVIEW_LITELLM_MODEL,
        filler: { values: 2, bytesEach: 3_000_000 },
      });

      expect(request.text).toContain(TOOL_ARGUMENT);
      expect(request.text).toContain(TOOL_RESULT);
      expect(isJudgePreviewValueCut(request.text)).toBe(true);
      expect(request.text).toContain("handbook 0 line 0 ");
      expect(request.text).toContain("handbook 1 line 59999 ");
      expect(request.text).not.toContain("handbook 1 line 30000 ");
      expect(request.text).not.toContain("Only the span structure is shown");
      // Under the judge's own budget at its densest, so nothing is cut a second time.
      expect(Buffer.byteLength(request.text)).toBeLessThan(128_000 * 2);
    });

    /** @scenario "A trace past what the endpoint takes is shown as its structure, and says so" */
    it("falls back to the structure, in words, past what the endpoint takes", async () => {
      const request = await verdictRequestOf({
        judgeModel: JUDGE_PREVIEW_LITELLM_MODEL,
        filler: { values: 10_000, bytesEach: 500 },
      });

      expect(request.bytes).toBeLessThan(ENDPOINT_MAX_BYTES);
      expect(request.text).toContain("Only the span structure is shown");
    });
  });

  describe("when a provider's model is asked for its verdict", () => {
    /** @scenario "Every other judge model keeps the scenario SDK's own digest limit" */
    it("sends the span structure and the tools to read the rest, as before", async () => {
      const request = await verdictRequestOf({
        judgeModel: "openai/gpt-5-mini",
        filler: { values: 1, bytesEach: 60_000 },
      });

      expect(request.text).toContain("Only the span structure is shown");
      expect(request.text).not.toContain(TOOL_RESULT);
      expect(request.tools).toEqual(
        expect.arrayContaining(["expand_trace", "grep_trace", "finish_test"]),
      );
    });
  });
});
