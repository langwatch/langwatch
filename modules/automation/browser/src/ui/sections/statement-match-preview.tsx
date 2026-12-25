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
  hiddenTextMarkerOf,
  hidesText,
  messageMatchesOf,
  shortensMessageText,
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
  isExample,
  isHiding,
  isShortened,
}: {
  state: MessagePreviewState;
  /** Built from example data, so it is never read as a real match. */
  isExample: boolean;
  isHiding: boolean;
  isShortened: boolean;
}) {
  return (
    <VStack align="stretch" gap={2} data-testid="message-preview">
      {isExample && (
        <Text textStyle="xs" color="fg.muted">
          Example data
        </Text>
      )}
      <MessageState state={state} />
      {isHiding && (
        <Text textStyle="xs" color="fg.warning">
          The message that is sent can include the input and output hidden from you here.
        </Text>
      )}
      {isShortened && (
        <Text textStyle="xs" color="fg.muted">
          Long text is shortened here. The message that is sent can include all of it.
        </Text>
      )}
    </VStack>
  );
}

/** The body of a drawn message, as its template left it. */
function drawnTextOf(message: RenderedMessage): string {
  switch (message.channel) {
    case "email":
      return message.html;
    case "slack":
      return message.text;
    case "webhook":
      return message.body;
  }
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
  message: configuredMessage,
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
  /** The message configured on the stored automation, which its delivery carries. */
  message: string | null;
  cadence: NotificationCadence;
  rule: ValueAlertRule;
}) {
  const host = useAutomationHost();
  const state = useTriggerMatchPreview({ projectId, statement, plan, isConfirmed });
  const isValue = plan?.shape === "value";
  const traces = state.kind === "ready" ? state.traces : NO_TRACES;
  const isTextHiddenInMessages = state.kind === "ready" && state.isTextHiddenInMessages;
  const matches = messageMatchesOf({
    traces,
    cadence,
    marker: isTextHiddenInMessages ? hiddenTextMarkerOf(delivery.action) : undefined,
  });
  const isMessage = delivery.action !== "ADD_TO_DATASET";
  const message = useMessagePreview({
    draft: {
      projectId,
      name: name.trim(),
      delivery,
      templates,
      message: configuredMessage,
      matches: matches.length > 0 ? matches : EXAMPLE,
      rule: isValue ? rule : undefined,
    },
    isEnabled: isMessage && isSettled(state),
  });
  // A value alert watches one number, so it has no single traces to list.
  const hasTraces = !(state.kind === "unavailable" && state.reason === "value");
  if (state.kind === "idle" || (!hasTraces && !isMessage)) return null;

  const slug = host.project()?.slug ?? "";
  return (
    <SimpleGrid
      columns={{ base: 1, lg: isMessage && hasTraces ? 2 : 1 }}
      gap={6}
      data-testid="statement-match-preview"
    >
      {hasTraces && (
        <Titled title="What it matches">
          <MatchedTraces
            state={state}
            traceHref={(traceId) => `/${slug}/traces/${encodeURIComponent(traceId)}`}
          />
        </Titled>
      )}
      {isMessage && (
        <Titled title="What it sends">
          <MessagePreview
            state={isSettled(state) ? message : { kind: "loading" }}
            isExample={isSettled(state) && matches.length === 0}
            isHiding={!isTextHiddenInMessages && hidesText(traces.slice(0, matches.length))}
            isShortened={
              message.kind === "ready" &&
              shortensMessageText({
                drawn: drawnTextOf(message.message),
                action: delivery.action,
                templates,
              })
            }
          />
        </Titled>
      )}
    </SimpleGrid>
  );
}
