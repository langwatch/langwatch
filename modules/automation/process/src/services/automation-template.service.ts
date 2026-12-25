import {
  type AutomationEmailPreview,
  defaultsForSourceKind,
  deriveContextWithMessage,
  EXAMPLE_MATCHES,
  renderTriggerSlack,
  renderWebhookBody,
  TemplateValidationError,
  TestFireUnavailableError,
  TRACE_DEFAULTS_WITH_MESSAGE,
  validateLiquid,
  buildExampleGraphAlertTemplateContext,
  buildExampleReportTemplateContext,
  buildTemplateContext,
  DEFAULT_WEBHOOK_CONTENT_TYPE,
  resolveSlackTemplateType,
  type GraphAlertTemplateContext,
  type ReportTemplateContext,
  type TemplateContext,
  type TemplateMatchInput,
  type TestFireInput,
  type TestFireResult,
  type TestFireTemplateDraft,
  type TriggerTemplateDefaults,
} from "@langwatch/automation-contract";
import { renderTriggerEmail } from "@langwatch/automation-contract/templating";
import { DispatchError } from "@langwatch/eventing";

import type { AutomationTestFire } from "../channels/automation-test-fire.channel.ts";

const SLACK_TEMPLATE_TYPES = ["string", "block_kit"] as const;
const SLACK_TEMPLATE_TYPE_SET: ReadonlySet<string> = new Set(SLACK_TEMPLATE_TYPES);
const LIQUID_TEMPLATE_COLUMNS = [
  "slackTemplate",
  "emailSubjectTemplate",
  "emailBodyTemplate",
] as const satisfies readonly (keyof TestFireTemplateDraft)[];

export type TemplatePreviewInput = Pick<
  TestFireInput,
  "trigger" | "project" | "draft" | "graphAlert" | "report"
> & {
  /** Real matches to render with; the example match when absent. */
  matches?: TemplateMatchInput[] | undefined;
  /** The automation's configured message, drawn after the matches as a delivery does. */
  message?: string | null | undefined;
};

type TestFireContext =
  | { sourceKind: "trace"; context: TemplateContext }
  | { sourceKind: "graphAlert"; context: GraphAlertTemplateContext }
  | { sourceKind: "report"; context: ReportTemplateContext };

export class AutomationTemplateService {
  private constructor(
    private readonly baseHost: string,
    private readonly delivery: AutomationTestFire,
  ) {}

  static create(input: {
    baseHost: string;
    delivery: AutomationTestFire;
  }): AutomationTemplateService {
    return new AutomationTemplateService(input.baseHost, input.delivery);
  }

  validate(draft: TestFireTemplateDraft): void {
    this.validateSlackType(draft);

    for (const column of LIQUID_TEMPLATE_COLUMNS) {
      const source = draft[column];
      if (typeof source !== "string" || source.trim() === "") {
        continue;
      }

      const result = validateLiquid(source);
      if (!result.valid) {
        throw new TemplateValidationError(column, result.error ?? "Invalid Liquid syntax");
      }
    }
  }

  async testFire(input: TestFireInput): Promise<TestFireResult> {
    this.validate(input.draft);

    const testContext = this.buildContext(input);
    const defaults = defaultsForSourceKind(testContext.sourceKind);

    if (input.channel === "email") {
      return this.sendEmail(input, testContext.context, defaults);
    }

    if (input.channel === "webhook") {
      return this.sendWebhook(input, testContext.context, defaults.webhookBody);
    }

    return this.sendSlack(input, testContext.context, defaults);
  }

  async previewEmail(input: TemplatePreviewInput): Promise<AutomationEmailPreview> {
    const { sourceKind, context } = this.buildContext(input);
    const content =
      sourceKind === "trace"
        ? {
            context: deriveContextWithMessage({ context, message: input.message ?? null }),
            defaults: TRACE_DEFAULTS_WITH_MESSAGE,
          }
        : { context, defaults: defaultsForSourceKind(sourceKind) };

    return renderTriggerEmail({
      subjectTemplate: input.draft.emailSubjectTemplate ?? null,
      bodyTemplate: input.draft.emailBodyTemplate ?? null,
      ...content,
    });
  }

  private validateSlackType(draft: TestFireTemplateDraft): void {
    const type = draft.slackTemplateType;
    const knownType = type === null || type === void 0 || SLACK_TEMPLATE_TYPE_SET.has(type);

    if (!knownType) {
      throw new TemplateValidationError(
        "slackTemplateType",
        `Invalid Slack template type "${type}". Allowed: ${SLACK_TEMPLATE_TYPES.join(", ")}.`,
      );
    }

    const source = draft.slackTemplate;
    const hasSource = typeof source === "string" && source.trim() !== "";
    if (hasSource && type == null) {
      throw new TemplateValidationError(
        "slackTemplateType",
        'slackTemplate is set but slackTemplateType is missing. Pick "string" or "block_kit".',
      );
    }
  }

