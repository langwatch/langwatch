/**
 * @vitest-environment node
 * Saving a trace correction can't overwrite a value with the placeholder a reader was shown for it.
 */
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  Protections,
  Trace,
  TraceEditOverlayPatch,
  TraceEditSpanPatch,
  TraceSuggestionTarget,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService as TraceCanonicalisation } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import {
  createTestSpan,
  createInitState,
} from "../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { TraceEditOverlayService } from "../../features/edit-overlay/services/trace-edit-overlay.service.ts";
import type { TraceLegacyReadRepository } from "../../features/legacy/repositories/trace-legacy-read.repository.ts";
import { LegacyTraceMappingService } from "../../features/legacy/services/legacy-trace-mapping.service.ts";
import { TraceLegacyReadService } from "../../features/legacy/services/trace-legacy-read.service.ts";
import { MemoryTraceEditOverlayRepository } from "../../repositories/memory/memory.trace-edit-overlay.repository.ts";
import { MemoryTraceEvaluationRunsRepository } from "../../repositories/memory/memory.trace-evaluation-runs.repository.ts";
import type { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import type { TraceLegacyRead } from "../../services/trace-viewer.service.ts";
import type { TraceModule } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";
import { createTraceTestRequestBounds } from "./trace-bounds.fixture.ts";

const TARGET = { projectId: "project-1", traceId: "trace-1" };
const SPAN_ID = "span-1";
const OTHER_SPAN_ID = "span-2";
const REAL_TIER = "gold";
const SHOWN = "[REDACTED] (visible to admins)";
const UNCLEAR = "trace_edit_hidden_value_unclear";

const ADMIN: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const MEMBER: Protections = {
  ...ADMIN,
  hiddenAttributes: [{ pattern: "app.tier", visibleTo: "admins" }],
};
function categoriesHiding(category: "tools" | "system"): Protections["contentCategories"] {
  const visible = { canSee: true, restrictVisibleTo: null };
  const shown = { input: visible, output: visible, system: visible, tools: visible };
  return { ...shown, [category]: { canSee: false, restrictVisibleTo: "admins" } };
}
const PROTECTIONS: Record<string, Protections> = {
  admin: ADMIN,
  member: MEMBER,
  inputBarred: { ...ADMIN, canSeeCapturedInput: false },
  outputBarred: { ...ADMIN, canSeeCapturedOutput: false },
  outputBarredPastWindow: { ...ADMIN, canSeeCapturedOutput: false, visibilityCutoffMs: 2_000 },
  costsHidden: { ...ADMIN, canSeeCosts: false },
  echoOutHidden: { ...ADMIN, hiddenAttributes: [{ pattern: "app.echo_out", visibleTo: "admins" }] },
  echoInHidden: { ...ADMIN, hiddenAttributes: [{ pattern: "app.echo_in", visibleTo: "admins" }] },
  toolsHidden: { ...ADMIN, contentCategories: categoriesHiding("tools") },
  toolsAndTierHidden: {
    ...ADMIN,
    contentCategories: categoriesHiding("tools"),
    hiddenAttributes: MEMBER.hiddenAttributes,
  },
  systemHidden: { ...ADMIN, contentCategories: categoriesHiding("system") },
  appHidden: { ...ADMIN, hiddenAttributes: [{ pattern: "app.*", visibleTo: "admins" }] },
  metadataHidden: {
    ...ADMIN,
    hiddenAttributes: [{ pattern: "metadata.customer_tier", visibleTo: "admins" }],
  },
};
type Viewer = keyof typeof PROTECTIONS;
const QUESTION = "secret question";
const ANSWER = "secret answer";
const CONTENT = {
  "langwatch.input": QUESTION,
  "langwatch.output": ANSWER,
  "app.echo_in": QUESTION,
  "app.echo_out": ANSWER,
};

function appWithSpan(
  extra: Record<string, unknown> = {},
  traceAttributes: Record<string, string> = {},
  {
    computedInput = null,
    otherSpan,
  }: { computedInput?: string | null; otherSpan?: Record<string, unknown> } = {},
) {
  const capturedAttributes = {
    "langwatch.span.type": "llm",
    "app.tier": REAL_TIER,
    "app.items": ["one", "two"],
    "gen_ai.request.temperature": 0.2,
    "gen_ai.usage.cost": 0.5,
    ...extra,
  };
  const spans = [createTestSpan({ spanId: SPAN_ID, spanAttributes: { ...capturedAttributes } })];
  if (otherSpan) {
    spans.push(
      createTestSpan({ spanId: OTHER_SPAN_ID, startTimeUnixMs: 1_050, spanAttributes: otherSpan }),
    );
  }
  const summary = {
    ...createInitState(),
    traceId: TARGET.traceId,
    occurredAt: 1_000,
    attributes: traceAttributes,
    computedInput,
  };
  const traceCanonicalisation = TraceCanonicalisation.create();
  const repository = createApiFixture<TraceLegacyReadRepository>(
    { findTracesWithSpans: async () => [{ summary, spans }] },
    "trace read store",
  );
  const overlayRows = MemoryTraceEditOverlayRepository.create();
  const editOverlay = TraceEditOverlayService.create(overlayRows);
  const legacy = TraceLegacyReadService.create({
    traceCanonicalisation,
    traceRead: repository,
    mapping: LegacyTraceMappingService.create({ repository, traceCanonicalisation }),
    editOverlay,
    evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
  });
  const read: Partial<TraceLegacyRead> = {
    findById: (input) =>
      legacy.findById({ ...input, protections: input.protections as Protections }),
    getTracesWithSpans: (input) =>
      legacy.getTracesWithSpans({ ...input, protections: input.protections as Protections }),
  };
  const app = createTraceAppHarness({
    authorizeRead: async ({ projectId }) => ownProof({ projectId }),
    requestBounds: createTraceTestRequestBounds(),
    evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
    projects: createApiFixture<ProjectApi>({
      getOrganizationId: async (projectId: string) => `organization-of-${projectId}`,
    }),
    protections: createApiFixture<TraceViewerProtectionService>(
      { resolve: async ({ userId }) => PROTECTIONS[userId ?? "member"] ?? MEMBER },
      "viewer protections",
    ),
    traces: {
      read: read as TraceLegacyRead,
      editOverlay,
      summary: {
        getByTraceId: async ({ visibilityCutoffMs }) => ({
          ...summary,
          redactedByVisibilityWindow: summary.occurredAt < (visibilityCutoffMs ?? 0),
        }),
      },
    },
  });
  return { app, editOverlay, overlayRows };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deleteAtPath({ target, path }: { target: Record<string, unknown>; path: string[] }) {
  const [head, ...rest] = path;
  if (head === undefined) return;
  const child = target[head];
  if (rest.length === 0) {
    delete target[head];
    return;
  }
  if (!isPlainObject(child)) return;
  deleteAtPath({ target: child, path: rest });
  if (Object.keys(child).length === 0) delete target[head];
}

/** The drawer's merge: a dotted key is written at its nested path, null removes it. */
function mergedParams({
  baseline,
  edits,
}: {
  baseline: Record<string, unknown>;
  edits: Record<string, unknown>;
}): Record<string, unknown> {
  const merged = structuredClone(baseline);
  for (const [key, value] of Object.entries(edits)) {
    const path = key.split(".");
    if (value === null) {
      deleteAtPath({ target: merged, path });
      continue;
    }
    let cursor = merged;
    for (const segment of path.slice(0, -1)) {
      if (!isPlainObject(cursor[segment])) cursor[segment] = {};
      cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[path[path.length - 1]!] = value;
  }
  return merged;
}

/** What the drawer sends: the stored correction as the viewer read it, their edits on top. */
async function saveAs({
  app,
  viewer = "member",
  params,
  spanId = SPAN_ID,
}: {
  app: TraceModule;
  viewer?: Viewer;
  params: Record<string, unknown>;
  spanId?: string;
}) {
  const { overlay } = await app.readTraceEditOverlayForViewer({
    ...TARGET,
    viewerUserId: viewer,
    authorization: ownProof({ projectId: TARGET.projectId }),
  });
  const shownTrace = await app.getTraceForViewer({ ...TARGET, viewerUserId: viewer });
  const shownParams = (shownTrace.spans.find((span) => span.span_id === spanId)?.params ??
    {}) as Record<string, unknown>;
  const base = overlay?.patch.spans.find((spanPatch) => spanPatch.spanId === spanId);
  const spanPatch: TraceEditSpanPatch = {
    ...base,
    spanId,
    params: mergedParams({ baseline: base?.params ?? shownParams, edits: params }),
  };
  const patch: TraceEditOverlayPatch = {
    version: 1,
    ...(overlay?.patch.trace ? { trace: overlay.patch.trace } : {}),
    spans: [spanPatch],
    deletedSpanIds: overlay?.patch.deletedSpanIds ?? [],
  };
  return app.saveTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: viewer, patch });
}

function refusalOf(save: Promise<unknown>): Promise<unknown> {
  return save.then(
    () => null,
    (error: unknown) => error,
  );
}

async function storedParams(app: TraceModule) {
  const { overlay } = await app.readTraceEditOverlayForViewer({
    ...TARGET,
    viewerUserId: "admin",
    authorization: ownProof({ projectId: TARGET.projectId }),
  });
  return overlay?.patch.spans.find((spanPatch) => spanPatch.spanId === SPAN_ID)?.params;
}

async function seedCorrection({
  editOverlay,
  params,
}: {
  editOverlay: TraceEditOverlayService;
  params: Record<string, unknown>;
}) {
  await editOverlay.upsert({
    ...TARGET,
    userId: "admin",
    patch: { version: 1, spans: [{ spanId: SPAN_ID, params }], deletedSpanIds: [] },
  });
}

describe("given a member is shown a placeholder for app.tier", () => {
  describe("when the member saves a first correction to another attribute", () => {
    /** @scenario "A save keeps a value shown as a placeholder" */
    it("stores the real value beside the typed one", async () => {
      const { app } = appWithSpan();

      await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

      const params = await storedParams(app);
      expect(params).toMatchObject({
        app: { tier: REAL_TIER },
        gen_ai: { request: { temperature: 0.7 } },
      });
      expect(JSON.stringify(params)).not.toContain("[REDACTED]");
    });
  });

  describe("when the member saves a second correction", () => {
    /** @scenario "A save keeps a value shown as a placeholder" */
    it("stores the real value and both typed values", async () => {
      const { app } = appWithSpan();
      await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

      await saveAs({ app, params: { "gen_ai.request.top_p": 0.9 } });

      const params = await storedParams(app);
      expect(params).toMatchObject({
        app: { tier: REAL_TIER },
        gen_ai: { request: { temperature: 0.7, top_p: 0.9 } },
      });
      expect(JSON.stringify(params)).not.toContain("[REDACTED]");
    });
  });

  describe("when an admin corrected app.tier before the member saves", () => {
    /** @scenario "A save keeps the latest corrected value behind a placeholder" */
    it("keeps the admin's value and the member's new edit", async () => {
      const { app } = appWithSpan();
      await saveAs({ app, viewer: "admin", params: { "app.tier": "platinum" } });

      await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

      expect(await storedParams(app)).toMatchObject({
        app: { tier: "platinum" },
        gen_ai: { request: { temperature: 0.7 } },
      });
    });

    /** @scenario "A save keeps the latest corrected value behind a placeholder" */
    it("leaves an attribute the admin removed removed", async () => {
      const { app } = appWithSpan();
      await saveAs({ app, viewer: "admin", params: { "app.tier": null } });

      await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

      const params = await storedParams(app);
      expect(params).toMatchObject({ gen_ai: { request: { temperature: 0.7 } } });
      expect(JSON.stringify(params)).not.toContain(REAL_TIER);
      expect(JSON.stringify(params)).not.toContain("[REDACTED]");
    });
  });

  describe("when the stored correction already holds the placeholder at app.tier", () => {
    /** @scenario "A save keeps the latest corrected value behind a placeholder" */
    it("stores the captured value there", async () => {
      const { app, editOverlay } = appWithSpan();
      await seedCorrection({ editOverlay, params: { app: { tier: SHOWN } } });

      await saveAs({ app, params: { "gen_ai.request.top_p": 0.9 } });

      const params = await storedParams(app);
      expect(params).toMatchObject({
        app: { tier: REAL_TIER },
        gen_ai: { request: { top_p: 0.9 } },
      });
      expect(JSON.stringify(params)).not.toContain("[REDACTED]");
    });

    /** @scenario "A save keeps the latest corrected value behind a placeholder" */
    it("stores the captured value there beside another hidden stored value", async () => {
      const { app, editOverlay } = appWithSpan();
      await seedCorrection({ editOverlay, params: { app: { tier: SHOWN, other: "real" } } });

      await saveAs({ app, viewer: "appHidden", params: { "gen_ai.request.top_p": 0.9 } });

      expect(await storedParams(app)).toEqual({
        app: { tier: REAL_TIER, other: "real" },
        gen_ai: { request: { top_p: 0.9 } },
      });
    });
  });

  describe.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["types over the placeholder", { "app.tier": "silver" }, { app: { tier: "silver" } }],
    [
      "writes it inside a longer text",
      { "app.tier": `${SHOWN} plus` },
      { app: { tier: `${SHOWN} plus` } },
    ],
  ])("when the member %s", (_name, params, expected) => {
    /** @scenario "A placeholder anywhere else is kept as typed" */
    it("stores what was typed", async () => {
      const { app } = appWithSpan();

      await saveAs({ app, params });

      expect(await storedParams(app)).toMatchObject(expected);
    });
  });

  describe("when the member removes the entry", () => {
    /** @scenario "A placeholder anywhere else is kept as typed" */
    it("stores the span without it", async () => {
      const { app } = appWithSpan();

      await saveAs({ app, params: { "app.tier": null } });

      const params = await storedParams(app);
      expect(JSON.stringify(params)).not.toContain(REAL_TIER);
      expect(JSON.stringify(params)).not.toContain("[REDACTED]");
    });
  });

  describe("when the member moves the placeholder to another key", () => {
    /** @scenario "A placeholder with no value to put back refuses the save" */
    it("refuses the save and stores nothing", async () => {
      const { app } = appWithSpan();

      const refusal = await refusalOf(
        saveAs({ app, params: { "app.tier": null, "app.level": SHOWN } }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422 });
      expect(await storedParams(app)).toBeUndefined();
    });
  });

  describe("when the member puts the placeholder on another span holding no hidden value", () => {
    /** @scenario "A placeholder with no value to put back refuses the save" */
    it("refuses the save, naming the params, and stores nothing", async () => {
      const otherSpan = { "langwatch.span.type": "llm", "gen_ai.request.temperature": 0.2 };
      const { app, editOverlay } = appWithSpan({}, {}, { otherSpan });

      const refusal = await refusalOf(
        saveAs({ app, spanId: OTHER_SPAN_ID, params: { "app.tier": SHOWN } }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field: "params" } });
      expect(JSON.stringify(refusal)).not.toContain(REAL_TIER);
      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });
  });

  describe("when the member saves the placeholder where an admin removed the value", () => {
    /** @scenario "A placeholder with no value to put back refuses the save" */
    it("refuses with neutral wording, names no value and leaves the correction", async () => {
      const { app } = appWithSpan();
      await saveAs({ app, viewer: "admin", params: { "app.tier": null } });
      const before = await storedParams(app);

      const refusal = await refusalOf(saveAs({ app, params: { "app.tier": SHOWN } }));

      expect(refusal).toMatchObject({
        code: UNCLEAR,
        message:
          "This change would replace a hidden value in the attributes, so nothing was saved. Ask someone who can see every value on this span to make it.",
      });
      expect(JSON.stringify({ refusal, message: (refusal as Error).message })).not.toContain(
        REAL_TIER,
      );
      expect(await storedParams(app)).toEqual(before);
    });
  });

  describe("when the member reads back what they saved", () => {
    /** @scenario "The saver reads only the placeholder of a value they saved over" */
    it("reads only the placeholder in the answer and the next read", async () => {
      const { app } = appWithSpan();

      const answer = await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

      expect(JSON.stringify(answer)).not.toContain(REAL_TIER);
      expect(answer.patch.spans[0]?.params).toMatchObject({ app: { tier: SHOWN } });
      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: "member",
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      const corrected: Trace = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: "member",
        withEditOverlay: true,
      });
      expect(JSON.stringify({ overlay, corrected })).not.toContain(REAL_TIER);
    });
  });
});

describe("given a span with a captured cost", () => {
  describe("when a save holds [REDACTED] as the whole value of a cost param", () => {
    /** @scenario "A save holding a placeholder for a cost keeps the cost" */
    it("stores the captured cost", async () => {
      const { app } = appWithSpan();

      await saveAs({ app, viewer: "admin", params: { "gen_ai.usage.cost": "[REDACTED]" } });

      expect(await storedParams(app)).toMatchObject({ gen_ai: { usage: { cost: 0.5 } } });
    });

    /** @scenario "A save holding a placeholder for a cost keeps the cost" */
    it("stores the corrected cost a stored correction holds", async () => {
      const { app, editOverlay } = appWithSpan();
      await seedCorrection({ editOverlay, params: { gen_ai: { usage: { cost: 0.9 } } } });

      await saveAs({ app, viewer: "admin", params: { "gen_ai.usage.cost": "[REDACTED]" } });

      expect(await storedParams(app)).toMatchObject({ gen_ai: { usage: { cost: 0.9 } } });
    });

    /** @scenario "A save holding a placeholder for a cost keeps the cost" */
    it("stores the captured cost where the stored correction holds the placeholder", async () => {
      const { app, editOverlay } = appWithSpan();
      await seedCorrection({ editOverlay, params: { gen_ai: { usage: { cost: "[REDACTED]" } } } });

      await saveAs({ app, viewer: "admin", params: { "gen_ai.request.top_p": 0.9 } });

      expect(await storedParams(app)).toMatchObject({ gen_ai: { usage: { cost: 0.5 } } });
    });
  });
});

