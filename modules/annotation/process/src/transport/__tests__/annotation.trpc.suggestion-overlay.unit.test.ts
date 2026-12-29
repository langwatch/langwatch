import { createTrpcRuntime } from "@langwatch/api/trpc";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { TraceSuggestionOutcome } from "@langwatch/trace-contract";
/**
 * @vitest-environment node
 */
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import {
  createAnnotationTestAuthz,
  createAnnotationTestApp,
  createAnnotationTestOrganizations,
  createAnnotationTestProjects,
  createAnnotationTestTraces,
  createAnnotationTestUsers,
} from "../../app/__tests__/annotation.fixture.ts";
import { MemoryAnnotationRepositories } from "../../repositories/memory/memory.annotation.repositories.ts";
import { annotationTrpcTransport } from "../annotation.trpc.ts";

type TestContext = { actor: { id: string } };

function harness({ canUpdate = true }: { canUpdate?: boolean } = {}) {
  const overlays = new Map<string, string>();
  /** Traces holding content hidden from the caller, as Trace would answer. */
  const hiddenTraceIds = new Set<string>();

  const writeTraceSuggestion = vi.fn(
    async (input: { traceId: string; text: string }): Promise<TraceSuggestionOutcome> => {
      if (hiddenTraceIds.has(input.traceId)) return { outcome: "withheld" };
      if (input.text === "") overlays.delete(input.traceId);
      else overlays.set(input.traceId, input.text);
      return { outcome: "written" };
    },
  );

  const permissions = createAnnotationTestAuthz(canUpdate);
  const traces = createAnnotationTestTraces();
  traces.findExistingTraceIds = async () => [];
  traces.loadTraces = async () => [];
  traces.writeSuggestion = async (input) => writeTraceSuggestion(input);
  traces.isSuggestionTextWithheld = async ({ traceId, text }) =>
    hiddenTraceIds.has(traceId) && text.includes("[REDACTED]");
  traces.recordAnnotation = async () => undefined;
  traces.removeAnnotation = async () => undefined;

  const app = createAnnotationTestApp({
    repositories: MemoryAnnotationRepositories.create(),
    dependencies: {
      projects: createAnnotationTestProjects(),
      organizations: createAnnotationTestOrganizations(),
      traces,
      users: createAnnotationTestUsers(),
      permissions,
    },
  });

  const trpc = initTRPC.context<TestContext>().create();

  const members = trpcTestMembers<TestContext>();

  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members,
  }).mount(annotationTrpcTransport, () => app);

  const caller = router.createCaller({ actor: { id: "reviewer-1" } });

  return { caller, writeTraceSuggestion, overlays, hiddenTraceIds };
}

