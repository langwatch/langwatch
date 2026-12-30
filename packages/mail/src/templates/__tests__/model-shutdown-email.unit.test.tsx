/** Spec: packages/mail/specs/mail-templates.feature */
import { describe, expect, it } from "vitest";

import { modelShutdownEmailProps, modelShutdownEmailTemplate } from "../model-shutdown-email.tsx";
import { renderMailTemplate } from "../registry.ts";

const propsOf = (fixture: string) =>
  modelShutdownEmailProps.parse(
    modelShutdownEmailTemplate.fixtures.find(({ name }) => name === fixture)?.props,
  );

async function mailOf(fixture: string) {
  const { subject, html, text } = await renderMailTemplate(
    modelShutdownEmailTemplate,
    propsOf(fixture),
  );
  // The plain text wraps its lines, so a sentence is read over any break.
  return { subject, html, text: text.replace(/\s+/g, " ") };
}

/** The two models of the fixtures, as the email names them. */
const [LARGE = "", MINI = ""] = propsOf("several models on one day").models.map(({ name }) => name);

describe("given a model that shuts down", () => {
  describe("when the first email is rendered", () => {
    /** @scenario "The model shutdown email says what stops, what uses it and where to change it" */
    it("names the model, the day, what uses it and where to change it", async () => {
      const { subject, html, text } = await mailOf("one model");

      expect(subject).toBe(`${MINI} shuts down on 14 January 2027`);
      expect(html).toContain(
        `From that day, OpenAI no longer answers calls to ${MINI}. These parts of ACME still use it:`,
      );
      expect(html).toContain("(topic clustering and 3 evaluators without their own model use it)");
      expect(text).toContain("pick another model in each one before 14 January. You change");
      expect(text).toContain("the default model in Settings, under Model providers");
      expect(text).toContain("Publish a workflow again after you change it.");
      for (const path of [
        "support-agent/online-evaluations/monitor_3Bn8xxL1",
        "support-agent/studio/workflow_9Qw4rrT2",
        "claims-triage/prompts?promptId=prompt_5Hj1mmV8",
      ]) {
        expect(html).toContain(`href="https://app.langwatch.ai/${path}"`);
      }
      expect(text).not.toContain(`(${MINI})`);
    });
  });

  describe("when the reminder is rendered with no default model and no workflow", () => {
    /** @scenario "The model shutdown reminder says so in its subject only" */
    it("marks the subject and keeps the heading", async () => {
      const { subject, html } = await mailOf("the reminder");

      expect(subject).toBe(`Reminder: ${MINI} shuts down on 14 January 2027`);
      expect(html).not.toContain("Reminder");
    });

    /** @scenario "The model shutdown email leaves out advice nothing listed needs" */
    it("says nothing of the default model or of publishing", async () => {
      const { text } = await mailOf("the reminder");

      expect(text.toLowerCase()).not.toContain("default model");
      expect(text).not.toContain("Publish");
    });
  });

  describe("when several models shut down that day", () => {
    /** @scenario "The model shutdown email says which model each name uses when several shut down" */
    it("counts the models and marks each name with its own", async () => {
      const { subject, html, text } = await mailOf("several models on one day");

      expect(subject).toBe("2 models you use shut down on 14 January 2027");
      expect(html).toContain(`OpenAI no longer answers calls to ${LARGE} and ${MINI}.`);
      expect(html).toContain("(1 evaluator without its own model uses it)");
      expect(text).toContain(`(${LARGE}) and 4 more`);
      expect(text).toContain("And 2 more projects.");
    });
  });
});