describe("given a captured value that is the placeholder text itself", () => {
  /** @scenario "A value that is the placeholder text itself is kept" */
  it("stores it as it is", async () => {
    const { app } = appWithSpan({ "app.note": "[REDACTED]" });

    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.top_p": 0.9 } });

    expect(await storedParams(app)).toMatchObject({ app: { note: "[REDACTED]" } });
  });
});

describe("given a list attribute", () => {
  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("refuses a placeholder typed over a list value the saver can see", async () => {
    const { app } = appWithSpan();

    const refusal = await refusalOf(
      saveAs({ app, viewer: "admin", params: { "app.items": ["[REDACTED]", "two"] } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(await storedParams(app)).toBeUndefined();
  });

  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("refuses a placeholder in a list whose length changed", async () => {
    const { app } = appWithSpan();

    const refusal = await refusalOf(
      saveAs({ app, viewer: "admin", params: { "app.items": ["[REDACTED]", "two", "three"] } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(await storedParams(app)).toBeUndefined();
  });
});

describe("given a reader who may read everything", () => {
  /** @scenario "A save without placeholders is stored as sent" */
  it("stores the correction they sent", async () => {
    const { app } = appWithSpan();

    const answer = await saveAs({ app, viewer: "admin", params: { "app.tier": "silver" } });

    expect(answer.patch.spans[0]?.params).toEqual(await storedParams(app));
    expect(await storedParams(app)).toMatchObject({
      app: { tier: "silver", items: ["one", "two"] },
      gen_ai: { usage: { cost: 0.5 } },
    });
  });

  /** @scenario "A placeholder anywhere else is kept as typed" */
  it("stores a span input whose real text contains [REDACTED] as typed", async () => {
    const { app, editOverlay } = appWithSpan();
    const input = { type: "text" as const, value: "The form showed [REDACTED] in the name field" };
    const patch = { version: 1 as const, spans: [{ spanId: SPAN_ID, input }], deletedSpanIds: [] };

    await app.saveTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: "admin", patch });

    const stored = await editOverlay.findByTraceId(TARGET);
    expect(stored?.patch.spans).toEqual([{ spanId: SPAN_ID, input }]);
  });
});

describe.each<[Viewer]>([["inputBarred"], ["outputBarred"]])(
  "given a %s reader shown placeholders for content",
  (viewer) => {
    /** @scenario "A placeholder with no value to put back refuses the save" */
    it("refuses a save holding them and stores nothing", async () => {
      const { app } = appWithSpan(CONTENT);

      const refusal = await refusalOf(
        saveAs({ app, viewer, params: { "gen_ai.request.temperature": 0.7 } }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422 });
      expect(JSON.stringify(refusal)).not.toMatch(/secret|gold/);
      expect(await storedParams(app)).toBeUndefined();
    });

    /** @scenario "A save without placeholders is stored as sent" */
    it("accepts a save without placeholders on the same span", async () => {
      const { app } = appWithSpan(CONTENT);

      await app.saveTraceEditOverlayAsViewer({
        ...TARGET,
        viewerUserId: viewer,
        patch: { version: 1, spans: [{ spanId: SPAN_ID, name: "renamed" }], deletedSpanIds: [] },
      });

      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: "admin",
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      expect(overlay?.patch.spans[0]).toEqual({ spanId: SPAN_ID, name: "renamed" });
    });
  },
);

describe("given a stored correction holding a content placeholder", () => {
  /** @scenario "A save without placeholders is stored as sent" */
  it("accepts an input-barred reader's save that sent none", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params: { app: { echo_in: "[REDACTED]" } } });

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "inputBarred",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, name: "renamed" }], deletedSpanIds: [] },
    });

    expect(await storedParams(app)).toEqual({ app: { echo_in: "[REDACTED]" } });
  });
});

describe("given a member shown a placeholder for a hidden attribute beside content", () => {
  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("puts the value back and it reaches none of their reads", async () => {
    const { app } = appWithSpan(CONTENT);

    const answer = await saveAs({ app, params: { "gen_ai.request.temperature": 0.7 } });

    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "member",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const corrected = await app.getTraceForViewer({
      ...TARGET,
      viewerUserId: "member",
      withEditOverlay: true,
    });
    expect(JSON.stringify({ answer, overlay, corrected })).not.toContain(REAL_TIER);
    expect(await storedParams(app)).toMatchObject({ app: { tier: REAL_TIER } });
  });
});

describe("given a second edit on a corrected span", () => {
  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("keeps an output-barred reader's edit", async () => {
    const { app } = appWithSpan(CONTENT);
    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.temperature": 0.7 } });

    await saveAs({ app, viewer: "outputBarred", params: { "gen_ai.request.top_p": 0.9 } });

    const topP = (await storedParams(app))?.gen_ai as { request?: { top_p?: number } };
    expect(topP?.request?.top_p).toBe(0.9);
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("refuses an input-barred reader's params, leaving the correction and naming no value", async () => {
    const { app } = appWithSpan(CONTENT);
    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.temperature": 0.7 } });
    const before = JSON.stringify(await storedParams(app));

    const refusal = await refusalOf(
      saveAs({ app, viewer: "inputBarred", params: { "gen_ai.request.top_p": 0.9 } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
    expect(JSON.stringify(refusal)).not.toMatch(/gold|secret/);
    expect(JSON.stringify(await storedParams(app))).toBe(before);
  });
});

describe.each<[Viewer, string]>([
  ["metadataHidden", "customer_tier"],
  ["toolsHidden", "plan"],
])("given a stored metadata correction a %s saver reads as a placeholder", (viewer, key) => {
  const CORRECTED = "private corrected value";
  async function correctedWorld() {
    const world = appWithSpan({}, { [`metadata.${key}`]: "captured" });
    await world.editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: {
        version: 1,
        trace: { metadata: { [key]: CORRECTED } },
        spans: [],
        deletedSpanIds: [],
      },
    });
    return world;
  }
  async function saveMetadata({ app, value }: { app: TraceModule; value?: string }) {
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const shown = overlay?.patch.trace?.metadata ?? {};
    const metadata = { ...shown, labels: ["mine"], ...(value ? { [key]: value } : {}) };
    return app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: viewer,
      patch: { version: 1, trace: { metadata }, spans: [], deletedSpanIds: [] },
    });
  }
  const storedMetadata = async (editOverlay: TraceEditOverlayService) =>
    (await editOverlay.findByTraceId(TARGET))?.patch.trace?.metadata;

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("keeps the stored value behind a placeholder sent back unchanged", async () => {
    const { app, editOverlay } = await correctedWorld();

    const answer = await saveMetadata({ app });

    expect(await storedMetadata(editOverlay)).toEqual({ [key]: CORRECTED, labels: ["mine"] });
    expect(JSON.stringify(answer)).not.toContain(CORRECTED);
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("stores the value typed over the placeholder, each time", async () => {
    const { app, editOverlay } = await correctedWorld();

    const answer = await saveMetadata({ app, value: "basic" });
    expect(await storedMetadata(editOverlay)).toEqual({ [key]: "basic", labels: ["mine"] });
    await saveMetadata({ app, value: "standard" });

    expect(await storedMetadata(editOverlay)).toEqual({ [key]: "standard", labels: ["mine"] });
    expect(JSON.stringify(answer)).not.toContain(CORRECTED);
  });
});

describe("given trace metadata hidden from the reader", () => {
  /** @scenario "A save keeps a value shown as a placeholder" */
  it("stores the real metadata value", async () => {
    const { app } = appWithSpan({}, { "metadata.customer_tier": "vip" });
    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "metadataHidden",
      patch: {
        version: 1,
        trace: { metadata: { customer_tier: SHOWN, plan: "pro" } },
        spans: [],
        deletedSpanIds: [],
      },
    });

    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "admin",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    expect(overlay?.patch.trace?.metadata).toMatchObject({ customer_tier: "vip", plan: "pro" });
  });
});

describe("given a list of objects", () => {
  /** @scenario "A value that is the placeholder text itself is kept" */
  it("keeps a captured [REDACTED] as it is", async () => {
    const { app } = appWithSpan({ "app.rows": [{ a: "x" }, { a: "[REDACTED]" }] });

    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.top_p": 0.9 } });

    expect(await storedParams(app)).toMatchObject({
      app: { rows: [{ a: "x" }, { a: "[REDACTED]" }] },
    });
  });
});

describe("given a saver who can see the value", () => {
  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("refuses the placeholder typed over it and stores nothing", async () => {
    const { app } = appWithSpan();

    const refusal = await refusalOf(
      saveAs({ app, viewer: "admin", params: { "app.tier": "[REDACTED]" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(await storedParams(app)).toBeUndefined();
  });
});

describe.each<[string, unknown, unknown]>([
  ["zero", 0, 0],
  ["an empty text", "", ""],
  ["a removal", null, undefined],
])("given a cost saved as %s", (_name, typed, expected) => {
  /** @scenario "A save holding a placeholder for a cost keeps the cost" */
  it("keeps what was typed", async () => {
    const { app } = appWithSpan();

    await saveAs({ app, viewer: "admin", params: { "gen_ai.usage.cost": typed } });

    const usage = (await storedParams(app))?.gen_ai as { usage?: { cost?: unknown } };
    expect(usage?.usage?.cost).toBe(expected);
  });
});

describe("given a cost saved as the longer placeholder", () => {
  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("refuses the save", async () => {
    const { app } = appWithSpan();

    const refusal = await refusalOf(
      saveAs({ app, viewer: "admin", params: { "gen_ai.usage.cost": SHOWN } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
  });
});

describe("given a stored null cost", () => {
  /** @scenario "A save holding a placeholder for a cost keeps the cost" */
  it("keeps the null", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: { gen_ai: { usage: { cost: null } } } });

    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.top_p": 0.9 } });

    expect(await storedParams(app)).toMatchObject({ gen_ai: { usage: { cost: null } } });
  });
});

describe("given a save that puts a value back", () => {
  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("answers with the correction exactly as the saver's next read shows it", async () => {
    const { app } = appWithSpan();

    const answer = await saveAs({ app, params: { "gen_ai.usage.cost": "[REDACTED]" } });

    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "member",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    expect(answer.patch).toEqual(overlay?.patch);
  });
});

describe("given a stored correction already holding a placeholder", () => {
  /** @scenario "A placeholder a stored correction already holds is kept" */
  it("accepts a full reader's unrelated edit and keeps the placeholder", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: { app: { tier: SHOWN } } });

    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.top_p": 0.9 } });

    expect(await storedParams(app)).toEqual({
      app: { tier: SHOWN },
      gen_ai: { request: { top_p: 0.9 } },
    });
  });

  /** @scenario "A placeholder a stored correction already holds is kept" */
  it("accepts an output-barred reader's unrelated edit beside a content placeholder", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params: { app: { echo_out: "[REDACTED]" } } });

    await saveAs({ app, viewer: "outputBarred", params: { "gen_ai.request.top_p": 0.9 } });

    expect(await storedParams(app)).toEqual({
      app: { echo_out: "[REDACTED]" },
      gen_ai: { request: { top_p: 0.9 } },
    });
  });

  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("still refuses the placeholder typed at another path", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: { app: { tier: SHOWN } } });

    const refusal = await refusalOf(
      saveAs({ app, viewer: "admin", params: { "app.level": SHOWN } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
  });
});

describe("given an admin corrected app.tier", () => {
  async function correctedByAdmin() {
    const world = appWithSpan();
    await saveAs({ app: world.app, viewer: "admin", params: { "app.tier": "platinum" } });
    return world;
  }

  /** @scenario "A save keeps the latest corrected value behind a placeholder" */
  it("keeps the corrected params when the member's save leaves the span out", async () => {
    const { app } = await correctedByAdmin();

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "member",
      patch: { version: 1, spans: [{ spanId: "span-2", name: "other" }], deletedSpanIds: [] },
    });

    expect(await storedParams(app)).toMatchObject({ app: { tier: "platinum" } });
  });

  /** @scenario "A save keeps the latest corrected value behind a placeholder" */
  it("keeps the corrected params when the member's save carries the span without params", async () => {
    const { app } = await correctedByAdmin();

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "member",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, name: "renamed" }], deletedSpanIds: [] },
    });

    expect(await storedParams(app)).toMatchObject({ app: { tier: "platinum" } });
  });

  /** @scenario "A placeholder anywhere else is kept as typed" */
  it("stores the params without app.tier when the member removed it", async () => {
    const { app } = await correctedByAdmin();

    await saveAs({ app, params: { "app.tier": null } });

    expect(JSON.stringify(await storedParams(app))).not.toContain("platinum");
  });
});

describe("given a saver who may not read costs", () => {
  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("stores the cost they sent as a placeholder but answers with the placeholder", async () => {
    const { app } = appWithSpan();

    const answer = await saveAs({
      app,
      viewer: "costsHidden",
      params: { "gen_ai.usage.cost": "[REDACTED]" },
    });

    expect(await storedParams(app)).toMatchObject({ gen_ai: { usage: { cost: 0.5 } } });
    expect(answer.patch.spans[0]?.params).toMatchObject({
      gen_ai: { usage: { cost: "[REDACTED]" } },
    });
  });
});

describe("given a stored correction holding a cost under its flat and its nested key", () => {
  const COSTS = { "gen_ai.usage.cost": 0.9, gen_ai: { usage: { cost: 0.8 } } };
  const PLACEHOLDERS = {
    "gen_ai.usage.cost": "[REDACTED]",
    gen_ai: { usage: { cost: "[REDACTED]" } },
  };
  const readAlone = async ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    (
      await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      })
    ).overlay?.patch.spans[0]?.params;
  const corrected = async ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    (
      await app.getTraceForViewer({ ...TARGET, viewerUserId: viewer, withEditOverlay: true })
    ).spans.find((span) => span.span_id === SPAN_ID)?.params;
  const saveAgain = async ({
    app,
    params,
  }: {
    app: TraceModule;
    params: Record<string, unknown>;
  }) =>
    app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "costsHidden",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, params }], deletedSpanIds: [] },
    });

  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("shows a saver who may not read costs the placeholder at both keys in the correction alone", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: COSTS });

    expect(await readAlone({ app, viewer: "costsHidden" })).toEqual(PLACEHOLDERS);
  });

  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("shows them the placeholder at both keys in the corrected trace", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: COSTS });

    expect(await corrected({ app, viewer: "costsHidden" })).toMatchObject(PLACEHOLDERS);
  });

  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("shows someone who may read costs the amounts in both reads", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: COSTS });

    expect(await readAlone({ app, viewer: "admin" })).toEqual(COSTS);
    expect(await corrected({ app, viewer: "admin" })).toMatchObject(COSTS);
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("keeps the stored costs when they save again from exactly what they read plus one edit", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: COSTS });
    const shown = await readAlone({ app, viewer: "costsHidden" });

    await saveAgain({ app, params: { ...shown, extra: "mine" } });

    expect(await storedParams(app)).toEqual({ ...COSTS, extra: "mine" });
  });

  /** @scenario "A placeholder anywhere else is kept as typed" */
  it("stores a cost they typed over and leaves out one they removed", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: COSTS });

    await saveAgain({ app, params: { gen_ai: { usage: { cost: 0.1 } } } });

    expect(await storedParams(app)).toEqual({ gen_ai: { usage: { cost: 0.1 } } });
  });
});

describe("given a stored correction of several fields, partly hidden from the saver", () => {
  const text = (value: string) => ({ type: "text" as const, value });
  const STORED: TraceEditOverlayPatch = {
    version: 1,
    trace: {
      input: { value: "stored trace input" },
      output: { value: "stored trace output" },
      metadata: { customer_tier: "vip", plan: "pro", empty: "" },
    },
    spans: [
      {
        spanId: SPAN_ID,
        name: "stored name",
        type: "llm",
        input: text("stored input"),
        output: text("stored output"),
        params: {
          app: { tier: "platinum", note: "stored note", empty: "", none: null, list: [], box: {} },
          "gen_ai.usage.cost": 0.9,
          gen_ai: {
            usage: { cost: 0.8 },
            system_instructions: "stored system prompt",
            input: {
              messages: [
                { role: "user", content: "hi" },
                "a message with no role",
                { role: "user", content: [{ type: "image_url", image_url: { url: "u" } }] },
              ],
            },
          },
          "langwatch.input": { type: "custom", value: { a: 1 }, extra: "x" },
          "langwatch.reserved.value_types": ["json"],
        },
      },
      { spanId: OTHER_SPAN_ID, input: text("other stored input") },
    ],
    deletedSpanIds: ["span-gone"],
  };
  const bySpanId = (patch: TraceEditOverlayPatch) => ({
    ...patch,
    spans: patch.spans.toSorted((a, b) => a.spanId.localeCompare(b.spanId)),
  });

  describe.each<[Viewer]>([
    ["member"],
    ["inputBarred"],
    ["outputBarred"],
    ["costsHidden"],
    ["toolsHidden"],
    ["toolsAndTierHidden"],
    ["systemHidden"],
    ["metadataHidden"],
  ])("when %s saves exactly what they read plus one edit", (viewer) => {
    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("keeps every stored key and value", async () => {
      const { app, editOverlay } = appWithSpan();
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch: STORED });
      const stored = (await editOverlay.findByTraceId(TARGET))!.patch;
      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      const edited = (spanPatch: TraceEditSpanPatch) =>
        spanPatch.spanId !== SPAN_ID
          ? spanPatch
          : {
              ...spanPatch,
              name: "renamed",
              ...(spanPatch.params ? { params: { ...spanPatch.params, extra: "mine" } } : {}),
            };
      const shown = overlay!.patch;
      const isParamsShown = !!shown.spans.find((s) => s.spanId === SPAN_ID)?.params;

      await app.saveTraceEditOverlayAsViewer({
        ...TARGET,
        viewerUserId: viewer,
        patch: { ...shown, spans: shown.spans.map(edited) },
      });

      const expected = {
        ...stored,
        spans: stored.spans.map((spanPatch) =>
          spanPatch.spanId !== SPAN_ID
            ? spanPatch
            : {
                ...spanPatch,
                name: "renamed",
                ...(isParamsShown ? { params: { ...spanPatch.params, extra: "mine" } } : {}),
              },
        ),
      };
      const saved = (await editOverlay.findByTraceId(TARGET))!.patch;
      expect(bySpanId(saved)).toEqual(bySpanId(expected));
    });
  });
});

