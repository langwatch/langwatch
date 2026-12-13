/**
 * `/:project/online-evaluations/new`: the online evaluation editor. The screen declares
 * release_online_evaluations_editor, so off it is not found. It holds What to evaluate and the
 * cost strip under it.
 * @see modules/monitor/specs/online-evaluation-editor-what-to-evaluate.feature
 */
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Box, Flex, HStack, Text } from "@langwatch/design-system/primitives";
import { ChevronRight } from "lucide-react";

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
    parses: what.isConfirmed,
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

      <Editor projectId={projectId} />
    </>
  );
}
