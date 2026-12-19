/**
 * Secret registry for all automation channels; each channel defines how its
 * own params are sealed and opened through the trigger repository.
 */
import {
  annotationQueueProvider as annotationQueueShared,
  datasetProvider as datasetShared,
  askLangyProvider as askLangyShared,
  labelProvider as labelShared,
  emailProvider as emailShared,
  slackActionParamsSchema,
  slackProvider as slackShared,
  TriggerAction,
  webhookActionParamsSchema,
  webhookProvider as webhookShared,
  webhookUrlSchema,
  type SharedDef,
} from "@langwatch/automation-contract";
import { WEBHOOK_HEADER_VALUE_KEPT } from "@langwatch/webhook-contract";
import { z, type ZodTypeAny } from "zod";

/** The Slack fields without the save-time refinement: a persist reads, it does not refuse. */
const slackStoredFieldsSchema = z.object(slackActionParamsSchema.shape);

import { AutomationSlackSecretsService } from "#features/slack/services/automation-slack-secrets.service";
import type { TriggerSecretSeal } from "#repositories/trigger.repository";
import {
  AutomationWebhookSecretsService,
  type AutomationWebhookProvider,
  type AutomationWebhookStoredParams,
} from "#services/automation-webhook-secrets.service";

/** What a channel's persist hook is handed. */
interface PersistActionParamsArgs {
  /** Schema-parsed wire `actionParams` for this channel. */
  incoming: unknown;
  /**
   * Lazily loads the saved row's stored `actionParams`, or `undefined`
   * while creating. Called only when a channel needs stored secrets (a
   * kept sentinel, say), so a plain save skips the extra read.
   */
  loadExisting: () => Promise<unknown>;
}

/** The server half of one channel. */
interface ServerDef {
  /** The discriminator stored on the trigger row. */
  readonly action: TriggerAction;
  /**
   * Turns wire `actionParams` into their at-rest shape. Throws a
   * `HandledError` subclass for a failure the author can act on.
   */
  persistActionParams?(args: PersistActionParamsArgs): Promise<unknown>;
  /** Strips secrets before a stored row leaves the server. */
  redactActionParams?(params: unknown): unknown;
}

/** One channel: its portable definition, and its process-owned secret half. */
interface ServerEntry {
  shared: SharedDef;
  server: ServerDef;
}

/** The five channels' secret handling, sealed and opened by the trigger repository. */
export class AutomationProviderRegistryService {
  static create(
    triggers: TriggerSecretSeal,
    { allowInsecureLocalUrls = false }: { allowInsecureLocalUrls?: boolean } = {},
  ): AutomationProviderRegistryService {
    return new AutomationProviderRegistryService(triggers, allowInsecureLocalUrls);
  }

  /** The webhook channel's secret capability, exposed for the two read paths. */
  readonly webhooks: AutomationWebhookProvider;

  private readonly slack: AutomationSlackSecretsService;
  private readonly providers: Record<TriggerAction, ServerEntry>;

  private constructor(triggers: TriggerSecretSeal, allowInsecureLocalUrls: boolean) {
    const webhookSchema = z.object({
      ...webhookActionParamsSchema.shape,
      url: webhookUrlSchema({ allowInsecureLocalUrls }),
    });
    this.webhooks = AutomationWebhookSecretsService.create(triggers);
    this.slack = AutomationSlackSecretsService.create(triggers);
    this.providers = {
      [TriggerAction.SEND_EMAIL]: {
        shared: emailShared,
        server: { action: TriggerAction.SEND_EMAIL },
      },
      [TriggerAction.SEND_SLACK_MESSAGE]: {
        shared: slackShared,
        server: this.slackServer(),
      },
      [TriggerAction.SEND_WEBHOOK]: {
        shared: { ...webhookShared, actionParamsSchema: webhookSchema },
        server: this.webhookServer(webhookSchema),
      },
      [TriggerAction.ADD_TO_DATASET]: {
        shared: datasetShared,
        server: { action: TriggerAction.ADD_TO_DATASET },
      },
      [TriggerAction.ADD_TO_ANNOTATION_QUEUE]: {
        shared: annotationQueueShared,
        server: { action: TriggerAction.ADD_TO_ANNOTATION_QUEUE },
      },
      [TriggerAction.ADD_LABEL]: {
        shared: labelShared,
        server: { action: TriggerAction.ADD_LABEL },
      },
      [TriggerAction.ASK_LANGY]: {
        shared: askLangyShared,
        server: { action: TriggerAction.ASK_LANGY },
      },
    };
  }

  /**
   * The Zod schema for one action's `actionParams`. The upsert procedure
   * parses against it, so a malformed payload is refused per action type.
   */
  actionParamsSchemaFor(action: TriggerAction): ZodTypeAny {
    return this.providers[action].shared.actionParamsSchema;
  }

  /**
   * Turns schema-parsed wire `actionParams` into their at-rest shape through
   * the channel's persist hook: secrets encrypted, kept sentinels resolved.
   * The identity for a channel with no secrets.
   */
  async persistActionParamsFor(
    action: TriggerAction,
    args: PersistActionParamsArgs,
  ): Promise<unknown> {
    // A row naming a channel this server no longer offers has no at-rest
    // form to prepare, so it is stored as it was sent.
    const entry: ServerEntry | undefined = this.providers[action];
    const server = entry?.server;
    return server?.persistActionParams ? server.persistActionParams(args) : args.incoming;
  }

  /** Strips secrets from stored `actionParams` before the row leaves. */
  redactActionParamsFor(action: TriggerAction, params: unknown): unknown {
    // Fail closed: a legacy row can carry an action value no channel claims —
    // after one is removed, say. Returning the params unredacted would leak
    // whatever secrets that action stored, so return nothing instead.
    const entry = this.providers[action] as ServerEntry | undefined;
    if (!entry) return {};
    const { server } = entry;
    return server.redactActionParams ? server.redactActionParams(params) : params;
  }

  /** The custom headers a webhook delivery carries. */
  decryptWebhookHeaders(stored: AutomationWebhookStoredParams): Record<string, string> {
    return this.webhooks.decryptHeaders(stored);
  }

  /** The secrets a webhook delivery is signed with. */
  decryptWebhookSigningSecrets(stored: AutomationWebhookStoredParams): readonly string[] {
    return this.webhooks.decryptSigningSecrets(stored);
  }

  private slackServer(): ServerDef {
    const slack = this.slack;
    return {
      action: TriggerAction.SEND_SLACK_MESSAGE,
      // Every caller has already held the payload to the full, refined schema.
      persistActionParams: async ({ incoming }: PersistActionParamsArgs) =>
        slack.persist({ incoming: slackStoredFieldsSchema.parse(incoming) }),
      redactActionParams: (params) => slack.redact(params),
    };
  }

  private webhookServer(schema: typeof webhookActionParamsSchema): ServerDef {
    const webhooks = this.webhooks;
    return {
      action: TriggerAction.SEND_WEBHOOK,
      persistActionParams: async ({ incoming, loadExisting }: PersistActionParamsArgs) => {
        const params = schema.parse(incoming);
        const needsExisting =
          Object.values(params.headers ?? {}).includes(WEBHOOK_HEADER_VALUE_KEPT) ||
          (params.signingSecret ?? null) !== null;
        const existingValue = needsExisting ? await loadExisting() : undefined;
        const existing =
          existingValue === undefined || existingValue === null
            ? undefined
            : (existingValue as AutomationWebhookStoredParams);

        return webhooks.persist({ incoming: params, existing });
      },
      redactActionParams: (params) => webhooks.redact(webhooks.parseStored(params ?? {})),
    };
  }
}
