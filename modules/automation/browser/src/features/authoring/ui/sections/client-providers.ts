import { TriggerAction } from "@langwatch/automation-contract";

import {
  createClientProviderRegistry,
  initialSlices as initialProviderSlices,
  isNotifyProviderAction,
  type AllSlices as ProviderAllSlices,
  type NotifyPreview as ProviderNotifyPreview,
  type SliceFor as ProviderSliceFor,
} from "../../../../model/provider-registry.ts";
import type { DatasetSlice } from "../../model/dataset-slice.ts";
import { createAutomationDraftModel } from "../../model/draft-reducer.ts";
import type { SlackSlice } from "../../model/slack-slice.ts";
import annotationQueueClient, { type AnnotationQueueSlice } from "./annotation-queue.client.tsx";
import askLangyClient from "./ask-langy.client.tsx";
import datasetClient from "./dataset.client.tsx";
import emailClient, { type EmailSlice } from "./email.client.tsx";
import labelClient, { type LabelSlice } from "./label.client.tsx";
import slackClient from "./slack.client.tsx";
import webhookClient, { type WebhookSlice } from "./webhook.client.tsx";

export const CLIENT_PROVIDERS = createClientProviderRegistry({
  [TriggerAction.SEND_EMAIL]: emailClient,
  [TriggerAction.SEND_SLACK_MESSAGE]: slackClient,
  [TriggerAction.SEND_WEBHOOK]: webhookClient,
  [TriggerAction.ADD_TO_DATASET]: datasetClient,
  [TriggerAction.ADD_TO_ANNOTATION_QUEUE]: annotationQueueClient,
  [TriggerAction.ADD_LABEL]: labelClient,
  [TriggerAction.ASK_LANGY]: askLangyClient,
});

export const AUTOMATION_DRAFT_MODEL = createAutomationDraftModel(CLIENT_PROVIDERS);

export type AutomationProviderRegistry = typeof CLIENT_PROVIDERS;
export type AutomationProviderClients = {
  [A in TriggerAction]: AutomationProviderRegistry[A]["client"];
};
export type SliceFor<A extends TriggerAction> = ProviderSliceFor<AutomationProviderClients, A>;
export type AllSlices = ProviderAllSlices<AutomationProviderClients>;
export type NotifyPreview = ProviderNotifyPreview<AutomationProviderClients>;

export const initialSlices = (): AllSlices => initialProviderSlices(CLIENT_PROVIDERS);

export const NOTIFY_PROVIDERS = Object.values(CLIENT_PROVIDERS).filter((entry) =>
  isNotifyProviderAction(entry.shared.action),
);
export const ACTION_PROVIDERS = Object.values(CLIENT_PROVIDERS).filter(
  (entry) => !isNotifyProviderAction(entry.shared.action),
);

export type {
  AnnotationQueueSlice,
  DatasetSlice,
  EmailSlice,
  LabelSlice,
  SlackSlice,
  WebhookSlice,
};