describe("given an attribute hidden from the saver that holds captured content", () => {
  /** @scenario "A save is refused when a placeholder stands for a value the correction doesn't hold" */
  it("refuses a placeholder for captured output and stores nothing", async () => {
    const { app } = appWithSpan(CONTENT);

    const refusal = await refusalOf(
      saveAs({ app, viewer: "echoOutHidden", params: { "app.x": "1" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422 });
    expect(JSON.stringify({ refusal, message: (refusal as Error).message })).not.toContain(ANSWER);
    expect(await storedParams(app)).toBeUndefined();
  });

  /** @scenario "A save is refused when a placeholder stands for a value the correction doesn't hold" */
  it("refuses a placeholder for captured input where the correction holds no params", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, name: "renamed" }], deletedSpanIds: [] },
    });
    const before = await storedParams(app);

    const refusal = await refusalOf(
      saveAs({ app, viewer: "echoInHidden", params: { "app.x": "1" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422 });
    expect(await storedParams(app)).toEqual(before);
  });

  /** @scenario "A placeholder is kept when the correction already holds the value" */
  it("keeps the text a stored correction already holds when another span is edited", async () => {
    const { app } = appWithSpan(CONTENT);
    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.temperature": 0.7 } });
    const before = await storedParams(app);
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "echoOutHidden",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const shown = overlay!.patch;

    const answer = await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "echoOutHidden",
      patch: { ...shown, spans: [...shown.spans, { spanId: "span-2", name: "other" }] },
    });

    expect(await storedParams(app)).toEqual(before);
    expect(before).toMatchObject({ app: { echo_out: ANSWER } });
    const answered = answer.patch.spans.find((span) => span.spanId === SPAN_ID)?.params;
    expect(answered).toMatchObject({ app: { echo_out: SHOWN } });
  });

  /** @scenario "A save keeps a value shown as a placeholder" */
  it("puts back the same hidden attribute holding other text on a span with output", async () => {
    const { app } = appWithSpan({ ...CONTENT, "app.echo_out": "unrelated note" });

    await saveAs({ app, viewer: "echoOutHidden", params: { "app.x": "1" } });

    expect(await storedParams(app)).toMatchObject({ app: { echo_out: "unrelated note", x: "1" } });
  });

  /** @scenario "A placeholder is kept when the correction already holds the value" */
  it("accepts a save that does not send the span's params and keeps the correction", async () => {
    const { app } = appWithSpan(CONTENT);
    await saveAs({ app, viewer: "admin", params: { "gen_ai.request.temperature": 0.7 } });
    const before = await storedParams(app);

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "echoOutHidden",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, name: "renamed" }], deletedSpanIds: [] },
    });

    expect(await storedParams(app)).toEqual(before);
  });

  /** @scenario "A save keeps a value shown as a placeholder" */
  it("still puts back a hidden attribute holding other text", async () => {
    const { app } = appWithSpan(CONTENT);

    await saveAs({ app, params: { "app.x": "1" } });

    expect(await storedParams(app)).toMatchObject({ app: { tier: REAL_TIER, x: "1" } });
  });
});

describe("given a reader who may read input and output but not tool calls", () => {
  const TOOL_RESULT = "private tool result";
  const MESSAGES = JSON.stringify([
    { role: "user", content: "What is the weather?" },
    { role: "tool", tool_call_id: "call_1", content: TOOL_RESULT },
  ]);
  const toolSpan = {
    "langwatch.span.type": "tool",
    "gen_ai.tool.call.arguments": '{"query":"private tool question"}',
    "gen_ai.tool.call.result": TOOL_RESULT,
  };

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses an edit beside a tool call's placeholder and stores nothing", async () => {
    const { app } = appWithSpan(toolSpan);

    const error = await refusalOf(
      saveAs({ app, viewer: "toolsHidden", params: { "gen_ai.usage.cost": 0.7 } }),
    );

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(error)).not.toContain("private tool");
    expect(await storedParams(app)).toBeUndefined();
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a save holding a tool call's placeholder inside a message text", async () => {
    const { app } = appWithSpan({ "gen_ai.input.messages": MESSAGES });

    const error = await refusalOf(
      saveAs({
        app,
        viewer: "toolsHidden",
        params: { app: null, "gen_ai.request.temperature": 0.7 },
      }),
    );

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(error)).not.toContain(TOOL_RESULT);
    expect(await storedParams(app)).toBeUndefined();
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("stores an edit typed over every placeholder, and answers without tool text", async () => {
    const { app } = appWithSpan(toolSpan);
    const toolTyped = { "gen_ai.tool.call.arguments": "{}", "gen_ai.tool.call.result": "none" };

    const answer = await saveAs({
      app,
      viewer: "toolsHidden",
      params: { app: null, "gen_ai.request.temperature": 0.7, ...toolTyped },
    });

    expect(JSON.stringify(answer)).not.toContain("private tool");
    expect(await storedParams(app)).toMatchObject({
      gen_ai: { request: { temperature: 0.7 }, tool: { call: { arguments: "{}" } } },
    });
  });

  const TOOL_TOLD = `The weather tool said ${SHOWN}, reworded`;
  const saveWith = ({ app, patch }: { app: TraceModule; patch: Partial<TraceEditOverlayPatch> }) =>
    app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "toolsHidden",
      patch: { version: 1, spans: [], deletedSpanIds: [], ...patch },
    });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a trace input saved as its shown placeholder, storing nothing", async () => {
    const { app, editOverlay } = appWithSpan(toolSpan, {}, { computedInput: TOOL_RESULT });

    const error = await refusalOf(saveWith({ app, patch: { trace: { input: { value: SHOWN } } } }));

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(error)).not.toContain(TOOL_RESULT);
    expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a span input quoting a placeholder in longer text, storing nothing", async () => {
    const { app, editOverlay } = appWithSpan(toolSpan);
    const input = { type: "text" as const, value: TOOL_TOLD };
    const patch = { spans: [{ spanId: SPAN_ID, input }] };

    const error = await refusalOf(saveWith({ app, patch }));

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(error)).not.toContain("private tool");
    expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a content placeholder when the original trace can't be read", async () => {
    const { app, editOverlay } = appWithSpan(toolSpan, {}, { computedInput: TOOL_RESULT });
    vi.spyOn(app, "findTrace").mockResolvedValue(undefined);

    const error = await refusalOf(saveWith({ app, patch: { trace: { input: { value: SHOWN } } } }));

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a span output quoting a placeholder, leaving the stored one as it was", async () => {
    const { app, editOverlay } = appWithSpan(toolSpan);
    await seedCorrection({ editOverlay, params: { app: { x: "1" } } });
    const before = JSON.stringify((await editOverlay.findByTraceId(TARGET))?.patch);
    const output = { type: "text" as const, value: TOOL_TOLD };
    const patch = { spans: [{ spanId: SPAN_ID, output }] };

    const error = await refusalOf(saveWith({ app, patch }));

    expect(error).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify((await editOverlay.findByTraceId(TARGET))?.patch)).toBe(before);
  });

  /** @scenario "A save without placeholders is stored as sent" */
  it("stores a rename and retype of the tool span itself", async () => {
    const { app, editOverlay } = appWithSpan(toolSpan);
    const rename = { spanId: SPAN_ID, name: "weather lookup", type: "tool" as const };

    await saveWith({ app, patch: { spans: [rename] } });

    expect((await editOverlay.findByTraceId(TARGET))?.patch.spans).toEqual([rename]);
  });

  /** @scenario "A save without placeholders is stored as sent" */
  it("stores an attribute edit on another span that holds no tool text", async () => {
    const otherSpan = { "langwatch.span.type": "llm", "gen_ai.request.temperature": 0.2 };
    const { app, editOverlay } = appWithSpan(toolSpan, {}, { otherSpan });

    await saveAs({
      app,
      viewer: "toolsHidden",
      spanId: OTHER_SPAN_ID,
      params: { "gen_ai.request.temperature": 0.7 },
    });

    const stored = (await editOverlay.findByTraceId(TARGET))?.patch.spans;
    expect(stored?.map((span) => span.spanId)).toEqual([OTHER_SPAN_ID]);
    expect(stored?.[0]?.params).toMatchObject({ gen_ai: { request: { temperature: 0.7 } } });
  });
});

describe("given a stored correction holding a value a tools-barred saver is shown as a placeholder", () => {
  const NOTE = "private stored note";
  const seedNote = ({ editOverlay }: { editOverlay: TraceEditOverlayService }) =>
    seedCorrection({ editOverlay, params: { app: { note: NOTE } } });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("stores the saver's attribute edit and keeps the stored value behind its placeholder", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedNote({ editOverlay });

    const answer = await saveAs({
      app,
      viewer: "toolsHidden",
      params: { "gen_ai.request.temperature": 0.7 },
    });

    expect(await storedParams(app)).toEqual({
      app: { note: NOTE },
      gen_ai: { request: { temperature: 0.7 } },
    });
    expect(JSON.stringify(answer)).not.toContain(NOTE);
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("stores what the saver typed over the placeholder", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedNote({ editOverlay });

    await saveAs({ app, viewer: "toolsHidden", params: { "app.note": "mine" } });

    expect(await storedParams(app)).toEqual({ app: { note: "mine" } });
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("stores the input and output a saver also barred by an attribute rule sent", async () => {
    const { app, editOverlay } = appWithSpan();
    const stored = (value: string) => ({ type: "text" as const, value });
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: {
        version: 1,
        spans: [
          {
            spanId: SPAN_ID,
            name: "stored name",
            input: stored("stored input"),
            output: stored("stored output"),
            params: { app: { note: NOTE } },
          },
        ],
        deletedSpanIds: [],
      },
    });
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "toolsAndTierHidden",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const shown = overlay!.patch.spans[0]!;

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "toolsAndTierHidden",
      patch: {
        version: 1,
        spans: [{ ...shown, input: stored("my input"), output: stored("my output") }],
        deletedSpanIds: [],
      },
    });

    const saved = (await editOverlay.findByTraceId(TARGET))?.patch.spans[0];
    expect(saved).toMatchObject({ input: stored("my input"), output: stored("my output") });
    expect(saved?.params).toEqual({ app: { note: NOTE } });
  });
});

describe("given a saver who may not read costs, beside a cost stored under its flat key", () => {
  /** @scenario "The saver reads only the placeholder of a value they saved over" */
  it("answers with the placeholder at that key", async () => {
    const { app, editOverlay } = appWithSpan();
    await seedCorrection({ editOverlay, params: { "gen_ai.usage.cost": 0.9 } });
    const params = { "gen_ai.usage.cost": "[REDACTED]" };

    const answer = await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "costsHidden",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, params }], deletedSpanIds: [] },
    });

    expect(await storedParams(app)).toEqual({ "gen_ai.usage.cost": 0.9 });
    expect(answer.patch.spans[0]?.params).toEqual(params);
  });
});

describe("given a hidden attribute quoting captured output inside JSON text", () => {
  /** @scenario "A save is refused when a placeholder stands for a value the correction doesn't hold" */
  it("refuses the placeholder and stores nothing", async () => {
    const quoted = 'the "secret" answer';
    const { app } = appWithSpan({
      ...CONTENT,
      "langwatch.output": quoted,
      "app.echo_out": JSON.stringify({ text: quoted }),
    });

    const refusal = await refusalOf(
      saveAs({ app, viewer: "echoOutHidden", params: { "app.x": "1" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(refusal)).not.toContain("secret");
    expect(await storedParams(app)).toBeUndefined();
  });
});

describe("given a stored correction of one metadata key", () => {
  /** @scenario "A save keeps a value shown as a placeholder" */
  it("puts back another key's captured value behind its placeholder", async () => {
    const { app, editOverlay } = appWithSpan({}, { "metadata.customer_tier": "vip" });
    const trace = (metadata: Record<string, unknown>) => ({ trace: { metadata } });
    const patchWith = (metadata: Record<string, unknown>) => ({
      version: 1 as const,
      ...trace(metadata),
      spans: [],
      deletedSpanIds: [],
    });
    await editOverlay.upsert({ ...TARGET, userId: "admin", patch: patchWith({ plan: "pro" }) });

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: "metadataHidden",
      patch: patchWith({ customer_tier: SHOWN, plan: "pro" }),
    });

    const stored = await editOverlay.findByTraceId(TARGET);
    expect(stored?.patch.trace?.metadata).toEqual({ customer_tier: "vip", plan: "pro" });
  });
});

describe("given a reader who may not read the system prompt", () => {
  const SYSTEM = { "gen_ai.system_instructions": "You are the private helper" };

  /** @scenario "A placeholder with no value to put back refuses the save" */
  it("refuses an edit beside the system prompt's placeholder and stores nothing", async () => {
    const { app } = appWithSpan(SYSTEM);

    const refusal = await refusalOf(
      saveAs({ app, viewer: "systemHidden", params: { "gen_ai.request.temperature": 0.7 } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(refusal)).not.toContain("private helper");
    expect(await storedParams(app)).toBeUndefined();
  });

  /** @scenario "A placeholder anywhere else is kept as typed" */
  it("stores the edit when they type over the system prompt's placeholder", async () => {
    const { app } = appWithSpan(SYSTEM);

    await saveAs({
      app,
      viewer: "systemHidden",
      params: { "gen_ai.system_instructions": "Be brief", "gen_ai.request.temperature": 0.7 },
    });

    expect(await storedParams(app)).toMatchObject({
      gen_ai: { system_instructions: "Be brief", request: { temperature: 0.7 } },
    });
  });
});

describe.each<[Viewer, string, Record<string, unknown>, string]>([
  [
    "outputBarred",
    "stored corrected answer",
    { output: { messages: [{ role: "assistant", content: "stored corrected answer" }] } },
    "[REDACTED] (visible to members of this project)",
  ],
  [
    "systemHidden",
    "stored corrected system prompt",
    { system_instructions: "stored corrected system prompt" },
    SHOWN,
  ],
])(
  "given a stored correction holding text a %s reader may not read",
  (viewer, text, hidden, placeholder) => {
    /** @scenario "A correction stored earlier is hidden when it is opened" */
    it("shows them only the placeholder when they open it, without anyone saving again", async () => {
      const { app, editOverlay } = appWithSpan();
      const params = { gen_ai: { ...hidden, request: { temperature: 0.2 } } };
      await seedCorrection({ editOverlay, params });

      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      const corrected = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: viewer,
        withEditOverlay: true,
      });

      expect(JSON.stringify({ overlay, corrected })).not.toContain(text);
      expect(JSON.stringify(overlay)).toContain(placeholder);
      expect(JSON.stringify(corrected)).toContain(placeholder);
      expect(await storedParams(app)).toEqual(params);
    });

    /** @scenario "A save beside a hidden corrected output or system attribute keeps its stored text" */
    it("keeps the stored text and their edit, and shows them only the placeholder", async () => {
      const { app, editOverlay } = appWithSpan();
      await seedCorrection({
        editOverlay,
        params: { gen_ai: { ...hidden, request: { temperature: 0.2 } } },
      });

      const answer = await saveAs({ app, viewer, params: { "gen_ai.request.top_p": 0.9 } });

      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      const corrected = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: viewer,
        withEditOverlay: true,
      });
      expect(JSON.stringify({ answer, overlay, corrected })).not.toContain(text);
      expect(JSON.stringify(overlay)).toContain(placeholder);
      expect(await storedParams(app)).toEqual({
        gen_ai: { ...hidden, request: { temperature: 0.2, top_p: 0.9 } },
      });
    });
  },
);

