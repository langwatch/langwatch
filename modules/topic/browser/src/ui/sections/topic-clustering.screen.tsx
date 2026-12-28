/**
 * Where a project's topics come from, at `/settings/topic-clustering`: its topic clustering
 * online evaluation, or the way to add one, and the runs the daily clustering left behind.
 */

import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { LoadMore } from "@langwatch/design-system/load-more";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Badge,
  Button,
  Heading,
  HStack,
  Link,
  Skeleton,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { useProductAccent } from "@langwatch/design-system/use-product-accent";
import type {
  ClusteringErrorCode,
  TopicClusteringRunHistoryEntry,
  TopicClusteringRunMode,
  TopicClusteringSkipReason,
} from "@langwatch/topic-contract";

import { topicApi } from "../../behavior/topic-api.ts";
import { useClusteringStatus } from "../../behavior/use-topic-clustering.ts";
import { type TopicHostProject, useTopicHost } from "../../model/topic-host.ts";

/**
 * The server sends bare strings for codes/reasons/modes; these lookups narrow them back onto
 * the canonical unions so an unknown value falls through to each call site's fallback instead
 * of silently rendering nothing new.
 */
function copyFor<K extends string, V>(
  map: Partial<Record<K, V>>,
  key: string | null,
): V | undefined {
  return key ? map[key as K] : undefined;
}

// Deliberately Partial: a code with no entry is a failure on our side.
const CLUSTERING_FAILURE_COPY: Partial<Record<ClusteringErrorCode, string>> = {
  model_not_configured: "No model was set up for topic clustering",
  model_provider_auth: "Your model provider rejected the credentials",
  model_provider_key_missing: "Your model provider had no API key",
  model_provider_endpoint_refused: "Your model provider's endpoint wasn't allowed",
  model_provider_quota: "Your model provider refused the request",
  model_restricted: "This model can't run topic clustering",
};

const HISTORY_PAGE_SIZE = 20;
const DOCS_URL = "https://docs.langwatch.ai/features/topic-clustering";

export default function TopicClusteringScreen() {
  const project = useTopicHost().project();

  if (!project) return null;

  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Topic Clustering</PageLayout.Heading>
      </PageLayout.Header>
      <VStack gap={6} width="full" align="start">
        <Text color="fg.muted">
          Groups your traces into topics, so you can see what your users talk about.
        </Text>

        <TopicClusteringCard project={project} />
      </VStack>
    </>
  );
}

function TopicClusteringCard({ project }: { project: TopicHostProject }) {
  const status = useClusteringStatus({ projectId: project.id });

  return (
    <VStack gap={6} width="full" align="stretch" paddingBottom={12}>
      <TopicSource project={project} status={status} />
      <RunHistoryCard projectId={project.id} />
    </VStack>
  );
}

function TopicSource({
  project,
  status,
}: {
  project: TopicHostProject;
  status: ReturnType<typeof useClusteringStatus>;
}) {
  if (status.isLoading) return <Skeleton height="160px" data-testid="topic-source-loading" />;
  if (!status.data) {
    return (
      <HStack gap={2}>
        <Text color="fg.error">Could not load where your topics come from.</Text>
        <Button size="xs" variant="outline" onClick={() => void status.refetch()}>
          Retry
        </Button>
      </HStack>
    );
  }
  const monitorId = status.data.topicsEvaluationId;
  if (monitorId) return <TopicsFromEvaluationCard project={project} monitorId={monitorId} />;
  return <NoTopicsEvaluation project={project} />;
}

/** No evaluation finds topics: none was added, or it was paused or deleted. */
function NoTopicsEvaluation({ project }: { project: TopicHostProject }) {
  const accent = useProductAccent();
  const href = project.slug
    ? `/${project.slug}/online-evaluations/new?template=topic-clustering`
    : void 0;
  return (
    <Card title="New traces get no topics" padding="lg">
      <VStack align="start" gap={4} data-testid="no-topics-evaluation">
        <Text>
          Add a topic clustering online evaluation and your traces are grouped every day. Topics
          this project already has stay.
        </Text>
        <HStack gap={4}>
          {href && (
            <Button asChild size="sm" colorPalette={accent.colorPalette}>
              <Link href={href}>Add topic clustering</Link>
            </Button>
          )}
          <Link href={DOCS_URL} target="_blank" rel="noopener noreferrer" color="blue.fg">
            About topic clustering
          </Link>
        </HStack>
      </VStack>
    </Card>
  );
}

/** Where the project's topics come from (ADR-266): its topic clustering evaluation. */
function TopicsFromEvaluationCard({
  project,
  monitorId,
}: {
  project: TopicHostProject;
  monitorId: string;
}) {
  const href = project.slug ? `/${project.slug}/online-evaluations/${monitorId}` : void 0;
  return (
    <Card title="Topics come from an online evaluation" padding="lg">
      <VStack align="start" gap={3}>
        <Text>
          An online evaluation groups this project's new traces into topics, on the schedule you set
          there.
        </Text>
        {href && (
          <Link href={href} color="blue.fg" data-testid="topics-evaluation-link">
            Open the online evaluation
          </Link>
        )}
      </VStack>
    </Card>
  );
}

// Exhaustive over the union on purpose: adding a skip reason without copy for
// it is a compile error here, not a blank line in the UI.
const SKIP_REASON_COPY: Record<TopicClusteringSkipReason, string> = {
  recently_clustered: "Skipped, your topics were rebuilt recently so this run was not needed yet",
  not_enough_traces: "Skipped, not enough new traces to group yet",
  not_configured: "Skipped, no topic clustering model is set up",
  organization_suspended: "Skipped, the organization was suspended at the time",
};