  private buildContext(input: TemplatePreviewInput): TestFireContext {
    if (input.report) {
      return {
        sourceKind: "report",
        context: buildExampleReportTemplateContext({
          baseHost: this.baseHost,
          project: input.project,
          trigger: { name: input.trigger.name },
          sourceKind: input.report.sourceKind,
          scheduleLabel: input.report.scheduleLabel,
        }),
      };
    }

    if (input.graphAlert) {
      return {
        sourceKind: "graphAlert",
        context: buildExampleGraphAlertTemplateContext({
          baseHost: this.baseHost,
          project: input.project,
          trigger: input.trigger,
          graph: { name: input.graphAlert.graphName },
          metricLabel: input.graphAlert.metricLabel,
          condition: {
            operator: input.graphAlert.operator,
            threshold: input.graphAlert.threshold,
            timePeriodMinutes: input.graphAlert.timePeriodMinutes,
            periodLabel: input.graphAlert.periodLabel,
          },
        }),
      };
    }

    return {
      sourceKind: "trace",
      context: buildTemplateContext({
        trigger: {
          id: "preview",
          name: input.trigger.name,
          alertType: input.trigger.alertType,
        },
        project: input.project,
        baseHost: this.baseHost,
        matches: input.matches ?? EXAMPLE_MATCHES,
      }),
    };
  }

  private async sendEmail(
    input: TestFireInput,
    context: TemplateContext | GraphAlertTemplateContext | ReportTemplateContext,
    defaults: TriggerTemplateDefaults,
  ): Promise<TestFireResult> {
    if (input.recipients.length === 0) {
      throw new TestFireUnavailableError(
        "email",
        "This automation has no email recipients to test-fire to.",
      );
    }

    const rendered = await renderTriggerEmail({
      subjectTemplate: input.draft.emailSubjectTemplate ?? null,
      bodyTemplate: input.draft.emailBodyTemplate ?? null,
      context,
      defaults,
      testFire: true,
    });

    await this.delivery.sendEmail({
      recipients: input.recipients,
      subject: rendered.subject,
      html: rendered.html,
    });

    return {
      channel: "email",
      recipientCount: input.recipients.length,
      usedDefault: rendered.usedDefault,
      missingVariables: rendered.missingVariables,
      errors: rendered.errors,
    };
  }

  private async sendWebhook(
    input: TestFireInput,
    context: TemplateContext | GraphAlertTemplateContext | ReportTemplateContext,
    defaultBody: string,
  ): Promise<TestFireResult> {
    const destination = input.webhookDestination;
    if (!destination) {
      throw new TestFireUnavailableError(
        "webhook",
        "This automation has no endpoint URL to test-fire to.",
      );
    }

    const contentType = destination.contentType ?? DEFAULT_WEBHOOK_CONTENT_TYPE;
    const rendered = await renderWebhookBody({
      template: destination.bodyTemplate,
      context,
      contentType,
      defaultBody,
    });
    const response = await this.delivery
      .sendWebhook({
        url: destination.url,
        method: destination.method,
        headers: destination.headers,
        signingSecrets: destination.signingSecrets,
        body: rendered.body,
        contentType,
        triggerName: input.trigger.name,
      })
      .catch((error: unknown) => {
        if (error instanceof DispatchError && error.customerMessage) {
          throw new TestFireUnavailableError("webhook", error.customerMessage);
        }
        throw error;
      });

    return {
      channel: "webhook",
      recipientCount: 1,
      usedDefault: rendered.usedDefault,
      missingVariables: rendered.missingVariables,
      errors: rendered.errors,
      httpStatus: response.status,
    };
  }

  private async sendSlack(
    input: TestFireInput,
    context: TemplateContext | GraphAlertTemplateContext | ReportTemplateContext,
    defaults: TriggerTemplateDefaults,
  ): Promise<TestFireResult> {
    const rendered = await renderTriggerSlack({
      templateType: resolveSlackTemplateType({
        configured: input.draft.slackTemplateType,
        deliveryMethod: input.botDestination ? "bot" : "webhook",
      }),
      template: input.draft.slackTemplate ?? null,
      context,
      defaults,
      testFire: true,
      allowGatedBlocks: input.botDestination ? true : void 0,
    });

    const webhook = input.webhook;
    if (!input.botDestination && !webhook) {
      throw new TestFireUnavailableError(
        "slack",
        "This automation has no Slack webhook to test-fire to.",
      );
    }
    try {
      if (input.botDestination) {
        await this.delivery.sendSlackBot({ ...input.botDestination, payload: rendered.payload });
      } else if (webhook) {
        await this.delivery.sendSlack({ webhook, payload: rendered.payload });
      }
    } catch (error) {
      if (error instanceof DispatchError && error.customerMessage) {
        throw new TestFireUnavailableError("slack", error.customerMessage);
      }
      throw error;
    }

    return {
      channel: "slack",
      recipientCount: 1,
      usedDefault: rendered.usedDefault,
      missingVariables: rendered.missingVariables,
      errors: rendered.errors,
    };
  }
}
