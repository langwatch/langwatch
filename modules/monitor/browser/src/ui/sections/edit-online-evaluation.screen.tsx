/**
 * `/:project/online-evaluations/:monitorId/edit`: the online evaluation editor on a saved
 * evaluation, behind release_online_evaluations_editor. A guardrail has no query, so it is said to
 * be edited on its evaluator.
 * @see modules/monitor/specs/online-evaluation-editor-older-evaluations.feature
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
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { monitorApi } from "../../behavior/monitor-api.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { editReadingOf } from "../../model/online-evaluation-edit.ts";
import { savedEvaluatorHref } from "../../model/online-evaluation-evaluator-picker.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { OnlineEvaluationEditor } from "./online-evaluation-editor.tsx";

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
    const { evaluator } = query.data;
    return (
      <Frame listHref={listHref} title={query.data.name}>
        <Alert.Root status="info" data-testid="edit-not-here">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>This online evaluation cannot be edited here.</Alert.Title>
            <Alert.Description>{reading.reason}</Alert.Description>
          </Alert.Content>
          {evaluator && (
            <Button asChild size="sm" variant="outline">
              <MonitorLink href={savedEvaluatorHref({ projectSlug, saved: evaluator })}>
                {evaluator.type === "workflow" ? "Open workflow" : "Edit evaluator"}
              </MonitorLink>
            </Button>
          )}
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
