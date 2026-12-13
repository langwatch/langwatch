/**
 * `/:project/online-evaluations/:monitorId/edit`: the online evaluation editor on a saved
 * evaluation, behind release_online_evaluations_editor. An evaluation this editor cannot write
 * back whole (no query, thread level, a guardrail) says so and edits nothing.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Alert,
  Box,
  Button,
  HStack,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { structuredMonitorPreconditionsSchema } from "@langwatch/monitor-contract";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import type { EditOrigin, SavedMonitor } from "../../behavior/use-online-evaluation-form.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { DEFAULT_JUDGE, judgeOfEvaluator } from "../../model/online-evaluation-judge.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { OnlineEvaluationEditor, type EditContext } from "./online-evaluation-editor.tsx";

/** What the editor can do with a saved evaluation: edit it, or why it cannot. */
export type EditReading =
  | Readonly<{ kind: "editable"; edit: EditContext }>
  | Readonly<{ kind: "not_here"; reason: string }>;

export function editReadingOf(monitor: SavedMonitor): EditReading {
  if (!monitor.query) {
    return {
      kind: "not_here",
      reason: "It was set up before online evaluations had a query. Edit it in the drawer.",
    };
  }
  if (monitor.level !== "trace") {
    return { kind: "not_here", reason: "It judges threads; the editor writes trace evaluations." };
  }
  if (monitor.executionMode !== "ON_MESSAGE") {
    return { kind: "not_here", reason: "It is a guardrail. Edit it in the drawer." };
  }
  if (!monitor.evaluatorId || !monitor.evaluator) {
    return { kind: "not_here", reason: "It runs no saved evaluator. Edit it in the drawer." };
  }
  const preconditions = structuredMonitorPreconditionsSchema.safeParse(monitor.preconditions);
  if (!preconditions.success) {
    return {
      kind: "not_here",
      reason: "Its saved conditions could not be read, so saving here could change them.",
    };
  }
  const reading = judgeOfEvaluator(monitor.evaluator);
  const base =
    reading.kind === "editable"
      ? reading.base
      : { type: monitor.evaluator.type, config: recordOf(monitor.evaluator.config) };
  const origin: EditOrigin = {
    monitor,
    evaluatorId: monitor.evaluatorId,
    judge: reading.kind === "editable" ? reading.judge : DEFAULT_JUDGE,
    base,
    preconditions: preconditions.data,
    isJudgeReadOnly: reading.kind === "read_only",
  };
  return {
    kind: "editable",
    edit: {
      origin,
      judgeReadOnlyReason: reading.kind === "read_only" ? reading.reason : undefined,
    },
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function Frame({
  listHref,
  title,
  children,
}: {
  listHref: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <>
      <PageLayout.Header>
        <HStack gap={2} minWidth={0}>
          <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
            <MonitorLink href={listHref}>Online evaluations</MonitorLink>
          </Text>
          <ChevronRight size={14} />
          <PageLayout.Heading>{title}</PageLayout.Heading>
        </HStack>
      </PageLayout.Header>
      <Box paddingX={6} paddingY={6} maxWidth="760px">
        {children}
      </Box>
    </>
  );
}

export default function EditOnlineEvaluationScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const monitorId = host.route().params.monitorId;
  const query = monitorApi.monitors.getById.useQuery(
    { projectId: projectId ?? "", id: monitorId ?? "" },
    { enabled: !!projectId && !!monitorId },
  );

  if (!projectId || !projectSlug || !monitorId) return null;
  const listHref = `/${projectSlug}/online-evaluations`;

  if (query.isLoading) {
    return (
      <Frame listHref={listHref} title="Edit online evaluation">
        <VStack align="stretch" gap={3} data-testid="edit-loading">
          <Skeleton height="32px" />
          <Skeleton height="160px" />
          <Skeleton height="160px" />
        </VStack>
      </Frame>
    );
  }
  if (query.isError || !query.data) {
    const isMissing =
      (query.error as { data?: { code?: string } } | null)?.data?.code === "NOT_FOUND";
    return (
      <Frame listHref={listHref} title="Edit online evaluation">
        <Alert.Root status={isMissing ? "info" : "error"} data-testid="edit-failed">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>
              {isMissing
                ? "This online evaluation does not exist anymore."
                : "Couldn't load the online evaluation."}
            </Alert.Title>
          </Alert.Content>
          {!isMissing && (
            <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
              Retry
            </Button>
          )}
        </Alert.Root>
      </Frame>
    );
  }

  const reading = editReadingOf(query.data);
  if (reading.kind === "not_here") {
    return (
      <Frame listHref={listHref} title={query.data.name}>
        <Alert.Root status="info" data-testid="edit-not-here">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>This online evaluation cannot be edited here.</Alert.Title>
            <Alert.Description>{reading.reason}</Alert.Description>
          </Alert.Content>
          <Button
            size="sm"
            variant="outline"
            onClick={() => host.openOverlay({ drawer: "onlineEvaluation", params: { monitorId } })}
          >
            Open the drawer
          </Button>
        </Alert.Root>
      </Frame>
    );
  }

  return (
    <OnlineEvaluationEditor
      key={query.data.id}
      projectId={projectId}
      projectSlug={projectSlug}
      edit={reading.edit}
    />
  );
}
