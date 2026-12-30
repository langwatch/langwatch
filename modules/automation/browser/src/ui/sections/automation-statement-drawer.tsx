/**
 * The one-statement automation editor (release_online_evaluations_editor): Simple and Query
 * over one LangWatchQL statement, a When row, the estimate, the destination, Send a test and Save.
 * Spec: modules/automation/specs/automations-page.feature
 */
import {
  useLwqlStatementParse,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
} from "@langwatch/analytics-client";
import type {
  NotificationCadence,
  TriggerMatchPlan,
  TriggerQueryDescription,
  ValueAlertRule,
} from "@langwatch/automation-contract";
import { Drawer } from "@langwatch/design-system/drawer";
import { Code, Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { StatementEditorTabs } from "@langwatch/design-system/statement-editor";
import { useState } from "react";

import { api } from "../../behavior/automation-api.ts";
import {
  useCloseAddressedDrawer,
  useOrganizationTeamProject,
} from "../../behavior/automation-session.ts";
import { useAutomation, useMonitorNames } from "../../behavior/use-automation-reads.ts";
import { useFollowUpDestinations } from "../../behavior/use-follow-up-actions.ts";
import {
  AutomationDrawer,
  type UiAutomationDrawerProps,
} from "../../features/authoring/ui/sections/automation-drawer.tsx";
import { NextFiringSection } from "../../features/authoring/ui/sections/next-firing-section.tsx";
import { ViewAutomationDrawer } from "../../features/authoring/ui/sections/view-automation-drawer.tsx";
import { useAutomationHost } from "../../model/automation-host.ts";
import {
  buildTestFireInput,
  defaultDeliveryFor,
  deriveDeliveryIssue,
  parseDeliveryDraft,
  type DeliveryDraft,
} from "../../model/delivery-draft.ts";
import { DEFAULT_FOLLOW_UP_CADENCE } from "../../model/follow-up-statement.ts";
import {
  aboutWords,
  buildStatementUpsert,
  deriveValueRule,
  effectiveDelivery,
  opensInStatementEditor,
  shouldProposeValueShape,
  VALUE_QUERY_EXAMPLE,
} from "../../model/statement-trigger-draft.ts";
import { describeTriggerCondition } from "../../model/trigger-condition-words.ts";
import { DeliveryFields } from "../blocks/delivery-fields.tsx";
import { InlinePicker } from "../blocks/follow-up-controls.tsx";
import { ValueRuleFields } from "../blocks/value-rule-fields.tsx";
import { StatementMatchPreview } from "./statement-match-preview.tsx";

type Parsed = { plan: TriggerMatchPlan } | undefined;

const TABS = [
  { value: "words", label: "Simple" },
  { value: "query", label: "Query" },
] as const;

const CADENCES = [
  { value: "immediate", label: "one message per match" },
  { value: "5min_digest", label: "grouped every 5 minutes" },
  { value: "15min_digest", label: "grouped every 15 minutes" },
  { value: "hourly_digest", label: "grouped every hour" },
] as const;

type StoredStatementTrigger = NonNullable<ReturnType<typeof useAutomation>["data"]>;

/** The describe answer as the parse hook reads it: the plan a save would store, or the issues. */
function answerOf(
  data: TriggerQueryDescription | undefined,
): LwqlStatementAnswer<Parsed> | undefined {
  if (data === undefined) return undefined;
  return data.valid
    ? { valid: true, parsed: { plan: data.plan } }
    : { valid: false, issues: data.issues };
}

/** Describe for the parse hook: called every render with the debounced statement. */
function useDescribeStatement({
  projectId,
  monitorId,
  query,
}: {
  projectId: string;
  monitorId: string | null | undefined;
  query: string;
}): LwqlDescribeResult<Parsed> {
  const describe = api.automation.describeQuery.useQuery(
    { projectId, query, monitorId: monitorId ?? null },
    { enabled: !!projectId && query !== "" },
  );
  return {
    data: answerOf(describe.data),
    isFetching: describe.isFetching,
    isError: describe.isError,
    refetch: () => void describe.refetch(),
  };
}

/** Matches a day for a rows statement on traces, from the cost estimate's count path. */
function useMatchesPerDay({
  projectId,
  statement,
  plan,
  isConfirmed,
}: {
  projectId: string;
  statement: string;
  plan: TriggerMatchPlan | undefined;
  isConfirmed: boolean;
}): number | undefined {
  const isCounted = isConfirmed && plan?.subject === "traces" && plan.shape === "rows";
  const estimate = api.evaluations.estimateOnlineEvaluationCost.useQuery(
    { projectId, level: "trace", query: statement.trim(), engine: { kind: "query" } },
    { enabled: isCounted && statement.trim() !== "" },
  );
  if (!isCounted || !estimate.data?.valid) return undefined;
  return estimate.data.matched.perDay;
}

function subjectWords({
  plan,
  evaluationName,
}: {
  plan: TriggerMatchPlan;
  evaluationName: string | undefined;
}): string {
  if (evaluationName) return `the results of ${evaluationName}`;
  return plan.subject === "evaluations" ? "online evaluation results" : "traces";
}

function StatementWords({
  plan,
  rule,
  cadence,
  monitorId,
  statement,
  evaluationName,
}: {
  plan: TriggerMatchPlan | undefined;
  rule: ValueAlertRule;
  cadence: NotificationCadence;
  monitorId: string | null | undefined;
  statement: string;
  evaluationName: string | undefined;
}) {
  if (!plan) return null;
  const subject = subjectWords({ plan, evaluationName });
  const condition = describeTriggerCondition({
    query: statement,
    matchPlan: plan,
    monitorId,
    customGraphId: null,
    actionParams: rule,
    notificationCadence: cadence,
  });
  return (
    <Text textStyle="sm" data-testid="statement-words">
      Watches {subject}, and fires on {condition}.
    </Text>
  );
}

/** About how many traces match a day and, of many, a query to alert on a rate with. */
function MatchEstimate({
  plan,
  matchesPerDay,
  isSaved,
}: {
  plan: TriggerMatchPlan | undefined;
  matchesPerDay: number | undefined;
  /** A saved automation keeps its kind, so an alert on a rate is a separate one. */
  isSaved: boolean;
}) {
  if (matchesPerDay === undefined) return null;
  return (
    <VStack align="stretch" gap={1} data-testid="statement-estimate">
      <Text textStyle="sm">Matches about {aboutWords(matchesPerDay)} a day.</Text>
      {shouldProposeValueShape({ plan, matchesPerDay }) && (
        <VStack align="stretch" gap={1} data-testid="statement-value-advice">
          <Text textStyle="xs" color="fg.muted">
            {isSaved
              ? "To alert on a rate, create a separate automation with a query such as:"
              : "To alert on a rate instead, use a query such as:"}
          </Text>
          <Code size="sm" variant="surface" whiteSpace="pre-wrap" wordBreak="break-word">
            {VALUE_QUERY_EXAMPLE}
          </Code>
        </VStack>
      )}
    </VStack>
  );
}

/** Without a query the Simple tab is empty, so a new automation opens where it is written. */
function firstTabOf(trigger: StoredStatementTrigger | undefined): string {
  return trigger?.query ? "words" : "query";
}

function StatementEditorBody({
  projectId,
  trigger,
  onClose,
}: {
  projectId: string;
  trigger: StoredStatementTrigger | undefined;
  onClose: () => void;
}) {
  const host = useAutomationHost();
  const utils = api.useUtils();
  const upsert = api.automation.upsert.useMutation();
  const testFire = api.automation.testFireTemplate.useMutation();
  const { slackConnections, datasets } = useFollowUpDestinations({ projectId });
  const monitorId = trigger?.monitorId;
  const evaluationName = useMonitorNames({ projectId, enabled: !!monitorId }).get(monitorId ?? "");
  const canEmail = host.hasEmailProvider();
  const newDelivery = defaultDeliveryFor({ email: undefined, canEmail });
  const [name, setName] = useState(trigger?.name ?? "");
  const [heldDelivery, setDelivery] = useState<DeliveryDraft>(
    (trigger && parseDeliveryDraft(trigger)) ?? newDelivery,
  );
  const [rule, setRule] = useState(deriveValueRule(trigger?.actionParams));
  const [cadence, setCadence] = useState<NotificationCadence>(
    (trigger?.notificationCadence as NotificationCadence | undefined) ?? DEFAULT_FOLLOW_UP_CADENCE,
  );
  const [tab, setTab] = useState(firstTabOf(trigger));
  const [hasAttempted, setHasAttempted] = useState(false);
  const useDescribe = (query: string) => useDescribeStatement({ projectId, monitorId, query });
  const parse = useLwqlStatementParse<Parsed>({
    initialStatement: trigger?.query ?? undefined,
    initial: { statement: "", parsed: undefined },
    undrawn: undefined,
    useDescribe,
    printsBack: () => true,
  });
  const plan = parse.parsed?.plan;
  const isValue = plan?.shape === "value";
  const delivery = effectiveDelivery({ delivery: heldDelivery, isValue, fallback: newDelivery });
  const matchesPerDay = useMatchesPerDay({
    projectId,
    statement: parse.statement,
    plan,
    isConfirmed: parse.isConfirmed,
  });
  const deliveryIssue = deriveDeliveryIssue({
    draft: delivery,
    slackConnections,
    canEmail,
    allowsInsecureLocalUrls: host.allowsInsecureLocalUrls(),
  });
  const canSave = name.trim() !== "" && parse.isConfirmed && !deliveryIssue;

  const onSave = () => {
    setHasAttempted(true);
    if (!canSave) return;
    upsert.mutate(
      buildStatementUpsert({
        projectId,
        triggerId: trigger?.id,
        name,
        statement: parse.statement,
        monitorId,
        delivery,
        isValue,
        rule,
        cadence,
        templates: trigger?.templates,
        alertType: trigger?.alertType,
      }),
      {
        onSuccess: () => {
          host.succeeded({ title: trigger ? "Automation updated" : "Automation created" });
          void utils.automation.getTriggers.invalidate({ projectId });
          void utils.automation.getTriggerById.invalidate();
          onClose();
        },
        onError: (error) => host.failed({ error, fallbackTitle: "Couldn't save automation" }),
      },
    );
  };
  const onTest = () => {
    const input = buildTestFireInput({
      draft: delivery,
      projectId,
      name,
      automationId: trigger?.id,
      rule: isValue ? rule : undefined,
    });
    if (!input) return;
    testFire.mutate(input, {
      onSuccess: () => host.succeeded({ title: "Test sent" }),
      onError: (error) => host.failed({ error, fallbackTitle: "Couldn't send the test" }),
    });
  };

  return (
    <Drawer
      title={trigger ? "Edit automation" : "New automation"}
      onClose={onClose}
      size="xl"
      busy={upsert.isPending}
      footer={{
        primaryAction: { type: "submit", label: "Save", loading: upsert.isPending },
        secondaryActions:
          delivery.action === "ADD_TO_DATASET"
            ? []
            : [{ label: "Send a test", onClick: onTest, loading: testFire.isPending }],
        cancel: { onClick: onClose },
      }}
      onSubmit={onSave}
    >
      <VStack align="stretch" gap={4}>
        {trigger && !trigger.active && (
          <NextFiringSection automationId={trigger.id} projectId={projectId} />
        )}
        <Field.Root invalid={hasAttempted && name.trim() === ""}>
          <Field.Label>Name</Field.Label>
          <Input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
          <Field.ErrorText>Name this automation.</Field.ErrorText>
        </Field.Root>
        <StatementEditorTabs
          tabs={TABS}
          tab={tab}
          onTabChange={setTab}
          panes={{
            words: (
              <VStack align="stretch" gap={3}>
                <StatementWords
                  plan={plan}
                  rule={rule}
                  cadence={cadence}
                  monitorId={monitorId}
                  statement={parse.statement}
                  evaluationName={evaluationName}
                />
                {isValue && <ValueRuleFields rule={rule} onChange={setRule} />}
              </VStack>
            ),
          }}
          query={{
            statement: parse.statement,
            onChange: parse.writeStatement,
            emptyHint: "For example: SELECT TraceId FROM traces WHERE TotalCost > 1",
          }}
          check={parse.check}
          isEditableInWords={parse.isEditableInWords}
          isBeyondWords={parse.isBeyondWords}
          onRetry={parse.retry}
        />
        {hasAttempted && !parse.isConfirmed && (
          <Text role="alert" textStyle="sm" color="fg.error" data-testid="statement-save-issue">
            Fix the query to save.
          </Text>
        )}
        <MatchEstimate plan={plan} matchesPerDay={matchesPerDay} isSaved={trigger !== undefined} />
        <VStack align="stretch" gap={2}>
          <InlinePicker
            label="Action"
            value={delivery.action === "ADD_TO_DATASET" ? "dataset" : "message"}
            options={[
              { value: "message", label: "Send a message" },
              ...(isValue ? [] : [{ value: "dataset", label: "Add to dataset" }]),
            ]}
            onChange={(next) =>
              setDelivery(
                next === "dataset" ? { action: "ADD_TO_DATASET", datasetId: "" } : newDelivery,
              )
            }
          />
          <HStack gap={3} flexWrap="wrap">
            <DeliveryFields
              draft={delivery}
              onChange={setDelivery}
              slackConnections={slackConnections}
              datasets={datasets}
              canEmail={canEmail}
            />
            {!isValue && delivery.action !== "ADD_TO_DATASET" && (
              <InlinePicker
                label="Messages"
                value={cadence}
                options={CADENCES}
                onChange={(next) => setCadence(next as NotificationCadence)}
              />
            )}
          </HStack>
          {hasAttempted && deliveryIssue && (
            <Text textStyle="xs" color="fg.error" data-testid="statement-delivery-issue">
              {deliveryIssue}
            </Text>
          )}
        </VStack>
        <StatementMatchPreview
          projectId={projectId}
          statement={parse.statement}
          plan={plan}
          isConfirmed={parse.isConfirmed}
          name={name}
          delivery={delivery}
          templates={trigger?.templates}
          message={trigger?.message ?? null}
          cadence={cadence}
          rule={rule}
        />
      </VStack>
    </Drawer>
  );
}

/** What stands in the editor's place while its automation is read, or when it cannot be opened. */
function UnopenedAutomationDrawer({
  stored,
  onClose,
}: {
  stored: ReturnType<typeof useAutomation>;
  onClose: () => void;
}) {
  // A read that answers null is done: the automation was deleted, or never was in this project.
  const isGone = stored.data === null;
  const problem = isGone
    ? {
        title: "This automation no longer exists.",
        description:
          "It may have been deleted. The Automations page lists the ones this project has.",
      }
    : { title: "Couldn't load this automation.", onRetry: () => void stored.refetch() };
  const isSettled = isGone || stored.isError;
  return (
    <Drawer
      title="Edit automation"
      onClose={onClose}
      size="lg"
      loading={!isSettled}
      error={isSettled ? problem : undefined}
    >
      {null}
    </Drawer>
  );
}

export function AutomationStatementDrawer({
  automationId,
  onClose,
}: {
  automationId?: string | undefined;
  onClose: () => void;
}) {
  const host = useAutomationHost();
  const { project } = useOrganizationTeamProject();
  const projectId = project?.id ?? "";
  const stored = useAutomation({ projectId, triggerId: automationId });
  // A trigger whose action the editor has no control for (a label) opens read-only.
  if (automationId && stored.data && !opensInStatementEditor(stored.data)) {
    return (
      <ViewAutomationDrawer
        automationId={automationId}
        onClose={onClose}
        onEdit={(id) => host.openDrawer({ drawer: "automation", params: { automationId: id } })}
      />
    );
  }
  if (automationId && !stored.data) {
    return <UnopenedAutomationDrawer stored={stored} onClose={onClose} />;
  }
  return (
    <StatementEditorBody
      key={stored.data?.id ?? "new"}
      projectId={projectId}
      trigger={stored.data ?? undefined}
      onClose={onClose}
    />
  );
}

export function RegisteredAutomationStatementDrawer({
  automationId,
  onClose,
}: {
  automationId?: string;
  onClose?: () => void;
}) {
  const close = useCloseAddressedDrawer();
  const isEnabled = useAutomationHost().isQueryEditorEnabled();
  // A direct link with the flag off opens the editor every automation had before it.
  if (isEnabled === false) {
    return <AutomationDrawer automationId={automationId} onClose={onClose ?? close} />;
  }
  if (isEnabled === undefined) {
    return (
      <Drawer title="Automation" onClose={onClose ?? close} size="lg" loading>
        {null}
      </Drawer>
    );
  }
  return <AutomationStatementDrawer automationId={automationId} onClose={onClose ?? close} />;
}

/** The editor as the registry opens it by address, such as from an email: a query opens as one. */
export function RegisteredAutomationEditorDrawer({ onClose, ...props }: UiAutomationDrawerProps) {
  const close = useCloseAddressedDrawer();
  const { project } = useOrganizationTeamProject();
  const isEnabled = useAutomationHost().isQueryEditorEnabled();
  const { automationId } = props;
  const stored = useAutomation({ projectId: project?.id ?? "", triggerId: automationId });
  // Which editor it is hangs on both reads: until then nothing to type into, and so to lose.
  const isUndecided =
    isEnabled === undefined ||
    (isEnabled && automationId && stored.data === undefined && !stored.isError);
  if (isUndecided) {
    return (
      <Drawer
        title={automationId ? "Edit automation" : "Automation"}
        onClose={onClose ?? close}
        size="lg"
        loading
      >
        {null}
      </Drawer>
    );
  }
  const isStatement = stored.data === null || (stored.data && opensInStatementEditor(stored.data));
  if (isEnabled && automationId && isStatement) {
    return <AutomationStatementDrawer automationId={automationId} onClose={onClose ?? close} />;
  }
  return <AutomationDrawer {...props} onClose={onClose ?? close} />;
}
