/**
 * The Automations tab with release_online_evaluations_editor on: one list of every trigger,
 * what it is about, when it fires in plain words, what it does, its status and when it last
 * fired, filtered by subject and action. Spec: modules/automation/specs/automations-page.feature
 */
import type { TriggerAction } from "@langwatch/automation-contract";
import { Chip } from "@langwatch/design-system/chip";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Field, HStack, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { useState, type ReactNode } from "react";
import { Zap } from "react-feather";

import type { RouterOutputs } from "../../behavior/automation-api.ts";
import { useMonitorNames } from "../../behavior/use-automation-reads.ts";
import {
  LastFiredCell,
  MetricHeader,
  SectionHeader,
} from "../../features/overview/ui/elements/automation-table-cells.tsx";
import { neverMatchingValuesOf } from "../../model/filter-chips.ts";
import { formatTimeAgo } from "../../model/relative-time.ts";
import {
  classifyTriggerSubject,
  describeTriggerCondition,
  subjectKey,
  subjectLabel,
} from "../../model/trigger-condition-words.ts";

type ListTrigger = RouterOutputs["automation"]["getTriggers"][number];
type TriggerStats = RouterOutputs["automation"]["getTriggerStats"][number];

const ALL = "all";

/** A stored condition no result can satisfy, named so the owner can fix it. */
function NeverMatchesChip({ filters }: { filters: unknown }) {
  const values = neverMatchingValuesOf(filters);
  if (values.length === 0) return null;
  return (
    <Text textStyle="xs" color="orange.fg" overflowWrap="anywhere">
      never matches: {values.join(", ")}
    </Text>
  );
}

/** A row's status: waiting for the owner, then the evaluation's pause, then the trigger's own. */
function triggerStatusOf({
  trigger,
  firing,
}: {
  trigger: Pick<ListTrigger, "active" | "heldForOwner" | "pausedReason" | "pausedWithEvaluation">;
  firing: boolean;
}): { label: string; tone: "neutral" | "red" | "green" | "yellow" } {
  if (trigger.heldForOwner) return { label: "Held", tone: "yellow" };
  if (trigger.pausedWithEvaluation) return { label: "Paused with the evaluation", tone: "yellow" };
  if (!trigger.active || trigger.pausedReason) return { label: "Paused", tone: "neutral" };
  if (firing) return { label: "Firing", tone: "red" };
  return { label: "Active", tone: "green" };
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Field.Root width="220px">
      <Field.Label textStyle="xs" color="fg.muted">
        {label}
      </Field.Label>
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </Field.Root>
  );
}

