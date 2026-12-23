/**
 * The Results tab's Topics card: each topic's share of the window's conversations and, from
 * another evaluation's verdicts, the share resolved. A topic opens the traces it labelled.
 * Spec: modules/monitor/specs/online-evaluation-editor-topic-clustering.feature.
 */

import { Card } from "@langwatch/design-system/card";
import { ChartEmptyState } from "@langwatch/design-system/chart-empty-state";
import { ListTable } from "@langwatch/design-system/list-table";
import { MeterBar } from "@langwatch/design-system/meter-bar";
import { Box, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationTopics } from "@langwatch/evaluation-contract";

import { formatCount, formatPercent } from "../../model/online-evaluation-results-words.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";

function OutcomePicker({
  topics,
  onPick,
}: {
  topics: OnlineEvaluationTopics;
  onPick: (monitorId: string) => void;
}) {
  if (!topics.outcome) return null;
  return (
    <NativeSelect.Root size="xs" width="220px">
      <NativeSelect.Field
        aria-label="Resolved from"
        value={topics.outcome.monitorId}
        onChange={(event) => onPick(event.target.value)}
        data-testid="topics-outcome-picker"
      >
        {topics.outcomes.map((outcome) => (
          <option key={outcome.monitorId} value={outcome.monitorId}>
            {outcome.name}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

export function OnlineEvaluationTopicsCard({
  topics,
  hrefOf,
  onPickOutcome,
}: {
  topics: OnlineEvaluationTopics;
  /** Where a topic's row opens: the traces this evaluation labelled with it. */
  hrefOf: (topic: string) => string;
  onPickOutcome: (monitorId: string) => void;
}) {
  const outcome = topics.outcome;
  const description = "Share of conversations in this window. Pick a topic to open its traces.";
  if (topics.topics.length === 0) {
    return (
      <Card title="Topics" description={description} padding="lg" data-testid="results-topics">
        <ChartEmptyState
          title="No topics in this window"
          description="Topics show here once a window has grouped its conversations."
          height="160px"
        />
      </Card>
    );
  }
  return (
    <Card
      title="Topics"
      description={description}
      padding="none"
      actions={<OutcomePicker topics={topics} onPick={onPickOutcome} />}
      data-testid="results-topics"
    >
      <ListTable headerCase="sentence">
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="28%">Topic</ListTable.ColumnHeader>
            <ListTable.ColumnHeader>Share of conversations</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="72px" align="end">
              Share
            </ListTable.ColumnHeader>
            {outcome && (
              <ListTable.ColumnHeader width="160px" align="end" data-testid="topics-resolved">
                <VStack align="end" gap={0}>
                  <Text as="span">Resolved</Text>
                  <Text
                    as="span"
                    textStyle="xs"
                    color="fg.muted"
                    fontWeight="normal"
                    truncate
                    maxWidth="150px"
                    title={outcome.name}
                    data-testid="topics-resolved-from"
                  >
                    from: {outcome.name}
                  </Text>
                </VStack>
              </ListTable.ColumnHeader>
            )}
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {topics.topics.map((topic) => (
            <ListTable.Row key={topic.name} data-testid="results-topic-row">
              <ListTable.Cell>
                <MonitorLink
                  href={hrefOf(topic.name)}
                  title={`Open the traces labelled ${topic.name}`}
                  data-testid="results-topic-link"
                >
                  <Text as="span" textStyle="sm" fontWeight="medium" truncate>
                    {topic.name}
                  </Text>
                </MonitorLink>
              </ListTable.Cell>
              <ListTable.Cell>
                <Box minWidth="80px">
                  <MeterBar
                    width="full"
                    height="8px"
                    fillRatio={topic.share}
                    fillColor="blue.solid"
                  />
                </Box>
              </ListTable.Cell>
              <ListTable.Cell align="end">
                <Text
                  as="span"
                  textStyle="sm"
                  fontVariantNumeric="tabular-nums"
                  title={`${formatCount(topic.items)} of ${formatCount(topics.totalItems)}`}
                >
                  {formatPercent(topic.share)}
                </Text>
              </ListTable.Cell>
              {outcome && (
                <ListTable.Cell align="end" data-testid="results-topic-resolved">
                  {topic.resolved ? (
                    <Text
                      as="span"
                      textStyle="sm"
                      fontVariantNumeric="tabular-nums"
                      title={`${formatCount(topic.resolved.passed)} of ${formatCount(topic.resolved.judged)} passed`}
                    >
                      {formatPercent(topic.resolved.share)}
                    </Text>
                  ) : (
                    <Text as="span" textStyle="sm" color="fg.subtle">
                      No verdict
                    </Text>
                  )}
                </ListTable.Cell>
              )}
            </ListTable.Row>
          ))}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}
