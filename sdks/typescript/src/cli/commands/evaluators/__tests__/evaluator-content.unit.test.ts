/**
 * The flags that change what an evaluator holds, and saving an old version again.
 * @see modules/evaluator/specs/evaluator-versioning.feature
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EvaluatorsApiError, EvaluatorsApiService } from "@/client-sdk/services/evaluators";

vi.mock("@/client-sdk/services/evaluators", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, EvaluatorsApiService: vi.fn() };
});

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({ apiKey: "test-key", source: "env" })),
}));

vi.mock("ora", () => ({
  default: () => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn(), fail: vi.fn() }),
}));

import { setOutputFormat } from "../../../utils/outputScope";
import { createEvaluatorCommand } from "../create";
import { getEvaluatorCommand } from "../get";
import { evaluatorRestoreCommand } from "../restore";
import { updateEvaluatorCommand } from "../update";

class ProcessExitError extends Error {}

const ASKS = {
  questions: [{ id: "tone", kind: "boolean", instructions: "Is the reply polite?" }],
  reasons: { options: [{ name: "rude", description: "It was rude" }], askWhen: "fail" },
};
const LATEST = {
  id: "evaluator_1",
  name: "Tone",
  slug: "tone",
  type: "evaluator",
  version: 3,
  labels: [{ label: "production", version: 3 }],
};

const service = {
  get: vi.fn(async (_id: string) => LATEST),
  restoreVersion: vi.fn(async (_id: string, restoredVersion: number, _body: object) => ({
    saved: true,
    restoredVersion,
    evaluator: { ...LATEST, version: 4 },
  })),
  getAll: vi.fn(async () => []),
  create: vi.fn(async (body: object) => ({ ...LATEST, ...body })),
  update: vi.fn(async (_id: string, _body: object) => ({ ...LATEST, version: 4 })),
};

/** What a refused command wrote for people to read. */
const refused = () =>
  vi
    .mocked(console.error)
    .mock.calls.map((call) => String(call[0]))
    .join("\n");

const printed = () =>
  vi
    .mocked(console.log)
    .mock.calls.map((call) => String(call[0]))
    .join("\n");

/** The error a command refused with `-o json` printed, and what it wrote for people. */
const refusedAsJson = async (command: () => Promise<unknown>) => {
  vi.mocked(console.log).mockClear();
  vi.mocked(console.error).mockClear();
  setOutputFormat("json");
  try {
    await expect(command()).rejects.toThrow(ProcessExitError);
  } finally {
    setOutputFormat("text");
  }
  return { ...JSON.parse(printed()), text: refused() };
};