function TriggerListSection({
  triggers,
  statsByTriggerId,
  monitorNames,
  actionName,
  destinationOf,
  activeCell,
  rowActionsMenu,
  onOpen,
  onCreate,
}: {
  triggers: readonly ListTrigger[];
  statsByTriggerId: ReadonlyMap<string, TriggerStats>;
  monitorNames: ReadonlyMap<string, string>;
  actionName: (action: TriggerAction) => string;
  destinationOf: (trigger: ListTrigger) => ReactNode;
  activeCell: (trigger: ListTrigger) => ReactNode;
  rowActionsMenu: (trigger: ListTrigger) => ReactNode;
  onOpen: (trigger: ListTrigger) => void;
  onCreate: () => void;
}) {
  const [subjectFilter, setSubjectFilter] = useState(ALL);
  const [actionFilter, setActionFilter] = useState(ALL);

  const rows = triggers.map((trigger) => {
    const subject = classifyTriggerSubject(trigger);
    return {
      trigger,
      key: subjectKey(subject),
      subject: subjectLabel({ subject, monitorNames }),
      condition: describeTriggerCondition(trigger),
    };
  });
  const subjectOptions = [
    { value: ALL, label: "Every subject" },
    ...[...new Map(rows.map((row) => [row.key, row.subject])).entries()].map(([value, label]) => ({
      value,
      label,
    })),
  ];
  const actionOptions = [
    { value: ALL, label: "Every action" },
    ...[...new Set(triggers.map((trigger) => trigger.action))].map((action) => ({
      value: action,
      label: actionName(action),
    })),
  ];
  const shown = rows.filter(
    (row) =>
      (subjectFilter === ALL || row.key === subjectFilter) &&
      (actionFilter === ALL || row.trigger.action === actionFilter),
  );

  return (
    <VStack align="stretch" gap={4}>
      <SectionHeader
        icon={<Zap size={18} />}
        accent="blue"
        title="Automations"
        count={triggers.length}
        details="An automation watches traces or online evaluation results with one query. A query that returns rows fires once per row; a query that returns a value fires when the value crosses a line."
        addLabel="New automation"
        onAdd={onCreate}
      />
      {triggers.length === 0 ? (
        <NoDataInfoBlock
          size="inline"
          icon={<Zap size={20} />}
          title="No automations yet"
          description="Create one to act on matching traces or on an online evaluation's results."
        />
      ) : (
        <>
          <HStack gap={3} data-testid="automation-filters">
            <FilterSelect
              label="Subject"
              value={subjectFilter}
              options={subjectOptions}
              onChange={setSubjectFilter}
            />
            <FilterSelect
              label="Action"
              value={actionFilter}
              options={actionOptions}
              onChange={setActionFilter}
            />
          </HStack>
          <ListTable
            scroll="x"
            scrollLabel="Automations"
            tableLayout="fixed"
            minWidth="800px"
            headerLayout="content"
          >
            <ListTable.Header>
              <ListTable.Row>
                <ListTable.ColumnHeader width="14%">Name</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="12%">Subject</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="21%">Condition</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="14%">Action</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="13%">Status</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="12%">
                  <MetricHeader label="Last fired" help="When this automation last fired." />
                </ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="9%">Active</ListTable.ColumnHeader>
                <ListTable.ColumnHeader width="5%" label="Actions" />
              </ListTable.Row>
            </ListTable.Header>
            <ListTable.Body>
              {shown.map(({ trigger, subject, condition }) => {
                const stats = statsByTriggerId.get(trigger.id);
                const status = triggerStatusOf({ trigger, firing: !!stats?.currentlyFiring });
                return (
                  <ListTable.Row
                    key={trigger.id}
                    data-trigger-id={trigger.id}
                    onActivate={() => onOpen(trigger)}
                  >
                    <ListTable.Cell>
                      <Text as="span" fontWeight="medium">
                        {trigger.name}
                      </Text>
                    </ListTable.Cell>
                    <ListTable.Cell>
                      <Chip
                        tone={trigger.monitorId ? "purple" : "neutral"}
                        value={subject}
                        tooltip={subject}
                      />
                    </ListTable.Cell>
                    <ListTable.Cell>
                      <VStack align="start" gap={1} minWidth={0}>
                        <Text
                          textStyle="sm"
                          overflowWrap="anywhere"
                          data-testid="automation-condition"
                        >
                          {condition}
                        </Text>
                        <NeverMatchesChip filters={trigger.filters} />
                      </VStack>
                    </ListTable.Cell>
                    <ListTable.Cell>
                      <VStack align="start" gap={0} minWidth={0} maxWidth="full">
                        <Text textStyle="sm" fontWeight="medium">
                          {actionName(trigger.action)}
                        </Text>
                        <Text textStyle="xs" color="fg.muted" truncate maxWidth="full">
                          {destinationOf(trigger)}
                        </Text>
                      </VStack>
                    </ListTable.Cell>
                    <ListTable.Cell>
                      <Chip tone={status.tone} value={status.label} tooltip={status.label} />
                    </ListTable.Cell>
                    <ListTable.Cell>
                      <LastFiredCell
                        trigger={trigger}
                        stats={stats}
                        formatTimeAgo={formatTimeAgo}
                      />
                    </ListTable.Cell>
                    {activeCell(trigger)}
                    <ListTable.Cell>{rowActionsMenu(trigger)}</ListTable.Cell>
                  </ListTable.Row>
                );
              })}
            </ListTable.Body>
          </ListTable>
        </>
      )}
    </VStack>
  );
}

/** The list with the evaluations' names read for its subject chips, only when a row names one. */
export function TriggerListWithNames({
  projectId,
  ...props
}: Omit<Parameters<typeof TriggerListSection>[0], "monitorNames"> & { projectId: string }) {
  const monitorNames = useMonitorNames({
    projectId,
    enabled: props.triggers.some((trigger) => !!trigger.monitorId),
  });
  return <TriggerListSection {...props} monitorNames={monitorNames} />;
}
