/**
 * `/:project/online-evaluations/new`: the online evaluation editor, behind
 * release_online_evaluations_editor. It holds What to evaluate and the cost strip under it.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Flex, HStack, Skeleton, Text } from "@langwatch/design-system/primitives";
import { Activity, ChevronRight } from "lucide-react";

import { useOnlineEvaluationEstimate } from "../../behavior/use-online-evaluation-estimate.ts";
import { useWhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { CostStrip } from "../blocks/cost-strip.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { WhatToEvaluateSection } from "./what-to-evaluate.tsx";

function Editor({ projectId }: { projectId: string }) {
  const what = useWhatToEvaluate({ projectId });
  const estimate = useOnlineEvaluationEstimate({
    projectId,
    statement: what.statement,
    parses: what.check.status === "valid",
  });

  return (
    <Flex direction="column" flex={1} minHeight={0} width="full">
      <Box flex={1} overflowY="auto" paddingX={6} paddingY={6}>
        <Box
          maxWidth="760px"
          borderWidth="1px"
          borderColor="border"
          borderRadius="lg"
          bg="bg.panel"
          padding={5}
        >
          <WhatToEvaluateSection what={what} />
        </Box>
      </Box>
      <CostStrip estimate={estimate} />
    </Flex>
  );
}

export default function NewOnlineEvaluationScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const isEnabled = host.isEditorEnabled();

  if (!projectId || !projectSlug) return null;
  const listHref = `/${projectSlug}/online-evaluations`;

  return (
    <>
      <PageLayout.Header>
        <HStack gap={2} minWidth={0}>
          <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
            <MonitorLink href={listHref}>Online evaluations</MonitorLink>
          </Text>
          <ChevronRight size={14} />
          <PageLayout.Heading>New online evaluation</PageLayout.Heading>
        </HStack>
      </PageLayout.Header>

      {isEnabled === undefined && (
        <PageLayout.Container>
          <Skeleton height="200px" />
        </PageLayout.Container>
      )}
      {isEnabled === false && (
        <NoDataInfoBlock
          title="The online evaluation editor is not on for this project"
          description="Create online evaluations from the online evaluations page."
          icon={<Activity size={24} />}
          testId="editor-unavailable"
          primaryAction={
            <Text as="span" textStyle="sm" color="blue.fg">
              <MonitorLink href={listHref}>Go to online evaluations</MonitorLink>
            </Text>
          }
        />
      )}
      {isEnabled === true && <Editor projectId={projectId} />}
    </>
  );
}
