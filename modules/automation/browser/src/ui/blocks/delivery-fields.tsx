/**
 * The destination controls the statement editor and the follow-up actions block share: one
 * "Send to" picker over email, each Slack connection and a webhook, then the one field that
 * destination needs; or, for a dataset, the dataset picker.
 */
import { HStack, Input, NativeSelect, Text } from "@langwatch/design-system/primitives";

import {
  keptOnDatasetChange,
  parseMembers,
  type DeliveryDraft,
  type NamedRef,
  type SlackDestination,
} from "../../model/delivery-draft.ts";

const EMAIL = "email";
const WEBHOOK = "webhook";
const SLACK_PREFIX = "slack:";

function destinationKey(draft: DeliveryDraft): string {
  if (draft.action === "SEND_SLACK_MESSAGE") return `${SLACK_PREFIX}${draft.slackIntegrationId}`;
  return draft.action === "SEND_WEBHOOK" ? WEBHOOK : EMAIL;
}

function draftForKey({ key, draft }: { key: string; draft: DeliveryDraft }): DeliveryDraft {
  if (key.startsWith(SLACK_PREFIX)) {
    return {
      action: "SEND_SLACK_MESSAGE",
      slackIntegrationId: key.slice(SLACK_PREFIX.length),
      slackChannelId: draft.action === "SEND_SLACK_MESSAGE" ? draft.slackChannelId : "",
    };
  }
  if (key === WEBHOOK) return { action: "SEND_WEBHOOK", url: "" };
  return { action: "SEND_EMAIL", members: draft.action === "SEND_EMAIL" ? draft.members : [] };
}

/** A labelled inline picker, as the mock's "Send to [#channel ▾]". */
function InlineSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <HStack gap={1.5}>
      <Text as="span" textStyle="xs" color="fg.muted">
        {label}
      </Text>
      <NativeSelect.Root size="xs" width="auto">
        <NativeSelect.Field
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {children}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </HStack>
  );
}

export function DeliveryFields({
  draft,
  onChange,
  slackConnections,
  datasets,
  canEmail = true,
}: {
  draft: DeliveryDraft;
  onChange: (draft: DeliveryDraft) => void;
  slackConnections: readonly SlackDestination[];
  datasets: readonly NamedRef[];
  /** Whether the installation has a mail provider; without one Email shows but cannot be picked. */
  canEmail?: boolean;
}) {
  if (draft.action === "ADD_TO_DATASET") {
    return (
      <InlineSelect
        label="Add to"
        value={draft.datasetId}
        onChange={(datasetId) =>
          onChange({
            action: "ADD_TO_DATASET",
            datasetId,
            kept: keptOnDatasetChange({ kept: draft.kept, from: draft.datasetId, to: datasetId }),
          })
        }
      >
        <option value="">Pick a dataset</option>
        {datasets.map((dataset) => (
          <option key={dataset.id} value={dataset.id}>
            {dataset.name}
          </option>
        ))}
      </InlineSelect>
    );
  }
  const connection =
    draft.action === "SEND_SLACK_MESSAGE"
      ? slackConnections.find((c) => c.id === draft.slackIntegrationId)
      : undefined;
  return (
    <HStack gap={2} flexWrap="wrap">
      <InlineSelect
        label="Send to"
        value={destinationKey(draft)}
        onChange={(key) => onChange(draftForKey({ key, draft }))}
      >
        <option value={EMAIL} disabled={!canEmail}>
          {canEmail ? "Email" : "Email (not set up on this installation)"}
        </option>
        {slackConnections.map((slack) => (
          <option key={slack.id} value={`${SLACK_PREFIX}${slack.id}`}>
            Slack: {slack.name}
          </option>
        ))}
        <option value={WEBHOOK}>Webhook</option>
      </InlineSelect>
      {draft.action === "SEND_EMAIL" && (
        <Input
          size="xs"
          width="240px"
          aria-label="Email addresses"
          placeholder="name@company.com"
          defaultValue={draft.members.join(", ")}
          onChange={(event) =>
            onChange({ action: "SEND_EMAIL", members: parseMembers(event.target.value) })
          }
        />
      )}
      {draft.action === "SEND_WEBHOOK" && (
        <Input
          size="xs"
          width="280px"
          aria-label="Webhook URL"
          placeholder="https://"
          value={draft.url}
          onChange={(event) => onChange({ ...draft, url: event.target.value })}
        />
      )}
      {draft.action === "SEND_SLACK_MESSAGE" && connection?.kind === "BOT" && (
        <Input
          size="xs"
          width="160px"
          aria-label="Slack channel ID"
          placeholder="C0123ABCD"
          value={draft.slackChannelId}
          onChange={(event) => onChange({ ...draft, slackChannelId: event.target.value.trim() })}
        />
      )}
    </HStack>
  );
}