describe("given a hidden attribute that holds a short word of the captured output", () => {
  /** @scenario "A save is refused when a placeholder stands for a value the correction doesn't hold" */
  it("refuses an edit beside its placeholder", async () => {
    const { app } = appWithSpan({
      ...CONTENT,
      "langwatch.output": REAL_TIER,
      "app.echo_out": `${REAL_TIER} member`,
    });

    const refusal = await refusalOf(
      saveAs({ app, viewer: "echoOutHidden", params: { "app.x": "1" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
  });
});

type Params = Record<string, unknown>;
type ChangeCase = [string, (params: Params) => void];
const RESULT_ONE = "private result one";
const RESULT_TWO = "private result two";
const WRAPPED = "private wrapped text";
const TOOL_PARAMS: Params = {
  gen_ai: {
    request: { temperature: 0.2 },
    input: {
      messages: [
        { role: "user", content: "What is the weather?" },
        { role: "tool", tool_call_id: "call_1", content: RESULT_ONE },
        { role: "tool", tool_call_id: "call_2", content: RESULT_TWO },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_1", content: RESULT_ONE }],
        },
      ],
    },
  },
  "langwatch.input": { type: "raw", value: WRAPPED },
};
const messagesIn = (params: Params) =>
  ((params.gen_ai as Params).input as Params).messages as Params[];
const AROUND_A_TOOL_CALL: [string, (params: Params) => void][] = [
  [
    "a tool message's role",
    (params) => {
      const messages = messagesIn(params);
      messages[1] = { role: "user", content: messages[1]!.content };
    },
  ],
  [
    "a tool_result part's type",
    (params) => {
      const parts = messagesIn(params)[3]!.content as Params[];
      parts[0] = { type: "text", content: parts[0]!.content };
    },
  ],
  [
    "a wrapper's type",
    (params) => {
      const wrapper = params["langwatch.input"] as Params;
      wrapper.type = wrapper.type === "text" ? "json" : "text";
    },
  ],
  [
    "the order of two tool messages",
    (params) => {
      const messages = messagesIn(params);
      [messages[1], messages[2]] = [messages[2]!, messages[1]!];
    },
  ],
];
const SYSTEM_MESSAGES = [
  { role: "system" as const, content: "private message" },
  { role: "user" as const, content: "What is the weather?" },
];
const SYSTEM_TEXT = JSON.stringify(SYSTEM_MESSAGES);
const inputHolding = (input: TraceEditSpanPatch["input"]): TraceEditOverlayPatch => ({
  version: 1,
  spans: [{ spanId: SPAN_ID, input }],
  deletedSpanIds: [],
});
const traceInputHolding = (value: string): TraceEditOverlayPatch => ({
  version: 1,
  trace: { input: { value } },
  spans: [],
  deletedSpanIds: [],
});
/** Corrected inputs holding a system message as JSON text, by the kind of target they are on. */
const SYSTEM_MESSAGE_AS_TEXT: ["trace" | "span", string, TraceEditOverlayPatch][] = [
  ["trace", "a trace input", traceInputHolding(SYSTEM_TEXT)],
  [
    "trace",
    "a trace input wrapping the messages",
    traceInputHolding(JSON.stringify({ messages: SYSTEM_MESSAGES })),
  ],
  ["trace", "a trace input quoted twice", traceInputHolding(JSON.stringify(SYSTEM_TEXT))],
  ["span", "a span's text input", inputHolding({ type: "text", value: SYSTEM_TEXT })],
  ["span", "a span's raw input", inputHolding({ type: "raw", value: SYSTEM_TEXT })],
];
const EDIT_ELSEWHERE: [string, (params: Params) => void] = [
  "another attribute",
  (params) => {
    ((params.gen_ai as Params).request as Params).temperature = 0.7;
  },
];

describe("given a suggestion on the input or output of a trace or a span", () => {
  type Field = TraceSuggestionTarget["field"];
  const text = (value: string) => ({ type: "text" as const, value });
  const STORED: TraceEditOverlayPatch = {
    version: 1,
    trace: { input: { value: "stored trace input" }, output: { value: "stored trace output" } },
    spans: [
      {
        spanId: SPAN_ID,
        name: "stored name",
        input: text("stored span input"),
        output: text("stored span output"),
      },
    ],
    deletedSpanIds: [],
  };
  const seeded = async (patch: TraceEditOverlayPatch = STORED) => {
    const world = appWithSpan(CONTENT);
    await world.editOverlay.upsert({ ...TARGET, userId: "admin", patch });
    return world;
  };
  const targetOf = ({ kind, field }: { kind: string; field: Field }): TraceSuggestionTarget =>
    kind === "trace" ? { kind: "trace", field } : { kind: "span", spanId: SPAN_ID, field };
  const suggest = (input: {
    app: TraceModule;
    viewer: Viewer;
    target: TraceSuggestionTarget;
    text: string;
  }) => {
    const { app, viewer, ...suggestion } = input;
    return app.writeSuggestion({ ...TARGET, userId: viewer, ...suggestion });
  };
  const storedAt = async ({
    editOverlay,
    target,
  }: {
    editOverlay: TraceEditOverlayService;
    target: TraceSuggestionTarget;
  }) => {
    const patch = (await editOverlay.findByTraceId(TARGET))?.patch;
    const holder = target.kind === "trace" ? patch?.trace : patch?.spans[0];
    return holder?.[target.field]?.value;
  };

  describe.each<[Viewer, string, Field]>([
    ["outputBarred", "trace", "output"],
    ["outputBarred", "span", "output"],
    ["inputBarred", "trace", "input"],
    ["inputBarred", "span", "input"],
  ])("when %s suggests on the %s %s", (viewer, kind, field) => {
    const target = targetOf({ kind, field });

    /** @scenario "A suggestion respects its author's view of the correction" */
    it.each([
      ["changes", "my suggestion"],
      ["clears", ""],
    ])("%s nothing in the stored correction", async (_verb, suggested) => {
      const { app, editOverlay } = await seeded();

      const answer = await suggest({ app, viewer, target, text: suggested });

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(STORED);
    });

    /** @scenario "A suggestion changes or takes back a corrected value its author may see" */
    it("replaces it, then removes it, for someone who may see it", async () => {
      const { app, editOverlay } = await seeded();

      const replaced = await suggest({ app, viewer: "admin", target, text: "my suggestion" });
      expect(replaced).toEqual({ outcome: "written" });
      expect(await storedAt({ editOverlay, target })).toBe("my suggestion");

      const removed = await suggest({ app, viewer: "admin", target, text: "" });
      expect(removed).toEqual({ outcome: "written" });
      expect(await storedAt({ editOverlay, target })).toBeUndefined();
    });

    /** @scenario "Suggested text is checked against its author's view" */
    it("stores no placeholder where nothing is corrected yet", async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);

      const answer = await suggest({ app, viewer, target, text: "[REDACTED] edited" });

      expect(answer).toEqual({ outcome: "withheld" });
      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });

    /** @scenario "Suggested text is checked against its author's view" */
    it.each<[string, Viewer, string, boolean]>([
      ["a placeholder from them", viewer, "[REDACTED] edited", true],
      ["other text from them", viewer, "my suggestion", false],
      ["a placeholder from someone who sees all content", "admin", "[REDACTED] edited", false],
    ])("checks %s without storing it", async (_what, userId, suggested, isWithheld) => {
      const { app, editOverlay } = appWithSpan(CONTENT);
      const suggestion = { ...TARGET, userId, target, text: suggested };

      expect(await app.isSuggestionTextWithheld(suggestion)).toBe(isWithheld);
      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });

    /** @scenario "A first suggestion is stored where nothing is corrected yet" */
    it("stores a first suggestion where nothing is corrected yet", async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);

      const answer = await suggest({ app, viewer, target, text: "my suggestion" });

      expect(answer).toEqual({ outcome: "written" });
      expect(await storedAt({ editOverlay, target })).toBe("my suggestion");
    });
  });

  /** @scenario "A suggestion changes or takes back a corrected value its author may see" */
  it("changes the corrected input for someone who may not see the output only", async () => {
    const { app, editOverlay } = await seeded();
    const target = targetOf({ kind: "span", field: "input" });

    await suggest({ app, viewer: "outputBarred", target, text: "my suggestion" });

    expect(await storedAt({ editOverlay, target })).toBe("my suggestion");
    const output = targetOf({ kind: "span", field: "output" });
    expect(await storedAt({ editOverlay, target: output })).toBe("stored span output");
  });

  /** @scenario "Suggested text is checked against its author's view" */
  it("keeps the same text from someone who sees all content", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    const target = targetOf({ kind: "trace", field: "output" });

    await suggest({ app, viewer: "admin", target, text: "[REDACTED] edited" });

    expect(await storedAt({ editOverlay, target })).toBe("[REDACTED] edited");
  });

  /** @scenario "A suggestion leaves corrected chat messages partly hidden from its author" */
  it.each([["my suggestion"], [""]])(
    "leaves corrected chat messages holding a hidden tool message, sent %j",
    async (suggested) => {
      const messages = [
        { role: "user" as const, content: "What is the weather?" },
        { role: "tool" as const, tool_call_id: "call_1", content: "private tool result" },
      ];
      const patch: TraceEditOverlayPatch = {
        version: 1,
        spans: [{ spanId: SPAN_ID, input: { type: "chat_messages", value: messages } }],
        deletedSpanIds: [],
      };
      const { app, editOverlay } = await seeded(patch);
      const before = (await editOverlay.findByTraceId(TARGET))?.patch;
      const target = targetOf({ kind: "span", field: "input" });

      const answer = await suggest({ app, viewer: "toolsHidden", target, text: suggested });

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(before);
    },
  );

  /** @scenario "A suggestion on a span's input keeps a corrected system prompt" */
  it("keeps a corrected system prompt attribute hidden from its author", async () => {
    const params = { gen_ai: { system_instructions: "private system prompt" } };
    const { app, editOverlay } = await seeded({
      version: 1,
      spans: [{ spanId: SPAN_ID, params }],
      deletedSpanIds: [],
    });
    const target = targetOf({ kind: "span", field: "input" });

    await suggest({ app, viewer: "systemHidden", target, text: "my suggestion" });

    expect((await editOverlay.findByTraceId(TARGET))?.patch.spans[0]).toMatchObject({
      params,
      input: { value: "my suggestion" },
    });
  });

  /** @scenario "A suggestion respects its author's view of the correction" */
  it("leaves corrected chat messages holding a system message for a system-barred author", async () => {
    const messages = [
      { role: "system" as const, content: "private system prompt" },
      { role: "user" as const, content: "What is the weather?" },
    ];
    const { app, editOverlay } = await seeded({
      version: 1,
      spans: [{ spanId: SPAN_ID, input: { type: "chat_messages", value: messages } }],
      deletedSpanIds: [],
    });
    const before = (await editOverlay.findByTraceId(TARGET))?.patch;
    const target = targetOf({ kind: "span", field: "input" });

    const answer = await suggest({ app, viewer: "systemHidden", target, text: "my suggestion" });

    expect(answer).toEqual({ outcome: "withheld" });
    expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(before);
  });

  describe.each(SYSTEM_MESSAGE_AS_TEXT)(
    "when a system message is stored as JSON text on the %s, in %s",
    (kind, _where, patch) => {
      const target = targetOf({ kind, field: "input" });

      /** @scenario "A system message stored as JSON text is checked like any other" */
      it.each([
        ["changes", "my suggestion"],
        ["clears", ""],
      ])("%s nothing for a system-barred author", async (_verb, suggested) => {
        const { app, editOverlay } = await seeded(patch);
        const before = (await editOverlay.findByTraceId(TARGET))?.patch;

        const answer = await suggest({ app, viewer: "systemHidden", target, text: suggested });

        expect(answer).toEqual({ outcome: "withheld" });
        expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(before);
      });

      /** @scenario "A system message stored as JSON text is checked like any other" */
      it("is changed by someone who sees it", async () => {
        const { app, editOverlay } = await seeded(patch);

        const answer = await suggest({ app, viewer: "admin", target, text: "my suggestion" });

        expect(answer).toEqual({ outcome: "written" });
        expect(await storedAt({ editOverlay, target })).toBe("my suggestion");
      });
    },
  );

  /** @scenario "A system message stored as JSON text is checked like any other" */
  it.each([
    ["JSON without one", JSON.stringify([{ role: "user", content: "the system is down" }])],
    ["text that is not JSON", 'Their note: {"role": "system"'],
  ])("changes %s for a system-barred author", async (_what, value) => {
    const { app, editOverlay } = await seeded(traceInputHolding(value));
    const target = targetOf({ kind: "trace", field: "input" });

    const answer = await suggest({ app, viewer: "systemHidden", target, text: "my suggestion" });

    expect(answer).toEqual({ outcome: "written" });
    expect(await storedAt({ editOverlay, target })).toBe("my suggestion");
  });

  /** @scenario "A system message stored as JSON text is checked like any other" */
  it("leaves JSON text nested too deeply to check", async () => {
    const value = "[".repeat(1_000) + "]".repeat(1_000);
    const { app, editOverlay } = await seeded(traceInputHolding(value));
    const target = targetOf({ kind: "trace", field: "input" });

    const answer = await suggest({ app, viewer: "systemHidden", target, text: "my suggestion" });

    expect(answer).toEqual({ outcome: "withheld" });
    expect(await storedAt({ editOverlay, target })).toBe(value);
  });

  describe.each(["my suggestion", ""])("when the author's view is not known, sent %j", (sent) => {
    const target = targetOf({ kind: "trace", field: "output" });

    /** @scenario "A suggestion is refused while its author's view is not known" */
    it("changes nothing while the privacy policy is unresolved", async () => {
      const { app, editOverlay } = await seeded();
      vi.spyOn(app, "resolveViewerProtections").mockResolvedValue({
        ...ADMIN,
        policyUnresolved: true,
      });

      const answer = await suggest({ app, viewer: "admin", target, text: sent });

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(STORED);
    });

    /** @scenario "A suggestion is refused while its author's view is not known" */
    it("changes nothing when the view fails to load", async () => {
      const { app, editOverlay } = await seeded();
      const failure = new Error("unavailable");
      vi.spyOn(app, "resolveViewerProtections").mockRejectedValue(failure);

      expect(await refusalOf(suggest({ app, viewer: "admin", target, text: sent }))).toBe(failure);
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(STORED);
    });
  });

  type SuggestionWrite =
    | "mergeTraceIOEdit"
    | "removeTraceIOEdit"
    | "mergeSpanFieldEdit"
    | "removeSpanFieldEdit";

  /** Saves `patches`, one before each write of the suggestion, as another reviewer would. */
  const savedBeforeEachWrite = ({
    editOverlay,
    write,
    patches,
  }: {
    editOverlay: TraceEditOverlayService;
    write: SuggestionWrite;
    patches: TraceEditOverlayPatch[];
  }) => {
    const writes = editOverlay as Record<SuggestionWrite, (input: unknown) => Promise<unknown>>;
    const store = writes[write].bind(editOverlay);
    const spy = vi.spyOn(writes, write);
    for (const patch of patches) {
      spy.mockImplementationOnce(async (input) => {
        await editOverlay.upsert({ ...TARGET, userId: "admin", patch });
        return store(input);
      });
    }
  };

  describe.each<[SuggestionWrite, string, string]>([
    ["mergeTraceIOEdit", "trace", "my suggestion"],
    ["removeTraceIOEdit", "trace", ""],
    ["mergeSpanFieldEdit", "span", "my suggestion"],
    ["removeSpanFieldEdit", "span", ""],
  ])("when the correction is saved just before %s on a %s, sent %j", (write, kind, sent) => {
    const target = targetOf({ kind, field: "output" });

    /** @scenario "A suggestion is stored only over the correction it was checked against" */
    it("checks once more, and leaves a value its author does not see", async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);
      savedBeforeEachWrite({ editOverlay, write, patches: [STORED] });

      const answer = await suggest({ app, viewer: "outputBarred", target, text: sent });

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(STORED);
    });

    /** @scenario "A suggestion is stored only over the correction it was checked against" */
    it("checks once more, and is stored beside the other change its author sees", async () => {
      const { app, editOverlay } = await seeded();
      const patches = [{ ...STORED, deletedSpanIds: ["span-noise"] }];
      savedBeforeEachWrite({ editOverlay, write, patches });

      const answer = await suggest({ app, viewer: "admin", target, text: sent });

      expect(answer).toEqual({ outcome: "written" });
      expect(await storedAt({ editOverlay, target })).toBe(sent || undefined);
      const stored = (await editOverlay.findByTraceId(TARGET))?.patch;
      expect(stored?.deletedSpanIds).toEqual(["span-noise"]);
    });

    /** @scenario "A suggestion is stored only over the correction it was checked against" */
    it("reports a second change instead of storing over it", async () => {
      const { app, editOverlay } = await seeded();
      const last = { ...STORED, deletedSpanIds: ["span-last"] };
      const patches = [{ ...STORED, deletedSpanIds: ["span-noise"] }, last];
      savedBeforeEachWrite({ editOverlay, write, patches });

      const answer = await suggest({ app, viewer: "admin", target, text: sent });

      expect(answer).toEqual({ outcome: "changed" });
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(last);
    });
  });
});