/** What each run mode did, in the customer's terms rather than the enum's. */
const RUN_MODE_COPY: Record<TopicClusteringRunMode, string> = {
  batch: "Rebuilt all topics",
  incremental: "Sorted new traces into your existing topics",
};

function outcomeBadge(outcome: string) {
  switch (outcome) {
    case "completed":
      return <Badge colorPalette="green">Completed</Badge>;
    case "skipped":
      return <Badge colorPalette="gray">Skipped</Badge>;
    case "failed":
      return <Badge colorPalette="red">Failed</Badge>;
    case "running":
      return <Badge colorPalette="blue">Running</Badge>;
    case "abandoned":
      return <Badge colorPalette="orange">Interrupted</Badge>;
    default:
      return <Badge colorPalette="gray">Unknown</Badge>;
  }
}

/**
 * What one history row says about its run, in the customer's terms. The
 * server never sends raw error text (ADR-051 §8): a failed run's detail is fixed copy.
 */
function organizedSummary(run: {
  tracesProcessed: number;
  topicsCount: number;
  subtopicsCount: number;
}): string {
  if (run.topicsCount === 0 && run.subtopicsCount === 0) {
    return `Found no new topics in ${run.tracesProcessed} traces. Existing topics were kept.`;
  }
  return `Organized ${run.tracesProcessed} traces into ${run.topicsCount} topics and ${run.subtopicsCount} subtopics.`;
}

/** The daily clustering never runs again, so no row promises a next run. */
function runDetail(run: {
  outcome: string;
  mode: string | null;
  skippedReason: string | null;
  errorCode: string | null;
  isErrorUserActionable: boolean;
  tracesProcessed: number;
  topicsCount: number;
  subtopicsCount: number;
}): string {
  switch (run.outcome) {
    case "completed": {
      const modeCopy = copyFor(RUN_MODE_COPY, run.mode);
      const summary = organizedSummary(run);
      return modeCopy ? `${modeCopy}. ${summary}` : summary;
    }
    case "skipped":
      return `${copyFor(SKIP_REASON_COPY, run.skippedReason) ?? "Skipped"}.`;
    case "failed":
      return run.isErrorUserActionable
        ? `${copyFor(CLUSTERING_FAILURE_COPY, run.errorCode) ?? "Failed"}.`
        : "Failed on our side.";
    case "running":
      return "Working through your recent traces…";
    case "abandoned":
      return "The run was interrupted.";
    default:
      return "";
  }
}

/** The runs the daily clustering left behind; a project it never ran for shows none of this. */
function RunHistoryCard({ projectId }: { projectId: string }) {
  const history = topicApi.topics.getClusteringRunHistoryPage.useInfiniteQuery(
    { projectId, limit: HISTORY_PAGE_SIZE },
    {
      getNextPageParam: (lastPage) =>
        lastPage.outcome === "page" && lastPage.hasMore ? (lastPage.nextCursor ?? void 0) : void 0,
    },
  );
  const pages = history.data?.pages ?? [];
  const runs: TopicClusteringRunHistoryEntry[] = pages.flatMap((page) =>
    page.outcome === "page" ? page.entries : [],
  );
  const expired = pages.some((page) => page.outcome === "cursor_expired");

  const showBody = () => {
    if (history.isError && runs.length === 0) {
      return (
        <HStack gap={2}>
          <Text color="fg.error">Could not load the run history.</Text>
          <Button size="xs" variant="outline" onClick={() => void history.refetch()}>
            Retry
          </Button>
        </HStack>
      );
    }
    return (
      <>
        <ListTable
          density="compact"
          scroll="x"
          scrollLabel="Run history table"
          loading={history.isFetchingNextPage}
        >
          <ListTable.Header>
            <ListTable.Row>
              <ListTable.ColumnHeader>When</ListTable.ColumnHeader>
              <ListTable.ColumnHeader>Started by</ListTable.ColumnHeader>
              <ListTable.ColumnHeader>Outcome</ListTable.ColumnHeader>
              <ListTable.ColumnHeader>Details</ListTable.ColumnHeader>
            </ListTable.Row>
          </ListTable.Header>
          <ListTable.Body>
            {runs.map((run) => (
              <ListTable.Row key={run.runId}>
                <ListTable.Cell nowrap>{formatTimeAgo(run.startedAt) ?? ""}</ListTable.Cell>
                <ListTable.Cell nowrap>
                  {run.trigger === "manual" ? "You" : "Schedule"}
                </ListTable.Cell>
                <ListTable.Cell>{outcomeBadge(run.outcome)}</ListTable.Cell>
                <ListTable.Cell>
                  <Text fontSize="sm" color="fg.muted">
                    {runDetail(run)}
                  </Text>
                </ListTable.Cell>
              </ListTable.Row>
            ))}
          </ListTable.Body>
        </ListTable>
        {expired && (
          <HStack justify="center" gap={2}>
            <Text as="output" textStyle="xs" color="fg.muted">
              The history moved on while you were reading.
            </Text>
            <Button size="xs" variant="outline" onClick={() => void history.refetch()}>
              Show newest runs
            </Button>
          </HStack>
        )}
        <LoadMore
          hasMore={!expired && (history.hasNextPage ?? false)}
          loading={history.isFetchingNextPage}
          onLoadMore={() => void history.fetchNextPage()}
        />
      </>
    );
  };

  if (!history.isError && runs.length === 0) return null;
  return (
    <VStack align="stretch" gap={3} width="full">
      <Heading size="sm">Earlier daily runs</Heading>
      {showBody()}
    </VStack>
  );
}
