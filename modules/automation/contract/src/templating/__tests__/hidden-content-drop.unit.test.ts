/**
 * What a template prints for metadata a project hides.
 * Spec: modules/automation/specs/notifications-content-setting.feature
 */
import { describe, expect, it } from "vitest";

import { renderLiquid } from "../engine.ts";
import { renderTriggerEmail } from "../render-email.ts";
import { renderWebhookBody } from "../render-webhook-body.ts";
import { buildTemplateContext } from "../template-context.ts";

const SENTENCE = "[Hidden by this project's privacy setting]";
const REDACTED = "[REDACTED]";

function contextOf({
  metadata,
  marker = REDACTED,
}: {
  metadata: Record<string, unknown>;
  marker?: string;
}) {
  return buildTemplateContext({
    trigger: { id: "trg_1", name: "High latency", alertType: null },
    project: { name: "Acme", slug: "acme" },
    baseHost: "https://app.langwatch.ai",
    matches: [{ traceId: "trace_1", metadata }],
    hiddenTextMarker: marker,
  });
}

/** Renders a template in which `metadata` is the match's metadata. */
async function render(template: string, metadata: Record<string, unknown>) {
  return renderLiquid({
    template: `{% assign metadata = match.trace.metadata %}${template}`,
    context: contextOf({ metadata }),
  });
}

describe("trace metadata in a template", () => {
  describe("given a match whose custom metadata was hidden", () => {
    const hidden = { user_id: "user_1", labels: ["a", "b"], [REDACTED]: REDACTED };

    describe("when an email template quotes a custom field", () => {
      it("shows the sentence", async () => {
        const { subject, usedDefault, missingVariables } = await renderTriggerEmail({
          subjectTemplate: "Plan: {{ match.trace.metadata.plan }}",
          bodyTemplate: "{{ match.trace.metadata.user_id }}",
          context: contextOf({ metadata: { [SENTENCE]: SENTENCE }, marker: SENTENCE }),
        });

        expect(subject).toBe(`Plan: ${SENTENCE}`);
        expect(usedDefault).toBe(false);
        expect(missingVariables).toEqual([]);
      });
    });

    describe("when a webhook body quotes a custom field", () => {
      it("shows the marker as valid JSON", async () => {
        const { body, usedDefault } = await renderWebhookBody({
          template: `{% assign metadata = match.trace.metadata %}
            {"plan": {{ metadata.plan | json }}, "all": {{ metadata | json }}}`,
          context: contextOf({ metadata: hidden }),
        });

        expect(usedDefault).toBe(false);
        expect(JSON.parse(body)).toEqual({ plan: REDACTED, all: hidden });
      });
    });

    /** @scenario "A template that reads inside a hidden metadata field shows the marker" */
    it.each([
      ["a nested name", "{{ metadata.account.plan.tier }}", REDACTED],
      ["a list item", "{{ metadata.tags[0] }}", REDACTED],
      ["a field named first", "{{ metadata.first }}", REDACTED],
      ["the default filter", "{{ metadata.plan | default: 'none' }}", REDACTED],
      ["downcase", "{{ metadata.plan | downcase }}", "[redacted]"],
      ["truncate", "{{ metadata.plan | truncate: 7 }}", "[RED..."],
      ["escape", "{{ metadata.plan | escape }}", REDACTED],
      ["mrkdwn_escape", "{{ metadata.plan | mrkdwn_escape }}", REDACTED],
      ["a condition", "{% if metadata.plan %}{{ metadata.plan }}{% endif %}", REDACTED],
      ["a loop over a field", "{% for tag in metadata.tags %}{{ tag }}{% endfor %}", REDACTED],
    ])("shows the marker through %s", async (_name, template, expected) => {
      const { output } = await render(template, hidden);

      expect(output).toBe(expected);
    });

    /** @scenario "A template that reads inside a hidden metadata field shows the marker" */
    it.each([
      "{{ metadata.user_id }} {{ metadata.labels | join: ',' }} {{ metadata.labels[1] }}",
      "{{ metadata | json }}",
      "{{ metadata }}",
      "{{ metadata.size }}",
      "{% for field in metadata %}{{ field[0] }}={{ field[1] }};{% endfor %}",
    ])("renders what is shown as plain metadata does: %s", async (template) => {
      const { output } = await render(template, hidden);
      const plain = await renderLiquid({ template, context: { metadata: hidden } });

      expect(output).toBe(plain.output);
    });
  });

  describe("given a match whose metadata was not hidden", () => {
    describe("when a template quotes a field it has and one it does not have", () => {
      /** @scenario "A metadata field the trace does not have stays empty when nothing is hidden" */
      it("shows the value, then nothing", async () => {
        const { output, missingVariables } = await renderLiquid({
          template: "{{ match.trace.metadata.plan }}/{{ match.trace.metadata.tier }}",
          context: contextOf({ metadata: { plan: "pro" } }),
        });

        expect(output).toBe("pro/");
        expect(missingVariables).toEqual(["match.trace.metadata.tier"]);
      });
    });
  });
});
