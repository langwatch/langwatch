/**
 * Under the statement editor: the traces its query matched lately and, beside them, the message
 * the chosen channel would get. Spec: modules/automation/specs/trigger-match-preview.feature
 */
import {
  EXAMPLE_MATCH,
  type NotificationCadence,
  type TriggerMatchPlan,
  type TriggerTemplateDraft,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import { Button, SimpleGrid, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import type { ReactNode } from "react";

import {
  useMessagePreview,
  type MessagePreviewState,
  type RenderedMessage,
} from "../../behavior/use-message-preview.ts";
import {
  useTriggerMatchPreview,
  type TriggerMatchPreviewState,
} from "../../behavior/use-trigger-match-preview.ts";
import {
  CompactEmailPreview,
  CompactSlackPreview,
} from "../../features/authoring/ui/sections/template-authoring.tsx";
import { BodyPreview } from "../../features/authoring/ui/sections/webhook.client.tsx";
import { useAutomationHost } from "../../model/automation-host.ts";
import type { DeliveryDraft } from "../../model/delivery-draft.ts";
import {
  hidesText,
  messageMatchesOf,
  type MatchedTrace,
  type MessageMatch,
} from "../../model/trigger-match-preview.ts";
import { MatchedTraces } from "../blocks/matched-traces.tsx";

const EXAMPLE: readonly MessageMatch[] = [
  {
    traceId: EXAMPLE_MATCH.traceId ?? "",
    input: EXAMPLE_MATCH.input ?? "",
    output: EXAMPLE_MATCH.output ?? "",
  },
];

const NO_TRACES: readonly MatchedTrace[] = [];

function Titled({ title, children }: { title: string; children: ReactNode }) {
  return (
    <VStack align="stretch" gap={2} minWidth={0}>
      <Text textStyle="sm" fontWeight="medium">
        {title}
      </Text>
      {children}
    </VStack>
  );
}

/** What the message is built from, so example data is never read as a real match. */
function sourceWords({
  isValue,
  matches,
  cadence,
}: {
  isValue: boolean;
  matches: readonly MessageMatch[];
  cadence: NotificationCadence;
}): string {
  if (isValue) return "An example alert with your threshold. The numbers in it are made up.";
  if (matches.length === 0) return "Shown with example data, not a real trace.";
  if (cadence === "immediate") return "Built from the first trace listed. Long text is cut here.";
  return "Built from the traces listed, sent as one message. Long text is cut here.";
}

/** An email or incoming-webhook Slack message without its own template is sent more plainly. */
function hasPlainerDelivery({
  delivery,
  templates,
  isValue,
}: {
  delivery: DeliveryDraft;
  templates: TriggerTemplateDraft | undefined;
  isValue: boolean;
}): boolean {
  if (isValue) return false;
  if (delivery.action === "SEND_EMAIL") {
    return !templates?.emailSubjectTemplate && !templates?.emailBodyTemplate;
  }
  return (
    delivery.action === "SEND_SLACK_MESSAGE" &&
    delivery.slackChannelId === "" &&
    !templates?.slackTemplate
  );
}

function MessageBody({ message }: { message: RenderedMessage }) {
  switch (message.channel) {
    case "email":
      return (
        <CompactEmailPreview subject={message.subject} html={message.html} previewHeight="320px" />
      );
    case "slack":
      return <CompactSlackPreview payload={{ text: message.text }} />;
    case "webhook":
      return (
        <BodyPreview preview={{ payload: message, errors: [] }} contentType={message.contentType} />
      );
  }
}

function MessageState({ state }: { state: MessagePreviewState }) {
  switch (state.kind) {
    case "none":
      return null;
    case "loading":
      return <SkeletonRows rows={3} label="Drawing the message" />;
    case "failed":
      return (
        <VStack align="start" gap={2} role="alert">
          <Text textStyle="sm" color="fg.error">
            {state.words}
          </Text>
          {state.retry && (
            <Button size="xs" variant="outline" onClick={state.retry}>
              Try again
            </Button>
          )}
        </VStack>
      );
    case "ready":
      return <MessageBody message={state.message} />;
  }
}

function MessagePreview({
  state,
  source,
  isHiding,
  isPlainer,
}: {
  state: MessagePreviewState;
  source: string;
  isHiding: boolean;
  isPlainer: boolean;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="message-preview">
      <Text textStyle="xs" color="fg.muted">
        {source}
      </Text>
      <MessageState state={state} />
      {isHiding && (
        <Text textStyle="xs" color="fg.warning">
          The message that is sent includes the input and output hidden from you here.
        </Text>
      )}
      {isPlainer && (
        <Text textStyle="xs" color="fg.muted">
          This is the message Send a test sends. A real match has the same text in a plainer layout.
        </Text>
      )}
    </VStack>
  );
}

/** Whether the trace half has settled, so the message never shows an example first. */
function isSettled(state: TriggerMatchPreviewState): boolean {
  return state.kind !== "idle" && state.kind !== "loading";
}

export function StatementMatchPreview({
  projectId,
  statement,
  plan,
  isConfirmed,
  name,
  delivery,
  templates,
  cadence,
  rule,
}: {
  projectId: string;
  statement: string;
  plan: TriggerMatchPlan | undefined;
  isConfirmed: boolean;
  name: string;
  delivery: DeliveryDraft;
  templates: TriggerTemplateDraft | undefined;
  cadence: NotificationCadence;
  rule: ValueAlertRule;
}) {
  const host = useAutomationHost();
  const state = useTriggerMatchPreview({ projectId, statement, plan, isConfirmed });
  const isValue = plan?.shape === "value";
  const traces = state.kind === "ready" ? state.traces : NO_TRACES;
  const matches = messageMatchesOf({ traces, cadence });
  const isMessage = delivery.action !== "ADD_TO_DATASET";
  const message = useMessagePreview({
    draft: {
      projectId,
      name: name.trim(),
      delivery,
      templates,
      matches: matches.length > 0 ? matches : EXAMPLE,
      rule: isValue ? rule : undefined,
    },
    isEnabled: isMessage && isSettled(state),
  });
  if (state.kind === "idle") return null;

  const slug = host.project()?.slug ?? "";
  return (
    <SimpleGrid
      columns={{ base: 1, lg: isMessage ? 2 : 1 }}
      gap={6}
      data-testid="statement-match-preview"
    >
      <Titled title="What it matches">
        <MatchedTraces
          state={state}
          traceHref={(traceId) => `/${slug}/traces/${encodeURIComponent(traceId)}`}
        />
      </Titled>
      {isMessage && (
        <Titled title="What it sends">
          <MessagePreview
            state={isSettled(state) ? message : { kind: "loading" }}
            source={sourceWords({ isValue, matches, cadence })}
            isHiding={hidesText(traces.slice(0, matches.length))}
            isPlainer={hasPlainerDelivery({ delivery, templates, isValue })}
          />
        </Titled>
      )}
    </SimpleGrid>
  );
}