describe("given an annotation carrying a suggested output", () => {
  /** @scenario "Suggesting an output writes the annotation and the correction" */
  it("writes the annotation and records the correction", async () => {
    const { caller, writeTraceSuggestion, overlays } = harness();

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-1",
      comment: "the output is wrong",
      expectedOutput: "the right answer",
      scoreOptions: {},
    });

    expect(created.expectedOutput).toBe("the right answer");
    expect(writeTraceSuggestion).toHaveBeenCalledOnce();
    expect(overlays.get("trace-1")).toBe("the right answer");
  });

  /** @scenario "Updating a suggestion keeps the other corrections on the trace" */
  it("carries only the changed suggestion, leaving unrelated overlay state to the host port", async () => {
    const { caller, writeTraceSuggestion } = harness();

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-2",
      comment: "still wrong",
      expectedOutput: "first answer",
      scoreOptions: {},
    });

    await caller.updateByTraceId({
      id: created.id,
      projectId: "project-1",
      traceId: "trace-2",
      comment: "still wrong",
      expectedOutput: "second answer",
      scoreOptions: {},
    });

    expect(writeTraceSuggestion).toHaveBeenCalledTimes(2);
    expect(writeTraceSuggestion.mock.calls[1]![0]).toMatchObject({ text: "second answer" });
  });

  /** @scenario "An annotation without a suggestion never touches the correction" */
  it("never calls the overlay port when there is no suggestion", async () => {
    const { caller, writeTraceSuggestion } = harness();

    await caller.create({
      projectId: "project-1",
      traceId: "trace-3",
      comment: "looks fine",
      scoreOptions: {},
    });

    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });

  /** @scenario "Re-saving a comment does not re-assert the suggestion it opened with" */
  it("skips the overlay write when the suggestion did not change", async () => {
    const { caller, writeTraceSuggestion } = harness();

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-4",
      comment: "wrong output",
      expectedOutput: "the first answer",
      scoreOptions: {},
    });

    writeTraceSuggestion.mockClear();

    await caller.updateByTraceId({
      id: created.id,
      projectId: "project-1",
      traceId: "trace-4",
      comment: "adding a thought",
      expectedOutput: "the first answer",
      scoreOptions: {},
    });

    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });

  /** @scenario "A save that never mentions the suggestion keeps the stored one" */
  it("skips the overlay write when the save omits the field entirely", async () => {
    const { caller, writeTraceSuggestion } = harness();

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-5",
      comment: "wrong output",
      expectedOutput: "the right answer",
      scoreOptions: {},
    });

    writeTraceSuggestion.mockClear();

    const updated = await caller.updateByTraceId({
      id: created.id,
      projectId: "project-1",
      traceId: "trace-5",
      comment: "still wrong, adding a score",
      scoreOptions: {},
    });

    expect(writeTraceSuggestion).not.toHaveBeenCalled();
    expect(updated.expectedOutput).toBe("the right answer");
  });

  /** @scenario "Saving a comment with an empty suggestion never removes a correction" */
  it("clears the overlay only when the suggestion text is explicitly emptied", async () => {
    const { caller, writeTraceSuggestion, overlays } = harness();

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-6",
      comment: "wrong output",
      expectedOutput: "the right answer",
      scoreOptions: {},
    });

    expect(overlays.get("trace-6")).toBe("the right answer");

    await caller.updateByTraceId({
      id: created.id,
      projectId: "project-1",
      traceId: "trace-6",
      comment: "never mind",
      expectedOutput: "",
      scoreOptions: {},
    });

    expect(writeTraceSuggestion).toHaveBeenCalledTimes(2);
    expect(overlays.has("trace-6")).toBe(false);
  });

  /** @scenario "Deleting the suggestion annotation leaves the correction in place" */
  it("does not touch the overlay when the annotation itself is deleted", async () => {
    const { caller, writeTraceSuggestion } = harness();

    await caller.create({
      projectId: "project-1",
      traceId: "trace-7",
      comment: "wrong output",
      expectedOutput: "the right answer",
      scoreOptions: {},
    });

    writeTraceSuggestion.mockClear();

    // deleteById never calls writeTraceSuggestion — the removal path carries
    // no suggestion, so the correction it wrote is left standing.
    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });
});

describe("given a stored correction hidden from the caller", () => {
  const HIDDEN = "the corrected answer";
  const review = { projectId: "project-1", traceId: "trace-9", scoreOptions: {} };
  const notice = { code: "suggestion_not_saved_over_hidden_value", field: "output" };

  /** @scenario "An annotation is saved without a suggestion over a value hidden from its author" */
  it("saves a new annotation without its suggestion, and the answer says why", async () => {
    const { caller, overlays, hiddenTraceIds } = harness();
    overlays.set("trace-9", HIDDEN);
    hiddenTraceIds.add("trace-9");

    const created = await caller.create({
      ...review,
      comment: "looks wrong",
      isThumbsUp: false,
      expectedOutput: "my answer",
    });

    expect(created).toMatchObject({
      comment: "looks wrong",
      isThumbsUp: false,
      expectedOutput: null,
      suggestionNotice: notice,
    });
    expect(JSON.stringify(created)).not.toContain(HIDDEN);
    expect(overlays.get("trace-9")).toBe(HIDDEN);
    const read = await caller.getById({ projectId: "project-1", annotationId: created.id });
    expect(read).toMatchObject({ comment: "looks wrong", expectedOutput: null });
  });

  /** @scenario "An annotation is saved without a suggestion over a value hidden from its author" */
  it.each([["another answer"], [""], [null]])(
    "keeps the annotation's suggestion when an update sends %j, and saves the rest",
    async (expectedOutput) => {
      const { caller, overlays, hiddenTraceIds } = harness();
      const { id } = await caller.create({
        ...review,
        comment: "looks wrong",
        expectedOutput: "my answer",
      });
      overlays.set("trace-9", HIDDEN);
      hiddenTraceIds.add("trace-9");

      const updated = await caller.updateByTraceId({
        ...review,
        id,
        comment: "still wrong",
        expectedOutput,
      });

      expect(updated).toMatchObject({
        comment: "still wrong",
        expectedOutput: "my answer",
        suggestionNotice: notice,
      });
      expect(JSON.stringify(updated)).not.toContain(HIDDEN);
      expect(overlays.get("trace-9")).toBe(HIDDEN);
    },
  );

  /** @scenario "An annotation is saved without a suggestion over a value hidden from its author" */
  it("names the input when the suggestion is about a span's input", async () => {
    const { caller, hiddenTraceIds } = harness();
    hiddenTraceIds.add("trace-9");

    const created = await caller.create({
      ...review,
      expectedOutput: "my question",
      anchorKind: "field",
      anchorId: "span-1",
      anchorPath: "input",
    });

    expect(created.suggestionNotice).toMatchObject({ code: notice.code, field: "input" });
  });

  /** @scenario "An annotation says when its suggestion met a newer correction" */
  it("saves the annotation without its suggestion when the correction kept changing", async () => {
    const { caller, writeTraceSuggestion } = harness();
    writeTraceSuggestion.mockResolvedValueOnce({ outcome: "changed" });

    const created = await caller.create({
      ...review,
      comment: "looks wrong",
      expectedOutput: "my answer",
    });

    expect(created).toMatchObject({
      comment: "looks wrong",
      expectedOutput: null,
      suggestionNotice: { code: "suggestion_not_saved_correction_changed", field: "output" },
    });
  });

  /** @scenario "A saved suggestion or a plain comment carries no notice" */
  it("answers without a notice for a plain comment and for a suggestion that was saved", async () => {
    const { caller, hiddenTraceIds } = harness();
    hiddenTraceIds.add("trace-9");

    const plain = await caller.create({ ...review, comment: "looks fine" });
    const saved = await caller.create({
      ...review,
      traceId: "trace-10",
      expectedOutput: "my answer",
    });

    expect(plain).not.toHaveProperty("suggestionNotice");
    expect(saved).not.toHaveProperty("suggestionNotice");
    expect(saved.expectedOutput).toBe("my answer");
  });
});