describe("given a stored correction someone deletes", () => {
  const RENAMED: TraceEditOverlayPatch = {
    version: 1,
    spans: [{ spanId: SPAN_ID, name: "stored name" }],
    deletedSpanIds: ["span-noise"],
  };
  const spanHolding = (span: Omit<TraceEditSpanPatch, "spanId">): TraceEditOverlayPatch => ({
    ...RENAMED,
    spans: [{ spanId: SPAN_ID, ...span }],
  });
  const seeded = async (patch: TraceEditOverlayPatch) => {
    const world = appWithSpan(CONTENT);
    await world.editOverlay.upsert({ ...TARGET, userId: "admin", patch });
    return world;
  };
  const deleteAs = ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    app.deleteTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: viewer });
  const saveEmptyAs = ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: viewer,
      patch: { version: 1, spans: [], deletedSpanIds: [] },
    });
  const text = (value: string) => ({ type: "text" as const, value });
  const chat = (role: "tool" | "system") => ({
    type: "chat_messages" as const,
    value: [
      { role: "user" as const, content: "What is the weather?" },
      { role, content: "private message" },
    ],
  });

  type PartlySeen = [Viewer, string, string, TraceEditOverlayPatch];
  const PARTLY_SEEN: PartlySeen[] = [
    [
      "outputBarred",
      "a trace output",
      "output",
      { ...RENAMED, trace: { output: { value: "private" } } },
    ],
    [
      "inputBarred",
      "a trace input",
      "input",
      { ...RENAMED, trace: { input: { value: "private" } } },
    ],
    ["outputBarred", "a span output", "output", spanHolding({ output: text("private") })],
    ["inputBarred", "a span input", "input", spanHolding({ input: text("private") })],
    [
      "outputBarred",
      "a copy of the captured output",
      "params",
      spanHolding({ params: { app: { quoted: ANSWER } } }),
    ],
    ["toolsHidden", "a tool message", "input", spanHolding({ input: chat("tool") })],
    ["systemHidden", "a system message", "input", spanHolding({ input: chat("system") })],
    ...SYSTEM_MESSAGE_AS_TEXT.map(([, where, patch]): PartlySeen => [
      "systemHidden",
      `a system message as JSON text in ${where}`,
      "input",
      patch,
    ]),
    [
      "systemHidden",
      "a system prompt",
      "params",
      spanHolding({ params: { gen_ai: { system_instructions: "private" } } }),
    ],
    [
      "member",
      "a restricted attribute",
      "params",
      spanHolding({ params: { app: { tier: "private" } } }),
    ],
    [
      "metadataHidden",
      "a restricted metadata key",
      "metadata",
      { ...RENAMED, trace: { metadata: { customer_tier: "private" } } },
    ],
    [
      "costsHidden",
      "a cost",
      "params",
      spanHolding({ params: { gen_ai: { usage: { cost: 9.99 } } } }),
    ],
  ];

  describe.each(PARTLY_SEEN)("when %s deletes one holding %s", (viewer, _holds, field, patch) => {
    /** @scenario "Deleting a correction respects its reader's view of it" */
    it(`is refused, naming the ${field}, and nothing is removed`, async () => {
      const { app, editOverlay } = await seeded(patch);
      const before = (await editOverlay.findByTraceId(TARGET))?.patch;

      const refusal = await refusalOf(deleteAs({ app, viewer }));

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field } });
      expect(JSON.stringify(refusal)).not.toMatch(/private|9\.99/);
      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(before);
    });

    /** @scenario "Deleting a correction respects its reader's view of it" */
    it("is deleted by someone who sees all of it", async () => {
      const { app, editOverlay } = await seeded(patch);

      await deleteAs({ app, viewer: "admin" });

      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });
  });

  describe.each(PARTLY_SEEN.filter(([viewer]) => viewer === "systemHidden"))(
    "when %s sends an empty save over one holding %s",
    (viewer, _holds, _field, patch) => {
      /** @scenario "A save left empty for the saver keeps what they weren't shown" */
      it("keeps that value stored", async () => {
        const { app, editOverlay } = await seeded(patch);
        const before = (await editOverlay.findByTraceId(TARGET))!.patch;

        await saveEmptyAs({ app, viewer });

        const stored = (await editOverlay.findByTraceId(TARGET))?.patch;
        expect(stored).toEqual({ ...before, deletedSpanIds: [] });
      });

      /** @scenario "Deleting a correction respects its reader's view of it" */
      it("is removed for someone who sees all of it", async () => {
        const { app, editOverlay } = await seeded(patch);

        await saveEmptyAs({ app, viewer: "admin" });

        expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
      });
    },
  );

  /** @scenario "Deleting a correction respects its reader's view of it" */
  it.each<[Viewer]>([["member"], ["outputBarred"], ["toolsHidden"], ["costsHidden"]])(
    "is deleted by %s when it holds only a rename and a removed step",
    async (viewer) => {
      const { app, editOverlay } = await seeded(RENAMED);

      await deleteAs({ app, viewer });

      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    },
  );

  /** @scenario "Deleting a correction respects its reader's view of it" */
  it("is kept when the reader's view fails to load", async () => {
    const { app, editOverlay } = await seeded(RENAMED);
    vi.spyOn(app, "resolveViewerProtections").mockRejectedValue(new Error("unavailable"));

    expect(await refusalOf(deleteAs({ app, viewer: "admin" }))).toBeInstanceOf(Error);
    expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(RENAMED);
  });

  /** @scenario "Deleting a correction respects its reader's view of it" */
  it("is kept when the project's privacy policy could not be resolved", async () => {
    const { app, editOverlay } = await seeded(RENAMED);
    vi.spyOn(app, "resolveViewerProtections").mockResolvedValue({
      ...ADMIN,
      policyUnresolved: true,
    });

    expect(await refusalOf(deleteAs({ app, viewer: "admin" }))).toMatchObject({ code: UNCLEAR });
    expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(RENAMED);
  });

  /** @scenario "A correction is deleted only as it was read" */
  it("is kept when someone else saved it during the check", async () => {
    const { app, editOverlay } = await seeded(RENAMED);
    const newer: TraceEditOverlayPatch = { ...RENAMED, trace: { output: { value: "newer" } } };
    vi.spyOn(app, "resolveViewerProtections").mockImplementation(async () => {
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch: newer });
      return PROTECTIONS.outputBarred!;
    });

    const refusal = await refusalOf(deleteAs({ app, viewer: "outputBarred" }));

    expect(refusal).toMatchObject({ code: "trace_edit_changed_meanwhile", httpStatus: 409 });
    expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(newer);
  });

  it("answers quietly when there is no correction to delete", async () => {
    const { app } = appWithSpan();

    await expect(deleteAs({ app, viewer: "member" })).resolves.toBeUndefined();
  });
});

describe("given a stored correction holding a system message or a system prompt", () => {
  const RENAME: TraceEditSpanPatch = { spanId: OTHER_SPAN_ID, name: "my name" };
  const paramsHolding = (params: Params): TraceEditOverlayPatch => ({
    version: 1,
    spans: [{ spanId: SPAN_ID, params }],
    deletedSpanIds: [],
  });
  const metadataHolding = (note: string): TraceEditOverlayPatch => ({
    version: 1,
    trace: { metadata: { note, plan: "pro" } },
    spans: [],
    deletedSpanIds: [],
  });
  const PROMPT = { system_instructions: "private prompt", request: { temperature: 0.2 } };
  const withRename = (patch: TraceEditOverlayPatch): TraceEditOverlayPatch => ({
    ...patch,
    spans: [...patch.spans, RENAME],
  });
  const seeded = async (patch: TraceEditOverlayPatch) => {
    const world = appWithSpan();
    await world.editOverlay.upsert({ ...TARGET, userId: "admin", patch });
    const storedPatch = async () => {
      const stored = (await world.editOverlay.findByTraceId(TARGET))!.patch;
      const spans = stored.spans.toSorted((a, b) => a.spanId.localeCompare(b.spanId));
      return { ...stored, spans };
    };
    return { ...world, storedPatch };
  };
  const save = (input: { app: TraceModule; viewer: Viewer; patch: TraceEditOverlayPatch }) =>
    input.app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: input.viewer,
      patch: input.patch,
    });
  const shownTo = async ({ app, viewer }: { app: TraceModule; viewer: Viewer }) => {
    const authorization = ownProof({ projectId: TARGET.projectId });
    const read = { ...TARGET, viewerUserId: viewer, authorization };
    return (await app.readTraceEditOverlayForViewer(read)).overlay!.patch;
  };

  type Held = [string, string, TraceEditOverlayPatch, TraceEditOverlayPatch];
  describe.each<Held>([
    [
      "a span input",
      "input",
      inputHolding({ type: "chat_messages", value: SYSTEM_MESSAGES }),
      inputHolding({ type: "text", value: "mine" }),
    ],
    ["a trace input", "input", traceInputHolding(SYSTEM_TEXT), traceInputHolding("mine")],
    [
      "a system prompt attribute",
      "params",
      paramsHolding({ gen_ai: PROMPT }),
      paramsHolding({ gen_ai: { ...PROMPT, system_instructions: "mine" } }),
    ],
    [
      "a messages attribute",
      "params",
      paramsHolding({ gen_ai: { input: { messages: SYSTEM_MESSAGES } } }),
      paramsHolding({ gen_ai: { input: { messages: "mine" } } }),
    ],
    ["a metadata value", "metadata", metadataHolding(SYSTEM_TEXT), metadataHolding("mine")],
  ])("when it is %s", (_where, field, held, changed) => {
    /** @scenario "A save keeps a stored system message its saver may not see" */
    it("keeps it when the save sends it back as shown beside another change", async () => {
      const { app, storedPatch } = await seeded(held);
      const shown = await shownTo({ app, viewer: "systemHidden" });
      expect(JSON.stringify(shown)).not.toContain("private");

      await save({ app, viewer: "systemHidden", patch: withRename(shown) });

      expect(await storedPatch()).toEqual(withRename(held));
    });

    /** @scenario "A save keeps a stored system message its saver may not see" */
    it("refuses a save that changes it, and keeps what is stored", async () => {
      const { app, storedPatch } = await seeded(held);

      const refusal = await refusalOf(
        save({ app, viewer: "systemHidden", patch: withRename(changed) }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field } });
      expect(JSON.stringify(refusal)).not.toContain("private");
      expect(await storedPatch()).toEqual(held);
    });

    /** @scenario "A save keeps a stored system message its saver may not see" */
    it("is replaced by the save of someone who sees it", async () => {
      const { app, storedPatch } = await seeded(held);

      await save({ app, viewer: "admin", patch: withRename(changed) });

      expect(await storedPatch()).toEqual(withRename(changed));
    });
  });

  const USER_MESSAGES = SYSTEM_MESSAGES.slice(1);
  /** @scenario "A corrected attribute or metadata value reads without its system message" */
  it.each<[string, TraceEditOverlayPatch, TraceEditOverlayPatch]>([
    [
      "messages in an attribute",
      paramsHolding({ gen_ai: { input: { messages: SYSTEM_MESSAGES } } }),
      paramsHolding({ gen_ai: { input: { messages: USER_MESSAGES } } }),
    ],
    [
      "an attribute that is one message",
      paramsHolding({ gen_ai: { prompt: { first: SYSTEM_MESSAGES[0] } } }),
      paramsHolding({ gen_ai: { prompt: { first: SHOWN } } }),
    ],
    [
      "metadata as JSON text",
      metadataHolding(SYSTEM_TEXT),
      metadataHolding(JSON.stringify(USER_MESSAGES)),
    ],
    [
      "metadata wrapping the messages",
      metadataHolding(JSON.stringify({ messages: SYSTEM_MESSAGES })),
      metadataHolding(SHOWN),
    ],
  ])("reads %s without it, alone and over the trace", async (_where, held, read) => {
    const { app } = await seeded(held);

    const shown = await shownTo({ app, viewer: "systemHidden" });
    const target = { ...TARGET, withEditOverlay: true };
    const corrected = await app.getTraceForViewer({ ...target, viewerUserId: "systemHidden" });

    expect(shown).toEqual(read);
    expect(JSON.stringify(corrected)).not.toContain("private");
    expect(await shownTo({ app, viewer: "admin" })).toEqual(held);
  });

  /** @scenario "A save keeps a stored system message its saver may not see" */
  it.each<[string, TraceEditOverlayPatch]>([
    ["a span input", inputHolding({ type: "chat_messages", value: SYSTEM_MESSAGES })],
    ["a trace input", traceInputHolding(SYSTEM_TEXT)],
    ["a span's params", paramsHolding({ gen_ai: PROMPT })],
  ])("keeps %s the save leaves out beside another change", async (_where, held) => {
    const { app, storedPatch } = await seeded(held);

    await save({
      app,
      viewer: "systemHidden",
      patch: { version: 1, spans: [RENAME], deletedSpanIds: [] },
    });

    expect(await storedPatch()).toEqual(withRename(held));
  });

  /** @scenario "A save keeps a stored system message its saver may not see" */
  it("keeps a system prompt left out of the params, beside a changed attribute", async () => {
    const { app, storedPatch } = await seeded(paramsHolding({ gen_ai: PROMPT }));
    const request = { temperature: 0.7 };

    await save({ app, viewer: "systemHidden", patch: paramsHolding({ gen_ai: { request } }) });

    expect(await storedPatch()).toEqual(paramsHolding({ gen_ai: { ...PROMPT, request } }));
  });

  /** @scenario "A save keeps a stored system message its saver may not see" */
  it("keeps it and the other attribute edits when its changed span is deleted", async () => {
    const { app, storedPatch } = await seeded(paramsHolding({ gen_ai: PROMPT }));
    const request = { temperature: 0.7 };
    const changed = paramsHolding({ gen_ai: { system_instructions: "mine", request } });

    await save({
      app,
      viewer: "systemHidden",
      patch: { ...changed, deletedSpanIds: [SPAN_ID] },
    });

    const kept = paramsHolding({ gen_ai: { ...PROMPT, request } });
    expect(await storedPatch()).toEqual({ ...kept, deletedSpanIds: [SPAN_ID] });
  });

  /** @scenario "An edit beside a hidden system message keeps the message" */
  it.each<[string, (temperature: number) => Params]>([
    ["nested", (temperature) => ({ app: { messages: SYSTEM_MESSAGES, temperature } })],
    ["flat", (value) => ({ "app.messages": SYSTEM_MESSAGES, "app.temperature": value })],
  ])("keeps it beside an edit of its neighbour in a %s record", async (shape, holding) => {
    const { app, storedPatch } = await seeded(paramsHolding(holding(0.2)));
    const change = (params: Params) => {
      if (shape === "flat") params["app.temperature"] = 0.7;
      else (params.app as Params).temperature = 0.7;
    };

    await saveShownAs({ app, viewer: "systemHidden", change });

    expect(await storedPatch()).toEqual(paramsHolding(holding(0.7)));
  });
});

