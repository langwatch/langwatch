import { ConfirmationRequiredError } from "@langwatch/api";
import type { RestConfirmationGate, RestConfirmationRequest } from "@langwatch/api/rest";
import type { RestResolvedProjectCredential } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FrontendFeatureFlag } from "@langwatch/feature-flag-contract";
import type { LangyRestCaller } from "@langwatch/langy-contract";
/** @see specs/langy/langy-ui-actions.feature */
/** @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { confirmationCard } from "../../../../rules/langy-delete-confirmation.rules.ts";
import { LangyUiActionCatalogService } from "../langy-ui-action-catalog.service.ts";
import { LangyUiActionDoorService } from "../langy-ui-action-door.service.ts";
import type { LangyUiActionService } from "../langy-ui-action.service.ts";

const PROJECT = {
  id: "project-1",
  name: "Demo",
  slug: "demo",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};
const SCOPED_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "key-1",
  userId: "user-1",
  organizationId: "org-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project: PROJECT,
};
const LEGACY_KEY: RestResolvedProjectCredential = { type: "legacyProjectKey", project: PROJECT };

/** A page that answers each kind as told, and what it was sent. */
function pageAnswering(answers: Record<string, unknown> = {}) {
  const sent: { kind: string; payload: unknown }[] = [];
  const actions: Pick<LangyUiActionService, "dispatch"> = {
    dispatch: async ({ kind, payload }) => {
      sent.push({ kind, payload });
      return {
        status: "done",
        executedVia: "browser",
        actionId: "action-1",
        kind,
        result: answers[kind] ?? null,
      };
    },
  };
  return { sent, actions };
}

/** The gate as the member meets it: a card per question until they said yes to that one. */
function memberAsked() {
  const asked: string[] = [];
  const yeses = new Set<string>();
  const requests: RestConfirmationRequest[] = [];
  const gate: RestConfirmationGate = {
    confirm: async (request) => {
      requests.push(request);
      const { resource, action } = request;
      const [target] = request.targets;
      if (!target) throw new Error("the door asks about one test");
      if (yeses.delete(target.id)) return;
      const name = (await target.name()) ?? null;
      const { starts } = target;
      asked.push(
        confirmationCard({ resource, action, id: target.id, name, starts }).question.question,
      );
      throw new ConfirmationRequiredError({ message: "asked", resource, action });
    },
  };
  const sayYes = () => {
    const target = requests.at(-1)?.targets[0];
    if (target) yeses.add(target.id);
  };
  return { asked, gate, sayYes };
}

const READY_QUOTE = {
  status: "ready",
  key: "draft-1",
  name: "Apology check",
  cost: "It runs on 5 traces and costs about $0.02.",
};

function door(options: {
  caller?: LangyRestCaller;
  allowed?: boolean;
  held?: readonly string[];
  closed?: FrontendFeatureFlag[];
  actions?: Pick<LangyUiActionService, "dispatch">;
  gate?: RestConfirmationGate;
}) {
  return LangyUiActionDoorService.create({
    callers: {
      getCaller: async () =>
        options.caller ?? { dark: false, projectId: PROJECT.id, userId: "user-1" },
    },
    catalog: LangyUiActionCatalogService.create(),
    releases: {
      findClosed: async ({ flags }) =>
        flags.filter((flag) => (options.closed ?? []).includes(flag)),
    },
    authz: createApiFixture<AuthzApi>({
      hasApiKeyPermission: async ({ permission }) =>
        options.held ? options.held.includes(permission) : (options.allowed ?? true),
    }),
    actions: options.actions ?? createApiFixture<LangyUiActionService>(),
    confirmations: options.gate ?? createApiFixture<RestConfirmationGate>(),
  });
}

const dispatch = (raw: object) => ({
  actor: { type: "user" as const, id: "user-1" },
  projectId: PROJECT.id,
  credential: SCOPED_KEY,
  raw: JSON.stringify(raw),
});