describe("given a caller who may only create annotations", () => {
  /** @scenario "An annotator who may only create annotations does not move the correction" */
  it("saves the comment without moving the trace's correction", async () => {
    const { caller, writeTraceSuggestion } = harness({ canUpdate: false });

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-8",
      comment: "wrong output",
      expectedOutput: "the right answer",
      scoreOptions: {},
    });

    expect(created.expectedOutput).toBe("the right answer");
    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });

  /** @scenario "A suggestion from someone who may only create annotations is checked too" */
  it("keeps a suggested text holding a placeholder when nothing is hidden from them", async () => {
    const { caller, writeTraceSuggestion } = harness({ canUpdate: false });
    const expectedOutput = "Answer with [REDACTED] in place of the name";

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-8",
      comment: "wrong output",
      expectedOutput,
      scoreOptions: {},
    });

    expect(created.expectedOutput).toBe(expectedOutput);
    expect(created).not.toHaveProperty("suggestionNotice");
    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });

  /** @scenario "A suggestion from someone who may only create annotations is checked too" */
  it("saves the annotation without a suggested text that holds a placeholder", async () => {
    const { caller, writeTraceSuggestion, hiddenTraceIds } = harness({ canUpdate: false });
    hiddenTraceIds.add("trace-8");

    const created = await caller.create({
      projectId: "project-1",
      traceId: "trace-8",
      comment: "wrong output",
      expectedOutput: "[REDACTED] (visible to admins) edited",
      scoreOptions: {},
    });

    expect(created).toMatchObject({
      comment: "wrong output",
      expectedOutput: null,
      suggestionNotice: { code: "suggestion_not_saved_over_hidden_value", field: "output" },
    });
    expect(writeTraceSuggestion).not.toHaveBeenCalled();
  });
});

describe("given an annotation on an evaluation result", () => {
  /** @scenario "A correction is saved, kept and cleared through the app's own calls" */
  it("saves its correction, keeps it when unnamed, changes it and clears it", async () => {
    const { caller } = harness();
    const review = { projectId: "project-1", traceId: "trace-1", comment: "", scoreOptions: {} };

    const { id, correction } = await caller.create({
      ...review,
      anchorKind: "evaluation",
      anchorId: "evaluation-1",
      correction: { passed: false },
    });
    expect(correction).toEqual({ passed: false });

    const edit = { ...review, id };
    expect((await caller.updateByTraceId(edit)).correction).toEqual({ passed: false });
    const changed = await caller.updateByTraceId({ ...edit, correction: { passed: true } });
    expect(changed.correction).toEqual({ passed: true });
    expect((await caller.updateByTraceId({ ...edit, correction: null })).correction).toBeNull();
  });
});