describe("given a captured system message and no correction yet", () => {
  const seeded = async (extra: Params = {}) => {
    const world = appWithSpan(
      { "gen_ai.input.messages": SYSTEM_TEXT, ...extra },
      { "metadata.note": SYSTEM_TEXT },
    );
    const trace = await world.app.getTraceForViewer({ ...TARGET, viewerUserId: "admin" });
    const captured = trace.spans.find((span) => span.span_id === SPAN_ID)!.params as Params;
    const storedPatch = async () => (await world.editOverlay.findByTraceId(TARGET))?.patch;
    return { ...world, captured, note: trace.metadata.note, storedPatch };
  };
  /** A captured value as the drawer shows it to someone who may not see system messages. */
  const withoutSystem = (held: unknown) => {
    const shown = SYSTEM_MESSAGES.slice(1);
    return typeof held === "string" ? JSON.stringify(shown) : shown;
  };
  /** The captured attributes with another temperature, and their messages changed. */
  const edited = ({ captured, change }: { captured: Params; change?: (input: Params) => void }) => {
    const params = structuredClone(captured);
    EDIT_ELSEWHERE[1](params);
    change?.((params.gen_ai as Params).input as Params);
    return params;
  };
  const save = ({
    app,
    viewer = "systemHidden",
    ...edits
  }: {
    app: TraceModule;
    viewer?: Viewer;
    name?: string;
    params?: Params;
    metadata?: Params | null;
  }) => {
    const { metadata, ...spanEdits } = edits;
    const patch: TraceEditOverlayPatch = {
      version: 1,
      ...(metadata === undefined ? {} : { trace: { metadata } }),
      spans: Object.keys(spanEdits).length > 0 ? [{ spanId: SPAN_ID, ...spanEdits }] : [],
      deletedSpanIds: [],
    };
    return app.saveTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: viewer, patch });
  };
  const asShown = (input: Params) => {
    input.messages = withoutSystem(input.messages);
  };

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it.each<[string, (input: Params) => void]>([
    ["sent back as shown", (input) => (input.messages = withoutSystem(input.messages))],
    ["left out", (input) => delete input.messages],
  ])("keeps the messages %s, beside another change", async (_how, change) => {
    const { app, captured, storedPatch } = await seeded();

    const answer = await save({ app, params: edited({ captured, change }) });

    expect((await storedPatch())?.spans[0]?.params).toEqual(edited({ captured }));
    expect(JSON.stringify(answer)).not.toContain("private");
  });

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it("keeps a metadata value sent back as shown, beside another change", async () => {
    const { app, note, storedPatch } = await seeded();

    const answer = await save({ app, metadata: { note: withoutSystem(note), plan: "pro" } });

    expect((await storedPatch())?.trace?.metadata).toEqual({ note, plan: "pro" });
    expect(JSON.stringify(answer)).not.toContain("private");
  });

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it("refuses other messages sent over them, and stores nothing", async () => {
    const { app, captured, storedPatch } = await seeded();
    const change = (input: Params) => {
      input.messages = "mine";
    };

    const refusal = await refusalOf(save({ app, params: edited({ captured, change }) }));

    expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field: "params" } });
    expect(JSON.stringify(refusal)).not.toContain("private");
    expect(await storedPatch()).toBeUndefined();
  });

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it.each<[string, Params | null]>([
    ["changes the metadata value", { note: "mine" }],
    ["removes the metadata value", { note: null }],
    ["clears the metadata", null],
  ])("refuses a save that %s, and stores nothing", async (_what, metadata) => {
    const { app, storedPatch } = await seeded();

    const refusal = await refusalOf(save({ app, metadata }));

    expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field: "metadata" } });
    expect(JSON.stringify(refusal)).not.toContain("private");
    expect(await storedPatch()).toBeUndefined();
  });

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it("stores a save as sent when it corrects no value holding one", async () => {
    const { app, storedPatch } = await seeded();

    await save({ app, metadata: { plan: "pro" } });

    expect((await storedPatch())?.trace?.metadata).toEqual({ plan: "pro" });
  });

  /** @scenario "A first save keeps a captured system message its saver may not see" */
  it("stores the removal by someone who sees them", async () => {
    const { app, captured, storedPatch } = await seeded();
    const params = edited({ captured, change: (input) => delete input.messages });

    await save({ app, viewer: "admin", params, metadata: { note: null } });

    expect((await storedPatch())?.spans[0]?.params).toEqual(params);
    expect((await storedPatch())?.trace?.metadata).toEqual({ note: null });
  });

  describe("when the span was renamed in an earlier save", () => {
    const name = "my name";

    /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
    it("keeps the messages sent back as shown, beside another change", async () => {
      const { app, captured, storedPatch } = await seeded();
      await save({ app, name });

      const answer = await save({ app, name, params: edited({ captured, change: asShown }) });

      expect((await storedPatch())?.spans).toEqual([
        { spanId: SPAN_ID, name, params: edited({ captured }) },
      ]);
      expect(JSON.stringify(answer)).not.toContain("private");
    });

    /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
    it("refuses other messages sent over them, and keeps what is stored", async () => {
      const { app, captured, storedPatch } = await seeded();
      await save({ app, name });
      const change = (input: Params) => {
        input.messages = "mine";
      };

      const refusal = await refusalOf(save({ app, name, params: edited({ captured, change }) }));

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
      expect(JSON.stringify(refusal)).not.toContain("private");
      expect((await storedPatch())?.spans).toEqual([{ spanId: SPAN_ID, name }]);
    });

    /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
    it("stores exactly what someone who sees them sends", async () => {
      const { app, captured, storedPatch } = await seeded();
      await save({ app, viewer: "admin", name });
      const params = edited({ captured, change: (input) => delete input.messages });

      await save({ app, viewer: "admin", name, params, metadata: { note: null } });

      expect((await storedPatch())?.spans).toEqual([{ spanId: SPAN_ID, name, params }]);
      expect((await storedPatch())?.trace?.metadata).toEqual({ note: null });
    });
  });

  /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
  it("leaves messages removed by someone who sees them removed", async () => {
    const { app, captured, storedPatch } = await seeded();
    const params = edited({ captured, change: (input) => delete input.messages });
    await save({ app, viewer: "admin", params });

    await save({ app, name: "my name", params });

    expect((await storedPatch())?.spans).toEqual([{ spanId: SPAN_ID, name: "my name", params }]);
  });

  describe("when another metadata key was corrected in an earlier save", () => {
    /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
    it("keeps the metadata value sent back as shown", async () => {
      const { app, note, storedPatch } = await seeded();
      await save({ app, metadata: { plan: "pro" } });

      const answer = await save({ app, metadata: { plan: "team", note: withoutSystem(note) } });

      expect((await storedPatch())?.trace?.metadata).toEqual({ plan: "team", note });
      expect(JSON.stringify(answer)).not.toContain("private");
    });

    /** @scenario "A later save keeps a captured system message the correction doesn't hold" */
    it.each<[string, Params | null]>([
      ["changes the metadata value", { plan: "pro", note: "mine" }],
      ["removes the metadata value", { plan: "pro", note: null }],
      ["clears the metadata", null],
    ])("refuses a save that %s, and keeps what is stored", async (_what, metadata) => {
      const { app, storedPatch } = await seeded();
      await save({ app, metadata: { plan: "pro" } });

      const refusal = await refusalOf(save({ app, metadata }));

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "metadata" } });
      expect((await storedPatch())?.trace?.metadata).toEqual({ plan: "pro" });
    });
  });

  describe("when the message is under a name of the sender's own", () => {
    const APP = { "app.messages": SYSTEM_TEXT, "app.temperature": 0.2 };
    const withApp = ({ captured, edits }: { captured: Params; edits: Params }) => ({
      ...captured,
      app: { ...(captured.app as Params), ...edits },
    });
    /** The attributes as shown to someone who may not see system messages, with their edits. */
    const sentWith = ({ captured, edits }: { captured: Params; edits: Params }) => {
      const params = structuredClone(captured);
      asShown((params.gen_ai as Params).input as Params);
      asShown(params.app as Params);
      return withApp({ captured: params, edits });
    };

    /** @scenario "An edit beside a hidden system message keeps the message" */
    it("keeps it beside an edit of its neighbour, on a first and a second save", async () => {
      const { app, captured, storedPatch } = await seeded(APP);

      await save({ app, params: sentWith({ captured, edits: { temperature: 0.7 } }) });
      const first = (await storedPatch())?.spans[0]?.params;
      const answer = await saveShownAs({
        app,
        viewer: "systemHidden",
        change: (params) => {
          (params.app as Params).temperature = 0.9;
        },
      });

      expect(first).toEqual(withApp({ captured, edits: { temperature: 0.7 } }));
      expect((await storedPatch())?.spans[0]?.params).toEqual(
        withApp({ captured, edits: { temperature: 0.9 } }),
      );
      expect(JSON.stringify(answer)).not.toContain("private");
    });

    /** @scenario "An edit beside a hidden system message keeps the message" */
    it("refuses a change to the message itself, on a first and a second save", async () => {
      const { app, captured, storedPatch } = await seeded(APP);
      const edits = { temperature: 0.7, messages: "mine" };
      const refused = { code: UNCLEAR, meta: { field: "params" } };

      const first = await refusalOf(save({ app, params: sentWith({ captured, edits }) }));
      expect(first).toMatchObject(refused);
      expect(await storedPatch()).toBeUndefined();

      await save({ app, params: sentWith({ captured, edits: { temperature: 0.7 } }) });
      const second = await refusalOf(save({ app, params: sentWith({ captured, edits }) }));
      expect(second).toMatchObject(refused);
      expect((await storedPatch())?.spans[0]?.params).toEqual(
        withApp({ captured, edits: { temperature: 0.7 } }),
      );
    });
  });
});

describe("given a correction saved from the drawer while someone else saves it", () => {
  const named = (name: string): TraceEditOverlayPatch => ({
    version: 1,
    spans: [{ spanId: SPAN_ID, name }],
    deletedSpanIds: [],
  });

  /** @scenario "A correction is saved only over the one it was checked against" */
  it.each<[string, TraceEditOverlayPatch | null]>([
    ["none was stored", null],
    ["one was stored", named("stored name")],
  ])("is refused when %s at the check, and the newer one is kept", async (_when, stored) => {
    const { app, editOverlay } = appWithSpan();
    if (stored) await editOverlay.upsert({ ...TARGET, userId: "admin", patch: stored });
    const newer = named("newer name");
    const store = editOverlay.upsert.bind(editOverlay);
    vi.spyOn(editOverlay, "upsert").mockImplementationOnce(async (input) => {
      await store({ ...TARGET, userId: "admin", patch: newer });
      return store(input);
    });

    const refusal = await refusalOf(
      app.saveTraceEditOverlayAsViewer({
        ...TARGET,
        viewerUserId: "admin",
        patch: named("my name"),
      }),
    );

    expect(refusal).toMatchObject({ code: "trace_edit_changed_meanwhile", httpStatus: 409 });
    expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(newer);
  });
});

describe("given a stored correction this version can't read", () => {
  // An empty span id has the correction's type, and its schema refuses it when read.
  const UNREADABLE: TraceEditOverlayPatch = {
    version: 1,
    spans: [{ spanId: "", name: "private" }],
    deletedSpanIds: [],
  };
  const MINE: TraceEditOverlayPatch = {
    version: 1,
    trace: { output: { value: "my text" } },
    spans: [],
    deletedSpanIds: [],
  };
  const seeded = async () => {
    const world = appWithSpan(CONTENT);
    await world.overlayRows.upsert({
      ...TARGET,
      userId: "admin",
      patch: UNREADABLE,
    });
    const storedPatch = async () => (await world.overlayRows.findByProjectAndTrace(TARGET))?.patch;
    return { ...world, storedPatch };
  };
  const saveMine = ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    app.saveTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: viewer, patch: MINE });
  const suggestMine = ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    app.writeSuggestion({
      ...TARGET,
      userId: viewer,
      target: { kind: "trace", field: "output" },
      text: "my text",
    });

  /** @scenario "A correction that can't be read is replaced only by someone who sees every value" */
  it("is replaced by the save of someone who sees every value", async () => {
    const { app, storedPatch } = await seeded();

    await saveMine({ app, viewer: "admin" });

    expect(await storedPatch()).toEqual(MINE);
  });

  /** @scenario "A correction that can't be read is replaced only by someone who sees every value" */
  it("is replaced by the suggestion of someone who sees every value", async () => {
    const { app, storedPatch } = await seeded();

    expect(await suggestMine({ app, viewer: "admin" })).toEqual({ outcome: "written" });
    expect(await storedPatch()).toEqual(MINE);
  });

  /** @scenario "A correction that can't be read is deleted only by someone who sees every value" */
  it("is removed when someone who sees every value deletes it", async () => {
    const { app, storedPatch } = await seeded();

    await app.deleteTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: "admin" });

    expect(await storedPatch()).toBeUndefined();
  });

  describe.each<[Viewer, string]>([
    ["inputBarred", "input"],
    ["outputBarred", "output"],
    ["member", "params"],
    ["costsHidden", "params"],
    ["toolsHidden", "params"],
    ["systemHidden", "params"],
  ])("when %s writes over it", (viewer, field) => {
    /** @scenario "A correction that can't be read is deleted only by someone who sees every value" */
    it("refuses the delete and keeps what is stored", async () => {
      const { app, storedPatch } = await seeded();

      const refusal = await refusalOf(
        app.deleteTraceEditOverlayAsViewer({ ...TARGET, viewerUserId: viewer }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field } });
      expect(await storedPatch()).toEqual(UNREADABLE);
    });

    /** @scenario "A correction that can't be read is replaced only by someone who sees every value" */
    it("refuses the save and keeps what is stored", async () => {
      const { app, storedPatch } = await seeded();

      const refusal = await refusalOf(saveMine({ app, viewer }));

      expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field } });
      expect(await storedPatch()).toEqual(UNREADABLE);
    });

    /** @scenario "A correction that can't be read is replaced only by someone who sees every value" */
    it("withholds the suggestion and keeps what is stored", async () => {
      const { app, storedPatch } = await seeded();

      expect(await suggestMine({ app, viewer })).toEqual({ outcome: "withheld" });
      expect(await storedPatch()).toEqual(UNREADABLE);
    });
  });
});

/** What the drawer sends: the stored correction as the viewer read it, its params changed. */
async function saveShownAs({
  app,
  viewer,
  change,
}: {
  app: TraceModule;
  viewer: Viewer;
  change: (params: Params) => void;
}) {
  const { overlay } = await app.readTraceEditOverlayForViewer({
    ...TARGET,
    viewerUserId: viewer,
    authorization: ownProof({ projectId: TARGET.projectId }),
  });
  const shown = overlay!.patch;
  const spans = shown.spans.map((spanPatch) => {
    if (spanPatch.spanId !== SPAN_ID || !spanPatch.params) return spanPatch;
    const params = structuredClone(spanPatch.params);
    change(params);
    return { ...spanPatch, params };
  });
  return app.saveTraceEditOverlayAsViewer({
    ...TARGET,
    viewerUserId: viewer,
    patch: { ...shown, spans },
  });
}

describe("given a stored correction holding tool calls a tools-barred saver reads as placeholders", () => {
  const seeded = async () => {
    const world = appWithSpan();
    await seedCorrection({ editOverlay: world.editOverlay, params: TOOL_PARAMS });
    return world;
  };

  describe.each(AROUND_A_TOOL_CALL)("when the saver changes %s", (_name, change) => {
    /** @scenario "A stored tool call is kept only with the whole attribute around it" */
    it("refuses the save, holds no hidden text and leaves the correction", async () => {
      const { app, editOverlay } = await seeded();
      const before = JSON.stringify(await editOverlay.findByTraceId(TARGET));

      const refusal = await refusalOf(saveShownAs({ app, viewer: "toolsHidden", change }));

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
      expect(JSON.stringify(refusal)).not.toContain("private");
      expect(JSON.stringify(await editOverlay.findByTraceId(TARGET))).toBe(before);
    });
  });

  /** @scenario "A stored tool call is kept only with the whole attribute around it" */
  it("keeps every tool call when the saver edits another attribute", async () => {
    const { app } = await seeded();

    const answer = await saveShownAs({ app, viewer: "toolsHidden", change: EDIT_ELSEWHERE[1] });

    const expected = structuredClone(TOOL_PARAMS);
    EDIT_ELSEWHERE[1](expected);
    expect(await storedParams(app)).toEqual(expected);
    expect(JSON.stringify(answer)).not.toContain("private");
  });

  /** @scenario "A stored tool call is kept only with the whole attribute around it" */
  it("stores the messages the saver typed over every placeholder in them", async () => {
    const { app } = await seeded();
    const typed = [{ role: "user", content: "mine" }];

    await saveShownAs({
      app,
      viewer: "toolsHidden",
      change: (params) => {
        ((params.gen_ai as Params).input as Params).messages = typed;
      },
    });

    expect(await storedParams(app)).toMatchObject({
      gen_ai: { input: { messages: typed } },
      "langwatch.input": { value: WRAPPED },
    });
  });

  /** @scenario "A save beside a tool call's placeholder keeps the tool call or is refused" */
  it("refuses a tool call's placeholder moved to another attribute, leaving the correction", async () => {
    const { app, editOverlay } = await seeded();
    const before = JSON.stringify(await editOverlay.findByTraceId(TARGET));

    const refusal = await refusalOf(
      saveShownAs({
        app,
        viewer: "toolsHidden",
        change: (params) => {
          const placeholder = messagesIn(params)[1]!.content;
          const typed = [{ role: "user", content: "mine" }];
          ((params.gen_ai as Params).input as Params).messages = typed;
          params.app = { moved: placeholder };
        },
      }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, httpStatus: 422, meta: { field: "params" } });
    expect(JSON.stringify(refusal)).not.toContain("private");
    expect(JSON.stringify(await editOverlay.findByTraceId(TARGET))).toBe(before);
  });
});

describe("given a first save by a tools-barred saver of a captured tool message", () => {
  /** @scenario "A stored tool call is kept only with the whole attribute around it" */
  it("refuses a changed role, holding no hidden text and storing nothing", async () => {
    const TOOL_RESULT = "private tool result";
    const captured = [{ role: "tool", tool_call_id: "call_1", content: TOOL_RESULT }];
    const { app, editOverlay } = appWithSpan({ "gen_ai.input.messages": JSON.stringify(captured) });
    const shownTrace = await app.getTraceForViewer({ ...TARGET, viewerUserId: "toolsHidden" });
    const params = structuredClone(
      shownTrace.spans.find((span) => span.span_id === SPAN_ID)?.params ?? {},
    ) as Params;
    const input = (params.gen_ai as Params).input as Params;
    const shown = typeof input.messages === "string" ? JSON.parse(input.messages) : input.messages;
    const asUser = (shown as Params[]).map(({ content }) => ({ role: "user", content }));
    input.messages = typeof input.messages === "string" ? JSON.stringify(asUser) : asUser;

    const refusal = await refusalOf(
      app.saveTraceEditOverlayAsViewer({
        ...TARGET,
        viewerUserId: "toolsHidden",
        patch: { version: 1, spans: [{ spanId: SPAN_ID, params }], deletedSpanIds: [] },
      }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR });
    expect(JSON.stringify(refusal)).not.toContain(TOOL_RESULT);
    expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
  });
});

describe("given a stored correction partly hidden from each kind of saver", () => {
  const STORED_PARAMS: Params = {
    ...TOOL_PARAMS,
    gen_ai: {
      ...(TOOL_PARAMS.gen_ai as Params),
      usage: { cost: 0.9 },
      system_instructions: "private system prompt",
    },
    app: { tier: "private tier", note: "private note" },
  };
  const textsIn = (node: unknown): string[] => {
    if (typeof node === "string") return [node];
    if (typeof node !== "object" || node === null) return [];
    return Object.values(node).flatMap(textsIn);
  };
  const readsOf = async ({ app, viewer }: { app: TraceModule; viewer: Viewer }) => {
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const trace = await app.getTraceForViewer({ ...TARGET, viewerUserId: viewer });
    return JSON.stringify([overlay, trace]);
  };

  describe.each<[Viewer]>([
    ["member"],
    ["appHidden"],
    ["costsHidden"],
    ["toolsHidden"],
    ["toolsAndTierHidden"],
    ["systemHidden"],
    ["metadataHidden"],
  ])("when %s saves", (viewer) => {
    /** @scenario "A stored tool call is kept only with the whole attribute around it" */
    it.each<ChangeCase>([EDIT_ELSEWHERE, ...AROUND_A_TOOL_CALL])(
      "after changing %s, their next read holds no text hidden from them",
      async (_name, change) => {
        const { app, editOverlay } = appWithSpan({}, { "metadata.customer_tier": "vip" });
        await editOverlay.upsert({
          ...TARGET,
          userId: "admin",
          patch: {
            version: 1,
            trace: { metadata: { customer_tier: "private vip", plan: "pro" } },
            spans: [{ spanId: SPAN_ID, params: STORED_PARAMS }],
            deletedSpanIds: [],
          },
        });
        const stored = (await editOverlay.findByTraceId(TARGET))!.patch;
        const shownBefore = await readsOf({ app, viewer });
        const hidden = textsIn(stored).filter((t) => t.length >= 8 && !shownBefore.includes(t));

        const refusal = await refusalOf(saveShownAs({ app, viewer, change }));
        const outcome = refusal === null ? "stored" : (refusal as { code?: unknown }).code;

        expect(["stored", UNCLEAR]).toContain(outcome);
        const shownAfter = await readsOf({ app, viewer });
        expect(hidden.filter((text) => shownAfter.includes(text))).toEqual([]);
      },
    );
  });
});