describe("given the CLI's UI-action door", () => {
  describe("when the rollout is dark for the project", () => {
    /** @scenario "A project the UI-action rollout has not reached answers a bare 404" */
    it("answers dark to both the listing and the dispatch", async () => {
      const dark = door({ caller: { dark: true } });
      await expect(dark.list({ actor: null, projectId: PROJECT.id })).resolves.toEqual({
        dark: true,
      });
      await expect(dark.dispatch(dispatch({ conversationId: "c", kind: "x.y" }))).resolves.toEqual({
        dark: true,
      });
    });
  });

  describe("when the kind names no page action", () => {
    it("refuses the kind before asking about the key's ceiling", async () => {
      await expect(
        door({ allowed: false }).dispatch(
          dispatch({ conversationId: "c", kind: "nowhere.at.all" }),
        ),
      ).rejects.toMatchObject({ code: "langy_ui_action_unknown" });
    });
  });

  describe("when the key does not hold the action's permission", () => {
    it("refuses with the key's ceiling", async () => {
      await expect(
        door({ allowed: false }).dispatch(
          dispatch({ conversationId: "c", kind: "workbench.duplicateTarget", payload: {} }),
        ),
      ).rejects.toMatchObject({ code: "api_key_permission_denied" });
    });
  });

  describe("when it dispatches a read of the workbench", () => {
    /** @scenario "get-state leaves dataset rows out for a key that may not read datasets" */
    it.each([
      {
        key: "a key for both",
        credential: SCOPED_KEY,
        granted: ["experiments:view", "datasets:view"],
        canReadDatasets: true,
      },
      {
        key: "a key for experiments alone",
        credential: SCOPED_KEY,
        granted: ["experiments:view"],
        canReadDatasets: false,
      },
      {
        key: "a legacy project key",
        credential: LEGACY_KEY,
        granted: [],
        canReadDatasets: false,
      },
    ])("tells the fallback whether $key covers dataset rows", async (expected) => {
      const granted: readonly string[] = expected.granted;
      const dispatched: unknown[] = [];
      const service = LangyUiActionDoorService.create({
        callers: {
          getCaller: async () => ({ dark: false, projectId: PROJECT.id, userId: "user-1" }),
        },
        catalog: LangyUiActionCatalogService.create(),
        authz: createApiFixture<AuthzApi>({
          hasApiKeyPermission: async ({ permission }) => granted.includes(permission),
        }),
        actions: createApiFixture<LangyUiActionService>({
          dispatch: async (input) => {
            dispatched.push(input);
            return {
              status: "done",
              executedVia: "backend",
              actionId: "action-1",
              kind: input.kind,
              result: null,
            };
          },
        }),
      });

      await service.dispatch({
        ...dispatch({ conversationId: "c", kind: "workbench.getState", payload: {} }),
        credential: expected.credential,
      });

      expect(dispatched).toMatchObject([{ canReadDatasets: expected.canReadDatasets }]);
    });
  });

  describe("when it lists the catalogue", () => {
    it("lists every page family's kinds with their permission", async () => {
      const listed = await door({}).list({ actor: null, projectId: PROJECT.id });
      if (listed.dark) throw new Error("the rollout is open in this test");
      expect(listed.actions.map((action) => action.kind)).toContain("workbench.duplicateTarget");
      expect(listed.actions.some((action) => action.kind.startsWith("explorer."))).toBe(true);
    });
  });

  describe("when the action names a second permission", () => {
    /** @scenario "Every permission an action names is asked for" */
    it("refuses a key that may manage evaluations and may not read traces", async () => {
      const page = pageAnswering();
      await expect(
        door({ held: ["evaluations:view", "evaluations:manage"], actions: page.actions }).dispatch(
          dispatch({ conversationId: "c", kind: "monitor.preview" }),
        ),
      ).rejects.toMatchObject({ code: "api_key_permission_denied" });
      expect(page.sent).toEqual([]);
    });
  });

  describe("when the online evaluation editor is not released for the project", () => {
    const closed: FrontendFeatureFlag[] = ["release_online_evaluations_editor"];

    /** @scenario "The actions are absent while the editor is not released" */
    it("lists none of its actions and refuses one as unknown", async () => {
      const listed = await door({ closed }).list({ actor: null, projectId: PROJECT.id });
      if (listed.dark) throw new Error("the channel is open in this test");
      const kinds = listed.actions.map((action) => action.kind);
      expect(kinds.filter((kind) => kind.startsWith("monitor."))).toEqual([]);
      expect(kinds).toContain("workbench.duplicateTarget");

      await expect(
        door({ closed }).dispatch(dispatch({ conversationId: "c", kind: "monitor.getState" })),
      ).rejects.toMatchObject({ code: "langy_ui_action_unknown" });
    });
  });

  describe("when a caller names one of the server's own steps", () => {
    it.each(["monitor.quoteTest", "monitor.startTest"])("refuses %s as unknown", async (kind) => {
      const listed = await door({}).list({ actor: null, projectId: PROJECT.id });
      if (listed.dark) throw new Error("the channel is open in this test");
      expect(listed.actions.map((action) => action.kind)).not.toContain(kind);

      await expect(
        door({}).dispatch(
          dispatch({ conversationId: "c", kind, payload: { quoteKey: "draft-1" } }),
        ),
      ).rejects.toMatchObject({ code: "langy_ui_action_unknown" });
    });
  });

  describe("when Langy asks to test the open draft", () => {
    const test = dispatch({ conversationId: "c", kind: "monitor.test" });

    /** @scenario "A test asks the member first, with its price" */
    it("shows the member what it costs and starts nothing", async () => {
      const page = pageAnswering({ "monitor.quoteTest": READY_QUOTE });
      const member = memberAsked();

      await expect(
        door({ actions: page.actions, gate: member.gate }).dispatch(test),
      ).rejects.toMatchObject({ code: "langy_confirmation_required" });

      expect(member.asked).toEqual([
        'Test online evaluation "Apology check"? It runs on 5 traces and costs about $0.02.',
      ]);
      expect(page.sent.map(({ kind }) => kind)).toEqual(["monitor.quoteTest"]);
    });

    /** @scenario "A yes runs that test" */
    it("starts the quoted test once the member said yes, and only once", async () => {
      const page = pageAnswering({
        "monitor.quoteTest": READY_QUOTE,
        "monitor.startTest": { status: "started", traces: 5 },
      });
      const member = memberAsked();
      const service = door({ actions: page.actions, gate: member.gate });
      await expect(service.dispatch(test)).rejects.toMatchObject({
        code: "langy_confirmation_required",
      });
      member.sayYes();

      await expect(service.dispatch(test)).resolves.toMatchObject({
        dark: false,
        outcome: { kind: "monitor.test", result: { status: "started", traces: 5 } },
      });
      expect(page.sent.at(-1)).toEqual({
        kind: "monitor.startTest",
        payload: { quoteKey: "draft-1" },
      });
      await expect(service.dispatch(test)).rejects.toMatchObject({
        code: "langy_confirmation_required",
      });
    });

    it("asks again when the same draft now costs more", async () => {
      const member = memberAsked();
      const quoted = (cost: string) =>
        door({
          actions: pageAnswering({ "monitor.quoteTest": { ...READY_QUOTE, cost } }).actions,
          gate: member.gate,
        }).dispatch(test);
      await expect(quoted("It costs about $0.02.")).rejects.toMatchObject({
        code: "langy_confirmation_required",
      });
      member.sayYes();

      await expect(quoted("It costs about $2.")).rejects.toMatchObject({
        code: "langy_confirmation_required",
      });
      expect(member.asked).toHaveLength(2);
    });

    /** @scenario "A key without a conversation cannot start a test" */
    it("refuses a key no Langy conversation holds", async () => {
      const page = pageAnswering({ "monitor.quoteTest": READY_QUOTE });

      await expect(
        door({ actions: page.actions }).dispatch({
          ...test,
          credential: { type: "legacyProjectKey", project: PROJECT },
        }),
      ).rejects.toMatchObject({ code: "langy_confirmation_required" });
      expect(page.sent).toEqual([]);
    });

    /** @scenario "A test that cannot run asks nothing" */
    it("answers what is missing without asking the member", async () => {
      const blocked = {
        status: "blocked",
        revision: "1:2",
        issues: [{ field: "judge", message: "Write a prompt" }],
      };
      const member = memberAsked();

      await expect(
        door({
          actions: pageAnswering({ "monitor.quoteTest": blocked }).actions,
          gate: member.gate,
        }).dispatch(test),
      ).resolves.toMatchObject({ outcome: { kind: "monitor.test", result: blocked } });
      expect(member.asked).toEqual([]);
    });
  });
});
