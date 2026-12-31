/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import {
  type ModelProviderExecution,
  modelShutdownWordsOf,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorModelRun } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  mailWorld,
  modelProvidersWith,
  modelsStoppingOn,
  monitorOn,
  OTHER_STOPPING_MODEL,
  projectOf,
  providerRow,
  SHUTDOWN_DAY,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

const addressesOf = (sent: readonly { to: string | string[] }[]) =>
  sent.flatMap(({ to }) => to).toSorted();

const offVendor: { called: string; row: Partial<ModelProviderExecution> }[] = [
  {
    called: "through an own address",
    row: { customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" } },
  },
  {
    called: "as a custom model at an own address",
    row: {
      customKeys: { OPENAI_BASE_URL: "https://llm.acme.test" },
      customModels: [{ id: STOPPING_MODEL.replace("openai/", ""), label: "Ours", type: "chat" }],
    },
  },
];

describe("given an online evaluation on a model that shuts down on 14 January 2027", () => {
  describe("when the daily run passes", () => {
    /** @scenario "The first email goes out 14 days before the shutdown" */
    it("emails each admin on the fourteenth day before, and none earlier", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2026-12-30");
      expect(sent).toEqual([]);

      await runOn("2026-12-31");
      expect(addressesOf(sent)).toEqual(["ada@acme.test", "grace@acme.test"]);
      const [mail] = sent;
      expect(mail?.subject).toMatch(/^OpenAI shuts down .+ on 14 January 2027$/);
      expect(mail?.subject).not.toContain("Reminder");
      expect(mail?.html).toContain("Support agent");
      expect(mail?.html).toContain("Answer relevancy");
      expect(mail?.html).toContain(
        "https://app.acme.test/support-agent/online-evaluations?drawer.open=onlineEvaluation&amp;drawer.monitorId=monitor_relevancy",
      );
    });

    /** @scenario "The reminder goes out 3 days before the shutdown" */
    it("emails them again three days before, marked as a reminder", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2026-12-31");
      await runOn("2027-01-10");
      expect(sent).toHaveLength(2);

      await runOn("2027-01-11");
      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toMatch(/^Reminder: /);
      expect(new Set(sent.map(({ idempotencyKey }) => idempotencyKey)).size).toBe(4);
    });

    /** @scenario "An organization that starts using the model late gets one email without the word reminder" */
    it("calls a first email in the last days no reminder", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2027-01-12");

      expect(sent).toHaveLength(2);
      expect(sent[0]?.subject).not.toContain("Reminder");
    });

    /** @scenario "The same email is never sent twice" */
    it("sends once however often it passes", async () => {
      const { sent, recorded, runOn } = mailWorld();

      await runOn("2026-12-31");
      await runOn("2026-12-31");
      await runOn("2027-01-01");

      expect(sent).toHaveLength(2);
      expect(recorded).toHaveLength(1);
    });

    /** @scenario "Nothing is sent from the day the model shuts down" */
    it("sends nothing from the day itself", async () => {
      const { sent, runOn } = mailWorld();

      await runOn("2027-01-14");

      expect(sent).toEqual([]);
    });
  });

  describe("when models that shut down on several days are in use", () => {
    const AUDIO_DAY = "2027-01-20";
    const CLAUDE_DAY = "2027-01-22";
    const [audioModel = "none"] = modelsStoppingOn(AUDIO_DAY);
    const [claudeModel = "none"] = modelsStoppingOn(CLAUDE_DAY);
    const nameOf = (modelId: string) => modelShutdownWordsOf({ modelId, date: SHUTDOWN_DAY }).model;
    const onModel = (model: string, name: string) =>
      monitorOn({ monitorId: `monitor_${name}`, name, ownModels: [model] });

    /** ACME with online evaluations a test can add to between two runs. */
    const worldWith = (...runs: MonitorModelRun[]) => ({
      runs,
      ...mailWorld({
        uses: usesOver({
          peers: {
            monitors: createApiFixture<MonitorApi>({ findEnabledOnModels: async () => runs }),
            modelProviders: modelProvidersWith({
              getExecutionProviders: async () => ({
                openai: providerRow(),
                anthropic: providerRow({ id: "provider_anthropic", provider: "anthropic" }),
              }),
            }),
          },
        }),
      }),
    });

    /** @scenario "One email names every model that shuts down within 14 days" */
    it("sends one email that gives each model its day, the earliest first", async () => {
      const { sent, recorded, runOn } = worldWith(
        onModel(claudeModel, "Alpha"),
        onModel(audioModel, "Beta"),
        onModel(STOPPING_MODEL, "Gamma"),
      );

      await runOn("2027-01-08");
      await runOn("2027-01-09");

      expect(addressesOf(sent)).toEqual(["ada@acme.test", "grace@acme.test"]);
      expect(sent[0]?.subject).toBe("Three models you use shut down from 14 January 2027");
      const html = sent[0]?.html ?? "";
      const inOrder = [
        `14 January 2027: ${nameOf(STOPPING_MODEL)}`,
        `20 January 2027: ${nameOf(audioModel)}`,
        `22 January 2027: ${nameOf(claudeModel)}`,
        ">Gamma<",
        ">Beta<",
        ">Alpha<",
      ].map((text) => html.indexOf(text));
      expect(inOrder).not.toContain(-1);
      expect(inOrder).toEqual(inOrder.toSorted((a, b) => a - b));
      expect(recorded).toHaveLength(1);
    });

    /** @scenario "The reminder names only the models of its day" */
    it("reminds of the model that is 3 days away and of no other", async () => {
      const { sent, runOn } = worldWith(
        onModel(STOPPING_MODEL, "Gamma"),
        onModel(claudeModel, "Alpha"),
      );

      await runOn("2027-01-08");
      await runOn("2027-01-11");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toMatch(/^Reminder: OpenAI shuts down .+ on 14 January 2027$/);
      expect(sent[2]?.html).toContain("Gamma");
      expect(sent[2]?.html).not.toContain("Alpha");
    });

    /** @scenario "A reminder and a first email due on the same day are one email" */
    it("puts both in one email that is not called a reminder", async () => {
      const { sent, runs, runOn } = worldWith(onModel(STOPPING_MODEL, "Gamma"));

      await runOn("2026-12-31");
      runs.push(onModel(claudeModel, "Alpha"));
      await runOn("2027-01-11");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).toBe("Two models you use shut down from 14 January 2027");
      expect(sent[2]?.html).toContain("Gamma");
      expect(sent[2]?.html).toContain("Alpha");
    });

    /** @scenario "A model used later is told on its own" */
    it("names only the later model, and names it once", async () => {
      const { sent, runs, runOn, preview } = worldWith(onModel(STOPPING_MODEL, "Gamma"));

      await runOn("2026-12-31");
      runs.push(onModel(OTHER_STOPPING_MODEL, "Delta"));
      await runOn("2027-01-05");
      await runOn("2027-01-06");

      expect(sent).toHaveLength(4);
      expect(sent[2]?.subject).not.toContain("Reminder");
      expect(sent[2]?.html).toContain("Delta");
      expect(sent[2]?.html).not.toContain("Gamma");
      const { organizations } = await preview({ shutdownDate: SHUTDOWN_DAY });
      expect(organizations).toMatchObject([{ sentStages: ["first"], onlineEvaluations: 2 }]);
    });
  });

  describe("when sending fails after the email was recorded", () => {
    /** @scenario "A run that stops after recording an email does not send it again" */
    it("leaves it at that on the next pass", async () => {
      const gateway = { isDown: true };
      const { sent, recorded, runOn, findUnsent } = mailWorld({
        sendEmail: async () => {
          if (gateway.isDown) throw new Error("the gateway is down");
        },
      });

      await runOn("2026-12-31");
      gateway.isDown = false;
      await runOn("2027-01-01");

      expect(recorded).toHaveLength(1);
      expect(sent).toEqual([]);
      expect(findUnsent()).toMatchObject({ failed: 2, error: { message: "the gateway is down" } });
    });
  });

  describe("when the release flag is off", () => {
    /** @scenario "An organization without the release flag is not emailed" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ isReleased: false });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });

    /** @scenario "An organization without the release flag is not emailed" */
    it("emails only the organization that has it on", async () => {
      const other = projectOf({ id: "project_other", organizationId: "organization_other" });
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [monitorOn({ projectId: other.id }), monitorOn()],
      });
      const { recorded, runOn } = mailWorld({
        isReleased: ["organization_other"],
        uses: usesOver({ projects: [projectOf(), other], peers: { monitors } }),
      });

      await runOn("2026-12-31");

      expect(recorded.map(({ organizationId }) => organizationId)).toEqual(["organization_other"]);
    });
  });

  describe("when the deployment has no public address", () => {
    /** @scenario "A deployment without mail or a public address sends and records nothing" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ publicBaseUrl: "" });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });
  });

  describe("when the deployment has no mail gateway", () => {
    /** @scenario "A deployment without mail or a public address sends and records nothing" */
    it("sends and records nothing", async () => {
      const { sent, recorded, runOn } = mailWorld({ hasGateway: false });

      await runOn("2026-12-31");

      expect([sent, recorded]).toEqual([[], []]);
    });
  });

  describe("when the model is not called at its provider's own API", () => {
    /** @scenario "A model that is not called at its provider's own API is left out" */
    it.each(offVendor)("emails no one about a model called $called", async ({ row }) => {
      const modelProviders = modelProvidersWith({
        getExecutionProviders: async () => ({ openai: providerRow(row) }),
      });
      const { sent, runOn, findSkipped } = mailWorld({
        uses: usesOver({ peers: { modelProviders } }),
      });

      await runOn("2026-12-31");

      expect(sent).toEqual([]);
      expect(findSkipped()).toBeUndefined();
    });
  });
});