describe("given a span whose correction the drawer deletes and restores", () => {
  type Original = { params: Record<string, unknown> };
  type CorrectionOf = (original: Original) => Partial<TraceEditOverlayPatch>;
  const CORRECTED_TEMPERATURE = 0.93;

  const twoSpans = () => appWithSpan({}, {}, { otherSpan: { "langwatch.span.type": "tool" } });
  const fullCorrection: CorrectionOf = ({ params }) => ({
    spans: [
      {
        spanId: SPAN_ID,
        name: "renamed step",
        input: { type: "text", value: "corrected question" },
        output: { type: "text", value: "corrected answer" },
        params: mergedParams({
          baseline: params,
          edits: { "gen_ai.request.temperature": CORRECTED_TEMPERATURE },
        }),
      },
    ],
  });
  const withDeletion =
    (correction: CorrectionOf, deletedSpanIds: string[]): CorrectionOf =>
    (original) => ({ ...correction(original), deletedSpanIds });
  const deleting = (patch: TraceEditOverlayPatch) => ({ ...patch, deletedSpanIds: [SPAN_ID] });
  const restoring = (patch: TraceEditOverlayPatch) => ({ ...patch, deletedSpanIds: [] });
  const storedSpan = async (editOverlay: TraceEditOverlayService) =>
    (await editOverlay.findByTraceId(TARGET))?.patch.spans.find((s) => s.spanId === SPAN_ID);

  /** An admin's correction built over the trace as captured; corrections store whole params. */
  async function seedOverOriginal({
    app,
    editOverlay,
    correction,
  }: {
    app: TraceModule;
    editOverlay: TraceEditOverlayService;
    correction: CorrectionOf;
  }) {
    const trace = await app.getTraceForViewer({ ...TARGET, viewerUserId: "admin" });
    const span = trace.spans.find((s) => s.span_id === SPAN_ID);
    const params = (span?.params ?? {}) as Record<string, unknown>;
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: { version: 1, spans: [], deletedSpanIds: [], ...correction({ params }) },
    });
  }

  const readOverlay = async ({ app, viewer }: { app: TraceModule; viewer: Viewer }) =>
    (
      await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      })
    ).overlay;

  /** What the drawer sends: the stored correction as the saver read it, with their change. */
  const saveShown = async ({
    app,
    edit,
    viewer = "admin",
  }: {
    app: TraceModule;
    edit: (patch: TraceEditOverlayPatch) => TraceEditOverlayPatch;
    viewer?: Viewer;
  }) =>
    app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: viewer,
      patch: edit((await readOverlay({ app, viewer }))!.patch),
    });

  describe("when an admin deletes it and saves, then restores it and saves", () => {
    /** @scenario "A deleted span keeps its corrections through a save and a restore" */
    it("stores the rename, input, output and attribute again and no deletion", async () => {
      const { app, editOverlay } = twoSpans();
      await seedOverOriginal({ app, editOverlay, correction: fullCorrection });
      const seeded = await storedSpan(editOverlay);

      await saveShown({ app, edit: deleting });
      expect(await storedSpan(editOverlay)).toEqual(seeded);
      expect((await editOverlay.findByTraceId(TARGET))!.patch.deletedSpanIds).toEqual([SPAN_ID]);
      await saveShown({ app, edit: restoring });

      expect(await storedSpan(editOverlay)).toEqual(seeded);
      expect(seeded).toMatchObject({
        name: "renamed step",
        params: { gen_ai: { request: { temperature: CORRECTED_TEMPERATURE } } },
      });
      expect((await editOverlay.findByTraceId(TARGET))!.patch.deletedSpanIds).toEqual([]);
    });
  });

  describe("when someone else saves a correction while the only deletion is being restored", () => {
    /** @scenario "Restoring the only deleted span never removes someone else's newer correction" */
    it("refuses the save and keeps the other person's correction", async () => {
      const { app, editOverlay } = twoSpans();
      const onlyDeletion = { version: 1 as const, spans: [], deletedSpanIds: [SPAN_ID] };
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch: onlyDeletion });
      const newer = { ...onlyDeletion, spans: [{ spanId: OTHER_SPAN_ID, name: "newer name" }] };
      const read = editOverlay.readStored.bind(editOverlay);
      vi.spyOn(editOverlay, "readStored").mockImplementationOnce(async (target) => {
        const stored = await read(target);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await editOverlay.upsert({ ...TARGET, userId: "member", patch: newer });
        return stored;
      });

      const refusal = await app
        .saveTraceEditOverlayAsViewer({
          ...TARGET,
          viewerUserId: "admin",
          patch: { ...onlyDeletion, deletedSpanIds: [] },
        })
        .catch((error: unknown) => error);

      expect((await editOverlay.findByTraceId(TARGET))?.patch).toEqual(newer);
      expect(refusal).toMatchObject({ code: "trace_edit_changed_meanwhile" });
    });
  });

  describe("when someone else restores the only deletion while it is being restored", () => {
    /** @scenario "Two people restoring the only deleted span at once both succeed" */
    it("answers both saves alike and stores nothing", async () => {
      const { app, editOverlay } = twoSpans();
      const onlyDeletion = { version: 1 as const, spans: [], deletedSpanIds: [SPAN_ID] };
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch: onlyDeletion });
      const upsert = vi.spyOn(editOverlay, "upsert");
      const restoreAs = (viewerUserId: Viewer) =>
        app.saveTraceEditOverlayAsViewer({
          ...TARGET,
          viewerUserId,
          patch: { ...onlyDeletion, deletedSpanIds: [] },
        });
      const read = editOverlay.readStored.bind(editOverlay);
      let first: unknown;
      vi.spyOn(editOverlay, "readStored").mockImplementationOnce(async (target) => {
        const stored = await read(target);
        first = await restoreAs("member");
        return stored;
      });

      const second = await restoreAs("admin").catch((error: unknown) => error);

      expect(first).toMatchObject({ patch: { spans: [], deletedSpanIds: [] } });
      expect(second).toEqual(first);
      expect(upsert).not.toHaveBeenCalled();
      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });
  });

  describe("when the corrected trace is read while the span is deleted", () => {
    /** @scenario "Nothing of a deleted span's correction shows while it is deleted" */
    it("leaves the span out and shows none of its corrected values", async () => {
      const { app, editOverlay } = twoSpans();
      await seedOverOriginal({
        app,
        editOverlay,
        correction: withDeletion(fullCorrection, [SPAN_ID]),
      });

      const trace = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: "admin",
        withEditOverlay: true,
      });

      expect(trace.spans.map((span) => span.span_id)).toEqual([OTHER_SPAN_ID]);
      const read = JSON.stringify(trace);
      for (const value of ["renamed step", "corrected question", "corrected answer", "0.93"]) {
        expect(read).not.toContain(value);
      }
    });
  });

  type RedactedViewer = [viewer: Viewer, hidden: string];

  describe.each<RedactedViewer>([
    ["inputBarred", "corrected question"],
    ["outputBarred", "corrected answer"],
    ["member", "platinum"],
  ])("when %s reads the correction of the deleted span", (viewer, hidden) => {
    /** @scenario "A deleted span's kept corrections are hidden as if it weren't deleted" */
    it("answers the same redaction as for the span not deleted", async () => {
      const { app, editOverlay } = twoSpans();
      const correction: CorrectionOf = (original) => {
        const span = fullCorrection(original).spans![0]!;
        const params = mergedParams({
          baseline: original.params,
          edits: { "app.tier": "platinum" },
        });
        return { spans: [{ ...span, params }] };
      };
      await seedOverOriginal({ app, editOverlay, correction });
      const notDeleted = (await readOverlay({ app, viewer }))!.patch.spans;
      await seedOverOriginal({ app, editOverlay, correction: withDeletion(correction, [SPAN_ID]) });

      const deleted = (await readOverlay({ app, viewer }))!.patch;
      const saved = await saveShown({ app, viewer, edit: (patch) => patch });

      expect(deleted.spans).toEqual(notDeleted);
      expect(JSON.stringify([deleted, saved])).not.toContain(hidden);
    });
  });

  type EmptyingViewer = [viewer: Viewer];

  describe.each<EmptyingViewer>([["admin"], ["member"]])(
    "when %s restores the only span the correction deleted",
    (viewer) => {
      /** @scenario "Restoring the only corrected span leaves the trace uncorrected" */
      it("saves and leaves no correction stored", async () => {
        const { app, editOverlay } = twoSpans();
        await seedOverOriginal({
          app,
          editOverlay,
          correction: () => ({ deletedSpanIds: [SPAN_ID] }),
        });

        await saveShown({ app, viewer, edit: restoring });

        expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
      });
    },
  );

  describe.each<EmptyingViewer>([["admin"], ["member"]])(
    "when %s saves a correction that changes nothing on an uncorrected trace",
    (viewer) => {
      /** @scenario "A save that corrects nothing on an uncorrected trace is still refused" */
      it("refuses the save as invalid and stores nothing", async () => {
        const { app, editOverlay } = twoSpans();

        const refusal = await refusalOf(
          app.saveTraceEditOverlayAsViewer({
            ...TARGET,
            viewerUserId: viewer,
            patch: { version: 1, spans: [], deletedSpanIds: [] },
          }),
        );

        expect(refusal).toMatchObject({ code: "validation_error" });
        expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
      });
    },
  );

  describe("when the restored span is one of several corrected spans", () => {
    /** @scenario "Restoring one of several corrected spans keeps the others" */
    it("keeps the other span's rename beside the restored span's corrections", async () => {
      const { app, editOverlay } = twoSpans();
      const rename = { spanId: OTHER_SPAN_ID, name: "renamed tool" };
      await seedOverOriginal({
        app,
        editOverlay,
        correction: (original) => ({
          spans: [...fullCorrection(original).spans!, rename],
          deletedSpanIds: [SPAN_ID],
        }),
      });
      const seeded = await storedSpan(editOverlay);

      await saveShown({ app, edit: restoring });

      const stored = (await editOverlay.findByTraceId(TARGET))!.patch;
      expect(stored.spans).toEqual([seeded, rename]);
      expect(stored.deletedSpanIds).toEqual([]);
    });
  });

  type HiddenBeside = [name: string, viewer: Viewer, correction: CorrectionOf, sent: string];
  const EMPTY: TraceEditOverlayPatch = { version: 1, spans: [], deletedSpanIds: [] };
  const correctedInput: CorrectionOf = () => ({
    spans: [{ spanId: SPAN_ID, input: { type: "text", value: "corrected question" } }],
  });
  const correctedTier: CorrectionOf = ({ params }) => ({
    spans: [
      {
        spanId: SPAN_ID,
        params: mergedParams({ baseline: params, edits: { "app.tier": "platinum" } }),
      },
    ],
  });

  describe.each<HiddenBeside>([
    ["a corrected input", "inputBarred", correctedInput, "what they were shown"],
    ["a corrected input", "inputBarred", correctedInput, "nothing"],
    ["a corrected hidden attribute", "member", correctedTier, "what they were shown"],
    ["a corrected hidden attribute", "member", correctedTier, "nothing"],
  ])(
    "when the saver isn't shown %s and restores the other span, sending %s",
    (_name, viewer, correction, sent) => {
      /** @scenario "A save left empty for the saver keeps what they weren't shown" */
      it("keeps the correction they weren't shown", async () => {
        const { app, editOverlay } = twoSpans();
        await seedOverOriginal({
          app,
          editOverlay,
          correction: withDeletion(correction, [OTHER_SPAN_ID]),
        });
        const seeded = await storedSpan(editOverlay);

        await saveShown({ app, viewer, edit: sent === "nothing" ? () => EMPTY : restoring });

        const stored = (await editOverlay.findByTraceId(TARGET))!.patch;
        expect(stored.spans).toEqual([seeded]);
        expect(stored.deletedSpanIds).toEqual([]);
      });
    },
  );

  describe("when a correction stored without the deleted span's changes is restored", () => {
    /** @scenario "A correction saved without the deleted span's changes restores it as captured" */
    it("reads the span as captured and stores no correction", async () => {
      const { app, editOverlay } = twoSpans();
      const captured = await app.getTraceForViewer({ ...TARGET, viewerUserId: "admin" });
      await seedOverOriginal({
        app,
        editOverlay,
        correction: () => ({ deletedSpanIds: [SPAN_ID] }),
      });

      await saveShown({ app, edit: restoring });

      const read = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: "admin",
        withEditOverlay: true,
      });
      expect(read.spans).toEqual(captured.spans);
      expect(await editOverlay.findByTraceId(TARGET)).toBeNull();
    });
  });
});