beforeEach(() => {
  vi.clearAllMocks();
  service.get.mockImplementation(async () => LATEST);
  vi.mocked(EvaluatorsApiService).mockImplementation(function () {
    return service as unknown as EvaluatorsApiService;
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => vi.restoreAllMocks());

describe("evaluatorRestoreCommand()", () => {
  /** @scenario "The CLI saves an older evaluator version again" */
  it("asks the platform for the whole old version and says it was saved", async () => {
    const restored = await evaluatorRestoreCommand("tone", "1", { commitMessage: "Back" });

    expect(service.restoreVersion).toHaveBeenCalledWith("evaluator_1", 1, {
      commitMessage: "Back",
    });
    expect(service.update).not.toHaveBeenCalled();
    expect(restored.data).toMatchObject({ saved: true, evaluator: { version: 4 } });
    restored.table();
    expect(printed()).toContain("v1 is saved as v4");
    expect(printed()).toContain("langwatch evaluator deploy evaluator_1 production");
  });

  /** @scenario "The CLI saves an older evaluator version again" */
  it("refuses a version that is not a number before any request", async () => {
    await expect(evaluatorRestoreCommand("tone", "latest")).rejects.toThrow(ProcessExitError);

    expect(service.get).not.toHaveBeenCalled();
  });

  /** @scenario "A client says when a restore saved nothing" */
  it("says the evaluator already is that version", async () => {
    service.restoreVersion.mockResolvedValueOnce({
      saved: false,
      restoredVersion: 3,
      evaluator: LATEST,
    });

    const restored = await evaluatorRestoreCommand("tone", "3");

    restored.table();
    expect(printed()).toContain("already the same as v3, so nothing was saved");
    expect(printed()).not.toContain("now the latest");
  });

  /** @scenario "A client stops when the server restored another version" */
  it("fails and names both versions when another one was restored", async () => {
    service.restoreVersion.mockResolvedValueOnce({
      saved: true,
      restoredVersion: 3,
      evaluator: LATEST,
    });

    const { error, text } = await refusedAsJson(() => evaluatorRestoreCommand("tone", "1"));

    expect(error).toMatchObject({ code: "validation_error", meta: { fields: ["version"] } });
    expect(text).toMatch(/Asked for v1, but LangWatch restored v3/);
  });

  /** @scenario "A client stops when the server restored another version" */
  it("names an older LangWatch without the restore, and keeps the platform's own refusals", async () => {
    const missing = new EvaluatorsApiError("Not found", "restore", undefined, 404);
    service.restoreVersion.mockRejectedValueOnce(missing);
    const { error, text } = await refusedAsJson(() => evaluatorRestoreCommand("tone", "1"));
    expect(error).toMatchObject({ code: "validation_error", meta: { fields: ["version"] } });
    expect(text).toContain("cannot restore evaluator versions yet, so nothing was saved");

    const unknown = Object.assign(new Error("No version 9"), {
      isLangWatchHandledError: true,
      code: "evaluator_version_not_found",
      httpStatus: 404,
    });
    service.restoreVersion.mockRejectedValueOnce(unknown);
    await expect(evaluatorRestoreCommand("tone", "9")).rejects.toBe(unknown);
  });
});

describe("the evaluator a create and a get print", () => {
  /** @scenario "The CLI shows an evaluator's id and extra questions" */
  it("prints the id with the next command, and the extra questions", async () => {
    const created = await createEvaluatorCommand("Tone", { type: "langevals/llm_boolean" });
    created?.table();
    expect(printed()).toContain("langwatch monitor create Tone --evaluator-id evaluator_1");
    const quoted = await createEvaluatorCommand('Judge "tone"', { type: "langevals/llm_boolean" });
    quoted?.table();
    expect(printed()).toContain(`monitor create 'Judge "tone"' --evaluator-id evaluator_1`);

    const row = { ...LATEST, decisionAsks: ASKS, fields: [], outputFields: [] };
    service.get.mockResolvedValueOnce(row as never);
    const read = await getEvaluatorCommand("tone");
    read?.table();
    expect(printed()).toContain("tone (boolean): Is the reply polite?");
    expect(printed()).toContain("rude");
  });
});

describe("--decision-asks", () => {
  /** @scenario "The CLI sets the extra questions of a decision model judge" */
  it("sends them on a create and an update, and clears them with none", async () => {
    const decisionAsks = JSON.stringify(ASKS);

    await createEvaluatorCommand("Tone", { type: "langevals/llm_boolean", decisionAsks });
    await updateEvaluatorCommand("tone", { decisionAsks });
    await updateEvaluatorCommand("tone", { decisionAsks: "none" });

    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ decisionAsks: ASKS }));
    expect(service.update.mock.calls.map(([, body]) => body)).toEqual([
      { decisionAsks: ASKS },
      { decisionAsks: null },
    ]);
  });
});

describe("a code evaluator's update", () => {
  /** @scenario "The CLI changes the program of a code evaluator" */
  it("sends only the program or the inputs", async () => {
    service.get.mockResolvedValue({ ...LATEST, type: "code" });
    const code = join(mkdtempSync(join(tmpdir(), "lw-code-update-")), "check.py");
    writeFileSync(code, "class Code: ...");

    await updateEvaluatorCommand("tone", { code });
    await updateEvaluatorCommand("tone", { input: ["output"] });

    expect(service.update.mock.calls.map(([, body]) => body)).toEqual([
      { config: { code: "class Code: ..." } },
      { config: { inputs: [{ identifier: "output", type: "str" }] } },
    ]);
  });

  /** @scenario "The CLI refuses a flag of another kind of evaluator" */
  it.each([
    ["evaluator", { input: ["output"] }, "--settings"],
    ["workflow", { input: ["output"] }, "workflow"],
    ["code", { settings: "{}" }, "--code"],
  ])("refuses a flag that a %s evaluator does not read", async (type, flags, named) => {
    service.get.mockResolvedValue({ ...LATEST, type });

    const { error, text } = await refusedAsJson(() => updateEvaluatorCommand("tone", flags));

    expect(service.update).not.toHaveBeenCalled();
    expect(error).toMatchObject({
      code: "validation_error",
      meta: { fields: expect.arrayContaining(Object.keys(flags)) },
    });
    expect(text).toContain(named);
  });
});

describe("--workflow-id", () => {
  /** @scenario "The CLI creates an evaluator that runs a workflow" */
  it("creates it around the workflow and refuses another kind's flags", async () => {
    await createEvaluatorCommand("Flow", { workflowId: "workflow_1" });

    expect(service.create).toHaveBeenCalledWith({
      name: "Flow",
      type: "workflow",
      config: {},
      workflowId: "workflow_1",
    });
    await expect(
      createEvaluatorCommand("Flow", { workflowId: "workflow_1", settings: "{}" }),
    ).rejects.toThrow(ProcessExitError);
    expect(service.create).toHaveBeenCalledTimes(1);
  });
});
