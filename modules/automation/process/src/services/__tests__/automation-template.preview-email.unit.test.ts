import {
  AlertType,
  automationApiPreviewEmailInputSchema,
  automationApiPreviewMatchedEmailInputSchema,
  buildExampleGraphAlertTemplateContext,
  defaultsForSourceKind,
  EXAMPLE_MATCH,
} from "@langwatch/automation-contract";
import { renderTriggerEmail } from "@langwatch/automation-contract/templating";
import { describe, expect, it } from "vitest";

import type { AutomationTestFire } from "../../channels/automation-test-fire.channel.ts";
import { AutomationTemplateService } from "../automation-template.service.ts";

const BASE_HOST = "https://app.langwatch.ai";
const PROJECT = { name: "Acme", slug: "acme" };

function makeService() {
  const refuse = async (): Promise<never> => {
    throw new Error("a preview never delivers");
  };
  const delivery: AutomationTestFire = {
    sendEmail: refuse,
    sendSlack: refuse,
    sendSlackBot: refuse,
    sendWebhook: refuse,
  };
  return AutomationTemplateService.create({ baseHost: BASE_HOST, delivery });
}

describe("AutomationTemplateService.previewEmail", () => {
  describe("when the draft is a trace automation", () => {
    it("renders the same email renderTriggerEmail produces over the example context", async () => {
      const preview = await makeService().previewEmail({
        trigger: { name: "Slow traces", alertType: null },
        project: PROJECT,
        draft: { emailSubjectTemplate: "Hi {{ trigger.name }}", emailBodyTemplate: "# Body" },
        graphAlert: null,
        report: null,
      });

      expect(preview.subject).toBe("Hi Slow traces");
      expect(preview.html).toContain("<h1>Body</h1>");
      expect(preview.usedDefault).toBe(false);
    });
  });

  describe("when the draft carries the matches it would send", () => {
    /** @scenario "An email preview is built from the matches it is given" */
    it("renders those matches and none of the example data", async () => {
      const { matches, trigger, draft } = automationApiPreviewMatchedEmailInputSchema.parse({
        projectId: "project-1",
        trigger: { name: "Refund requests", alertType: null },
        draft: {},
        matches: [
          { traceId: "trace-1", input: "I want my money back", output: "Refund started" },
          { traceId: "trace-2", input: "Cancel my order", output: "Order cancelled" },
        ],
      });

      const { html } = await makeService().previewEmail({
        trigger,
        project: PROJECT,
        draft,
        graphAlert: null,
        report: null,
        matches,
      });

      for (const text of ["I want my money back", "Refund started", "Cancel my order"]) {
        expect(html).toContain(text);
      }
      expect(html).toContain("/acme/traces/trace-2");
      expect(html).not.toContain(EXAMPLE_MATCH.input);
    });
  });

  describe("when a match's text was shortened for the preview", () => {
    /** @scenario "The preview says when it shortens long text" */
    it("keeps the mark that ends it, only where the template draws the end of the text", async () => {
      const cut = `${"y".repeat(900)}...\u2060`;
      const preview = async (emailBodyTemplate: string) => {
        const { html } = await makeService().previewEmail({
          trigger: { name: "Refund requests", alertType: null },
          project: PROJECT,
          draft: { emailBodyTemplate },
          graphAlert: null,
          report: null,
          matches: [{ traceId: "trace-1", input: "I want my money back", output: cut }],
        });
        return html;
      };

      expect(await preview("Said: {{ matches[0].trace.output }}")).toContain("...\u2060");
      expect(await preview("{{ matches[0].trace.output | markdown_escape }}")).toContain("\u2060");
      expect(await preview("A trace matched.")).not.toContain("\u2060");
    });
  });

  describe("when the automation has a configured message", () => {
    /** @scenario "The preview shows the message configured on the automation" */
    it("draws it after the matches, and in a template of its own", async () => {
      const preview = async (draft: { emailBodyTemplate?: string }) => {
        const { html } = await makeService().previewEmail({
          trigger: { name: "Refund requests", alertType: null },
          project: PROJECT,
          draft,
          graphAlert: null,
          report: null,
          matches: [{ traceId: "trace-1", input: "I want my money back", output: "Done" }],
          message: "Call the customer back",
        });
        return html;
      };

      const html = await preview({});
      expect(html).toContain("Done");
      expect(html.indexOf("Call the customer back")).toBeGreaterThan(html.indexOf("Done"));
      expect(await preview({ emailBodyTemplate: "Note: {{ message }}" })).toContain(
        "Note: Call the customer back",
      );
    });
  });

  describe("when the draft is a batch alert", () => {
    it("names the batch and no rolling window", async () => {
      const { html } = await makeService().previewEmail({
        trigger: { name: "Pass rate", alertType: null },
        project: PROJECT,
        draft: {},
        graphAlert: {
          metricLabel: "batch pass rate (%)",
          threshold: 90,
          periodLabel: "latest batch",
        },
        report: null,
      });

      expect(html).toContain("latest batch");
      expect(html).not.toContain("30 minutes");
    });
  });

  describe("when the draft is a graph alert", () => {
    it("matches renderTriggerEmail with the alert example context and defaults", async () => {
      const preview = await makeService().previewEmail({
        trigger: { name: "Latency", alertType: AlertType.WARNING },
        project: PROJECT,
        draft: {},
        graphAlert: { graphName: "p95", threshold: 3 },
        report: null,
      });

      const expected = await renderTriggerEmail({
        subjectTemplate: null,
        bodyTemplate: null,
        context: buildExampleGraphAlertTemplateContext({
          baseHost: BASE_HOST,
          project: PROJECT,
          trigger: { name: "Latency", alertType: AlertType.WARNING },
          graph: { name: "p95" },
          condition: { threshold: 3 },
        }),
        defaults: defaultsForSourceKind("graphAlert"),
      });

      expect(preview).toEqual(expected);
    });
  });

  describe("when the draft is a report on its own schedule", () => {
    it("names that schedule in the subject and body, through the wire schema", async () => {
      const { report, trigger, draft } = automationApiPreviewEmailInputSchema.parse({
        projectId: "project-1",
        trigger: { name: "Quarter hour", alertType: null },
        draft: {},
        report: { sourceKind: "traceQuery", scheduleLabel: "*/15 * * * * (Europe/Amsterdam)" },
      });

      const preview = await makeService().previewEmail({
        trigger,
        project: PROJECT,
        draft,
        graphAlert: null,
        report,
      });

      expect(preview.subject).toContain("*/15 * * * * (Europe/Amsterdam)");
      expect(preview.html).toContain("*/15 * * * * (Europe/Amsterdam)");
      expect(preview.subject).not.toContain("every Monday");
    });
  });
});