describe("given a stored correction repeating output text an output-barred saver may not read", () => {
  const CORRECTED_ANSWER = "corrected private answer";
  const STORED_APP = {
    echo_out: ANSWER,
    corrected: CORRECTED_ANSWER,
    json: JSON.stringify({ said: ANSWER, count: 1 }),
    own: "before",
  };
  const params = { app: STORED_APP, langwatch: { output: CORRECTED_ANSWER } };
  const viewer = "outputBarred";

  /** @scenario "A save beside a hidden copy keeps its stored text" */
  it("keeps every stored copy and their edit, and shows them none of it", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params });

    const answer = await saveAs({ app, viewer, params: { "app.own": "after" } });

    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const corrected = await app.getTraceForViewer({
      ...TARGET,
      viewerUserId: viewer,
      withEditOverlay: true,
    });
    expect(await storedParams(app)).toEqual({ ...params, app: { ...STORED_APP, own: "after" } });
    const shown = JSON.stringify({ answer, overlay, corrected });
    expect(shown).not.toContain(ANSWER);
    expect(shown).not.toContain(CORRECTED_ANSWER);
  });

  /** @scenario "A save beside a hidden copy keeps its stored text" */
  it("refuses a changed text that still quotes the placeholder, leaving the correction", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params });

    const refusal = await refusalOf(
      saveAs({ app, viewer, params: { "app.json": '{"said":"[REDACTED]","count":2}' } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
    expect(await storedParams(app)).toEqual(params);
  });

  /** @scenario "A save changing a hidden corrected output beside a copy of it is refused" */
  it.each<[string, Record<string, unknown>]>([
    ["beside a copy of it", params],
    ["that nothing else repeats", { ...params, app: { own: "before" } }],
  ])("refuses a changed corrected output %s, leaving the correction", async (_name, held) => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params: held });

    const refusal = await refusalOf(
      saveAs({ app, viewer, params: { "langwatch.output": "mine" } }),
    );

    expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
    expect(JSON.stringify(refusal)).not.toContain(CORRECTED_ANSWER);
    expect(await storedParams(app)).toEqual(held);
  });

  /** @scenario "A save changing a hidden corrected output beside a copy of it is refused" */
  it("keeps the corrected output a save leaves out, and shows none of it", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params });

    const answer = await saveAs({ app, viewer, params: { "langwatch.output": null } });

    expect(JSON.stringify(answer)).not.toContain(CORRECTED_ANSWER);
    expect(await storedParams(app)).toEqual(params);
  });

  /** @scenario "A save changing a hidden corrected output beside a copy of it is refused" */
  it("stores the removal of the corrected output by a saver who may read everything", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params });

    const answer = await saveAs({ app, viewer: "admin", params: { "langwatch.output": null } });

    expect(answer.patch.spans).toEqual([{ spanId: SPAN_ID, params: { app: STORED_APP } }]);
    expect(await storedParams(app)).toEqual({ app: STORED_APP });
  });

  /** @scenario "Deleting a span saves without a change that would show hidden text" */
  it("saves the span's deletion and rename, keeping its stored attributes", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    await seedCorrection({ editOverlay, params });
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const edits = { "langwatch.output": "mine" };
    const changed = mergedParams({ baseline: overlay!.patch.spans[0]!.params!, edits });

    const answer = await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: viewer,
      patch: {
        version: 1,
        spans: [{ spanId: SPAN_ID, name: "renamed step", params: changed }],
        deletedSpanIds: [SPAN_ID],
      },
    });

    expect((await editOverlay.findByTraceId(TARGET))!.patch).toEqual({
      version: 1,
      spans: [{ spanId: SPAN_ID, name: "renamed step", params }],
      deletedSpanIds: [SPAN_ID],
    });
    expect(JSON.stringify(answer)).not.toContain(CORRECTED_ANSWER);
  });

  /** @scenario "Deleting a span saves without a change that would show hidden text" */
  it("keeps the attribute edit on another deleted span", async () => {
    const otherSpan = { "langwatch.span.type": "llm" };
    const { app, editOverlay } = appWithSpan(CONTENT, {}, { otherSpan });
    const otherParams = (own: string) => ({ spanId: OTHER_SPAN_ID, params: { app: { own } } });
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: {
        version: 1,
        spans: [{ spanId: SPAN_ID, params }, otherParams("before")],
        deletedSpanIds: [],
      },
    });
    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });
    const edits = { "langwatch.output": "mine" };
    const changed = mergedParams({ baseline: overlay!.patch.spans[0]!.params!, edits });

    await app.saveTraceEditOverlayAsViewer({
      ...TARGET,
      viewerUserId: viewer,
      patch: {
        version: 1,
        spans: [{ spanId: SPAN_ID, params: changed }, otherParams("after")],
        deletedSpanIds: [SPAN_ID, OTHER_SPAN_ID],
      },
    });

    expect((await editOverlay.findByTraceId(TARGET))!.patch).toEqual({
      version: 1,
      spans: [{ spanId: SPAN_ID, params }, otherParams("after")],
      deletedSpanIds: [SPAN_ID, OTHER_SPAN_ID],
    });
  });

  const COPY = { spanId: SPAN_ID, params: { app: { corrected: CORRECTED_ANSWER } } };
  describe.each<[string, TraceSuggestionTarget, Pick<TraceEditOverlayPatch, "trace" | "spans">]>([
    [
      "span",
      { kind: "span", spanId: SPAN_ID, field: "output" },
      { spans: [{ ...COPY, output: { type: "text", value: CORRECTED_ANSWER } }] },
    ],
    [
      "trace",
      { kind: "trace", field: "output" },
      { trace: { output: { value: CORRECTED_ANSWER } }, spans: [COPY] },
    ],
  ])("when a suggestion is written on the corrected output of the %s", (_kind, target, edits) => {
    const seeded = async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);
      await editOverlay.upsert({
        ...TARGET,
        userId: "admin",
        patch: { version: 1, deletedSpanIds: [], ...edits },
      });
      const stored = async () => (await editOverlay.findByTraceId(TARGET))!.patch;
      return { app, stored };
    };

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it.each([
      ["replaces", "mine"],
      ["withdraws", ""],
    ])("withholds one that %s it, leaving the correction", async (_name, text) => {
      const { app, stored } = await seeded();
      const before = await stored();

      const answer = await app.writeSuggestion({ ...TARGET, target, text, userId: viewer });

      expect(answer).toEqual({ outcome: "withheld" });
      expect(await stored()).toEqual(before);
    });

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it("stores one from an author who may read everything", async () => {
      const { app, stored } = await seeded();

      await app.writeSuggestion({ ...TARGET, target, text: "mine", userId: "admin" });

      const { trace, spans } = await stored();
      const holder = target.kind === "span" ? spans[0] : trace;
      expect(holder?.output).toMatchObject({ value: "mine" });
      expect(spans[0]?.params).toEqual(COPY.params);
    });
  });

  describe("when a suggestion is written beside copies of a hidden output", () => {
    const suggestedOn = (field: "input" | "output"): TraceSuggestionTarget => ({
      kind: "span",
      spanId: SPAN_ID,
      field,
    });
    const HELD: TraceEditSpanPatch = {
      ...COPY,
      input: { type: "text", value: `They were told: ${ANSWER}` },
      output: { type: "text", value: CORRECTED_ANSWER },
    };
    const seeded = async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);
      const patch: TraceEditOverlayPatch = { version: 1, spans: [HELD], deletedSpanIds: [] };
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch });
      const storedSpans = async () => (await editOverlay.findByTraceId(TARGET))!.patch.spans;
      return { app, storedSpans };
    };

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it.each([
      ["output", "mine"],
      ["output", ""],
      ["input", "mine"],
      ["input", ""],
    ] as const)("changes nothing stored on the %s, sent %j", async (field, text) => {
      const { app, storedSpans } = await seeded();

      const suggestion = { ...TARGET, target: suggestedOn(field), text, userId: viewer };
      const answer = await app.writeSuggestion(suggestion);

      expect(answer).toEqual({ outcome: "withheld" });
      expect(await storedSpans()).toEqual([HELD]);
    });

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it("withholds it when the first check read the correction before that output", async () => {
      const { app, editOverlay, overlayRows } = appWithSpan(CONTENT);
      const patch: TraceEditOverlayPatch = { version: 1, spans: [HELD], deletedSpanIds: [] };
      await editOverlay.upsert({ ...TARGET, userId: "admin", patch });
      const row = (await overlayRows.findByProjectAndTrace(TARGET))!;
      const earlier = { ...patch, spans: [{ ...HELD, output: undefined }] };
      // The same version as the row, so only the check beside the write can tell.
      vi.spyOn(overlayRows, "findByProjectAndTrace").mockResolvedValueOnce({
        ...row,
        patch: earlier,
      });

      const suggestion = { ...TARGET, target: suggestedOn("output"), text: "mine", userId: viewer };
      const answer = await app.writeSuggestion(suggestion);

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await editOverlay.findByTraceId(TARGET))!.patch.spans).toEqual([HELD]);
    });

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it("shows its author only placeholders on their next read", async () => {
      const { app } = await seeded();
      const target = suggestedOn("output");
      await app.writeSuggestion({ ...TARGET, target, text: "mine", userId: viewer });

      const { overlay } = await app.readTraceEditOverlayForViewer({
        ...TARGET,
        viewerUserId: viewer,
        authorization: ownProof({ projectId: TARGET.projectId }),
      });
      const corrected = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: viewer,
        withEditOverlay: true,
      });

      const shown = JSON.stringify({ overlay, corrected });
      expect(shown).not.toContain(ANSWER);
      expect(shown).not.toContain(CORRECTED_ANSWER);
      expect(overlay?.patch.spans[0]?.params).toEqual({ app: { corrected: "[REDACTED]" } });
      expect(JSON.stringify(overlay?.patch.spans[0]?.input)).toContain("[REDACTED]");
    });

    /** @scenario "A suggestion changing a hidden corrected output beside a copy of it is withheld" */
    it("stores an ordinary one from an author who may read everything", async () => {
      const { app, storedSpans } = await seeded();
      const suggestion = { ...TARGET, target: suggestedOn("input"), text: "mine", userId: "admin" };

      const answer = await app.writeSuggestion(suggestion);

      expect(answer).toEqual({ outcome: "written" });
      expect(await storedSpans()).toEqual([{ ...HELD, input: { type: "text", value: "mine" } }]);
    });
  });
});

describe("given a corrected error quoting captured output on a trace past the plan's window", () => {
  /** @scenario "A corrected error past the plan's window hides a copy of the output" */
  it("shows an output-barred reader the error with the quoting message hidden", async () => {
    const { app, editOverlay } = appWithSpan(CONTENT);
    const error = { has_error: true as const, message: `failed after ${ANSWER}`, stacktrace: [] };
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: { version: 1, spans: [{ spanId: SPAN_ID, error }], deletedSpanIds: [] },
    });

    const { overlay } = await app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: "outputBarredPastWindow",
      authorization: ownProof({ projectId: TARGET.projectId }),
    });

    expect(overlay?.patch.spans).toEqual([
      { spanId: SPAN_ID, error: { ...error, message: "[REDACTED]" } },
    ]);
  });
});

describe("given a stored correction whose input holds a system message hidden from the saver", () => {
  const SYSTEM_TEXT = "stored corrected system message";
  const CONVERSATION = [
    { role: "system" as const, content: SYSTEM_TEXT },
    { role: "user" as const, content: "hi" },
  ];
  const viewer = "systemHidden";
  const readAsViewer = (app: TraceModule) =>
    app.readTraceEditOverlayForViewer({
      ...TARGET,
      viewerUserId: viewer,
      authorization: ownProof({ projectId: TARGET.projectId }),
    });

  describe.each<[string, TraceEditSpanPatch["input"]]>([
    ["messages", { type: "chat_messages", value: CONVERSATION }],
    ["JSON text", { type: "text", value: JSON.stringify(CONVERSATION) }],
  ])("when it is stored as %s", (_shape, input) => {
    const seeded = async () => {
      const { app, editOverlay } = appWithSpan();
      await editOverlay.upsert({
        ...TARGET,
        userId: "admin",
        patch: {
          version: 1,
          trace: { input: { value: JSON.stringify(CONVERSATION) } },
          spans: [{ spanId: SPAN_ID, input, params: { app: { note: "before" } } }],
          deletedSpanIds: [],
        },
      });
      return { app, editOverlay, stored: (await editOverlay.findByTraceId(TARGET))!.patch };
    };

    /** @scenario "A save beside a withheld corrected system message keeps the stored value" */
    it("keeps the stored inputs and their edit, and shows them none of it", async () => {
      const { app, editOverlay, stored } = await seeded();

      const answer = await saveAs({ app, viewer, params: { "app.note": "after" } });

      const { overlay } = await readAsViewer(app);
      const corrected = await app.getTraceForViewer({
        ...TARGET,
        viewerUserId: viewer,
        withEditOverlay: true,
      });
      expect(JSON.stringify({ answer, overlay, corrected })).not.toContain(SYSTEM_TEXT);
      expect((await editOverlay.findByTraceId(TARGET))!.patch).toEqual({
        ...stored,
        spans: [{ spanId: SPAN_ID, input, params: { app: { note: "after" } } }],
      });
    });

    /** @scenario "A save beside a withheld corrected system message keeps the stored value" */
    it("refuses another value sent for that input, leaving the correction", async () => {
      const { app, editOverlay, stored } = await seeded();
      const { overlay } = await readAsViewer(app);

      const refusal = await refusalOf(
        app.saveTraceEditOverlayAsViewer({
          ...TARGET,
          viewerUserId: viewer,
          patch: {
            ...overlay!.patch,
            spans: [{ spanId: SPAN_ID, input: { type: "text", value: "mine" } }],
          },
        }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "input" } });
      expect(JSON.stringify(refusal)).not.toContain(SYSTEM_TEXT);
      expect((await editOverlay.findByTraceId(TARGET))!.patch).toEqual(stored);
    });
  });
});

describe("given a stored correction making a model call a tool call and correcting its output", () => {
  const RESULT = "private corrected result";
  const STORED: TraceEditSpanPatch = {
    spanId: SPAN_ID,
    type: "tool",
    output: { type: "text", value: RESULT },
  };
  type Save = { viewer: Viewer; spans: TraceEditSpanPatch[]; deletedSpanIds?: string[] };
  const seeded = async () => {
    const { app, editOverlay } = appWithSpan();
    await editOverlay.upsert({
      ...TARGET,
      userId: "admin",
      patch: { version: 1, spans: [STORED], deletedSpanIds: [] },
    });
    const save = ({ viewer, spans, deletedSpanIds = [] }: Save) =>
      app.saveTraceEditOverlayAsViewer({
        ...TARGET,
        viewerUserId: viewer,
        patch: { version: 1, spans, deletedSpanIds },
      });
    const stored = async () => (await editOverlay.findByTraceId(TARGET))!.patch;
    return { save, stored };
  };

  describe.each<[string, TraceEditSpanPatch[]]>([
    ["changes the type to a model call", [{ spanId: SPAN_ID, type: "llm" }]],
    ["takes the type correction off", []],
  ])("when a tools-barred saver %s", (_name, spans) => {
    /** @scenario "A save changing the type that hides a corrected output is refused" */
    it("refuses the save, naming the output, and leaves the correction", async () => {
      const { save, stored } = await seeded();
      const before = await stored();

      const refusal = await refusalOf(save({ viewer: "toolsHidden", spans }));

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "output" } });
      expect(JSON.stringify(refusal)).not.toContain(RESULT);
      expect(await stored()).toEqual(before);
    });

    /** @scenario "Deleting a span keeps the stored type that hides its corrected output" */
    it("saves the span's deletion, keeping its stored type and output", async () => {
      const { save, stored } = await seeded();

      const answer = await save({ viewer: "toolsHidden", spans, deletedSpanIds: [SPAN_ID] });

      expect(await stored()).toEqual({ version: 1, spans: [STORED], deletedSpanIds: [SPAN_ID] });
      expect(JSON.stringify(answer)).not.toContain(RESULT);
    });
  });

  describe("when a tools-barred saver renames the span", () => {
    const renamed = { spanId: SPAN_ID, name: "renamed step" };

    /** @scenario "Deleting a span keeps the stored type that hides its corrected output" */
    it("keeps the rename beside the stored type and output when it is deleted", async () => {
      const { save, stored } = await seeded();

      await save({
        viewer: "toolsHidden",
        spans: [{ ...renamed, type: "llm" }],
        deletedSpanIds: [SPAN_ID],
      });

      expect((await stored()).spans).toEqual([{ ...STORED, ...renamed }]);
    });

    /** @scenario "A save changing the type that hides a corrected output is refused" */
    it("stores the rename and the stored output when the type is kept", async () => {
      const { save, stored } = await seeded();

      await save({ viewer: "toolsHidden", spans: [{ ...renamed, type: "tool" }] });

      expect((await stored()).spans).toEqual([{ ...STORED, ...renamed }]);
    });
  });

  describe.each<Viewer>(["toolsHidden", "admin"])("when %s names the span twice", (viewer) => {
    /** @scenario "A save naming a span twice is refused" */
    it("refuses the save and leaves the correction", async () => {
      const { save, stored } = await seeded();
      const spans: TraceEditSpanPatch[] = [
        { spanId: SPAN_ID, type: "llm" },
        { spanId: SPAN_ID, type: "tool" },
      ];

      const refusal = await refusalOf(save({ viewer, spans }));

      expect(refusal).toMatchObject({ code: "validation_error" });
      expect((await stored()).spans).toEqual([STORED]);
    });
  });

  describe("when a saver who may read everything changes the type to a model call", () => {
    /** @scenario "A save changing the type that hides a corrected output is refused" */
    it("stores the type they sent", async () => {
      const { save, stored } = await seeded();

      await save({ viewer: "admin", spans: [{ ...STORED, type: "llm" }] });

      expect((await stored()).spans).toEqual([{ ...STORED, type: "llm" }]);
    });
  });
});

describe("given an older correction that names a span twice", () => {
  const text = (value: string) => ({ type: "text" as const, value });
  const EARLIER: TraceEditSpanPatch = {
    spanId: SPAN_ID,
    name: "earlier name",
    input: text("earlier input"),
  };
  const APPLIED: TraceEditSpanPatch = {
    spanId: SPAN_ID,
    name: "applied name",
    output: text("applied output"),
  };
  const seeded = async () => {
    const world = appWithSpan(CONTENT);
    await world.overlayRows.upsert({
      ...TARGET,
      userId: "admin",
      patch: { version: 1, spans: [EARLIER, APPLIED], deletedSpanIds: [] },
    });
    const suggest = (viewer: Viewer, target: TraceSuggestionTarget, suggested: string) =>
      world.app.writeSuggestion({ ...TARGET, userId: viewer, target, text: suggested });
    const stored = async () => (await world.editOverlay.findByTraceId(TARGET))?.patch;
    return { suggest, stored };
  };
  const spanOutput: TraceSuggestionTarget = { kind: "span", spanId: SPAN_ID, field: "output" };

  describe("when someone who may read everything suggests on that span", () => {
    /** @scenario "A suggestion is stored on an older correction naming a span twice" */
    it("changes the entry reads apply and keeps the earlier one", async () => {
      const { suggest, stored } = await seeded();

      expect(await suggest("admin", spanOutput, "my suggestion")).toEqual({ outcome: "written" });

      expect((await stored())?.spans).toEqual([
        EARLIER,
        { ...APPLIED, output: text("my suggestion") },
      ]);
    });

    /** @scenario "A suggestion is stored on an older correction naming a span twice" */
    it("takes the output back off that entry alone", async () => {
      const { suggest, stored } = await seeded();

      expect(await suggest("admin", spanOutput, "")).toEqual({ outcome: "written" });

      expect((await stored())?.spans).toEqual([EARLIER, { spanId: SPAN_ID, name: "applied name" }]);
    });
  });

  describe("when someone suggests on the trace's own output", () => {
    /** @scenario "A suggestion is stored on an older correction naming a span twice" */
    it("stores it beside both entries", async () => {
      const { suggest, stored } = await seeded();

      const answer = await suggest("admin", { kind: "trace", field: "output" }, "my suggestion");

      expect(answer).toEqual({ outcome: "written" });
      expect(await stored()).toMatchObject({
        trace: { output: { value: "my suggestion" } },
        spans: [EARLIER, APPLIED],
      });
    });
  });

  describe("when someone who may not read output suggests over the applied one", () => {
    /** @scenario "A suggestion is stored on an older correction naming a span twice" */
    it("withholds it and leaves both entries", async () => {
      const { suggest, stored } = await seeded();

      const answer = await suggest("outputBarred", spanOutput, "my suggestion");

      expect(answer).toEqual({ outcome: "withheld" });
      expect((await stored())?.spans).toEqual([EARLIER, APPLIED]);
    });
  });
});

describe("given a stored correction nested deeper than a read looks into", () => {
  describe("when someone who may not read output saves another edit", () => {
    /** @scenario "A very deeply nested correction still reads, its deepest part hidden" */
    it("keeps the hidden parts as stored beside their edit", async () => {
      const { app, editOverlay } = appWithSpan(CONTENT);
      let visible: unknown = "visible words";
      let output: unknown = "deep corrected output";
      for (let level = 0; level < 200; level++) {
        visible = { part: visible };
        output = { part: output };
      }
      const params = { "app.deep": visible, "gen_ai.completion": output };
      await seedCorrection({ editOverlay, params });

      await saveAs({ app, viewer: "outputBarred", params: { note: "mine" } });

      expect(await storedParams(app)).toEqual({ ...params, note: "mine" });
    });
  });
});
