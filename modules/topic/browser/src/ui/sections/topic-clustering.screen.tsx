/**
 * The topic-clustering schedule, at `/settings/topic-clustering`. THREE PARTS OVER TWO READS:
 * stat tiles for the last and next run, a card that asks for a run now, and the log of runs.
 */

import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Card } from "@langwatch/design-system/card";
import { ListTable } from "@langwatch/design-system/list-table";
import { LoadMore } from "@langwatch/design-system/load-more";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Alert,
  Badge,
  Button,
  Heading,
  HStack,
  Link,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  StatTile,
  StatTileFigure,
  StatTileGrid,
  StatTileSkeleton,
} from "@langwatch/design-system/stat-tile";
import { useProductAccent } from "@langwatch/design-system/use-product-accent";
import type {
  ClusteringErrorCode,
  TopicClusteringRunHistoryEntry,
  TopicClusteringStatus,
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

// Deliberately Partial: a code with no entry is treated as ours to fix (see
// the doc above), so exhaustiveness would defeat the fallback.
const CLUSTERING_FAILURE_GUIDANCE: Partial<
  Record<ClusteringErrorCode, { title: string; description: string }>
> = {
  model_not_configured: {
    title: "No model is set up for topic clustering",
    description:
      "Choose a default model and embeddings for topic clustering in Settings → Model Providers → Default Models, then run it again.",
  },
  model_provider_auth: {
    title: "Your model provider rejected the credentials",
    description:
      "Check the API key for your topic clustering model in Settings → Model Providers, then run topic clustering again.",
  },
  model_provider_key_missing: {
    title: "Your model provider has no API key",
    description:
      "Add the API key for your topic clustering or embeddings model in Settings → Model Providers, then run topic clustering again.",
  },
  model_provider_endpoint_refused: {
    title: "Your model provider's endpoint isn't allowed",
    description:
      "This instance blocks calls to the endpoint set for your topic clustering or embeddings model. Choose an endpoint it allows in Settings → Model Providers, then run topic clustering again.",
  },
  model_unavailable: {
    title: "Your model provider doesn't offer the model",
    description:
      "The model may be retired, or your key or region may have no access to it. Choose another Fast or Embeddings model in Settings → Model Providers → Default Models. If you set your own address for the provider, check that too. Then run topic clustering again.",
  },
  model_provider_quota: {
    title: "Your model provider refused the request",
    description:
      "This usually means the account is out of quota or credit. Check your limits and billing with the provider, then run topic clustering again.",
  },
  model_restricted: {
    title: "This model can't run topic clustering",
    description:
      "It's licensed for coding-assistant features only. Choose a different model for topic clustering in Settings → Model Providers → Default Models, then run it again.",
  },
};

const HISTORY_PAGE_SIZE = 20;
const DOCS_URL = "https://langwatch.ai/docs/features/topic-clustering";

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
          Groups your traces into topics and subtopics on a schedule, so you can see what your users
          talk about.
        </Text>

        <TopicClusteringCard project={project} />
      </VStack>
    </>
  );
}

function TopicClusteringCard({ project }: { project: TopicHostProject }) {
  const status = useClusteringStatus({ projectId: project.id });
  const monitorId = status.data?.topicsEvaluationId;

  return (
    <VStack gap={6} width="full" align="stretch" paddingBottom={12}>
      {monitorId ? (
        <TopicsFromEvaluationCard project={project} monitorId={monitorId} />
      ) : (
        <>
          <ClusteringStatusBody isLoading={status.isLoading} data={status.data} />
          <ManualClusteringCard project={project} />
        </>
      )}
      <RunHistoryCard projectId={project.id} fromEvaluation={Boolean(monitorId)} />
    </VStack>
  );
}

/** Where a moved project's topics come from (ADR-266): its topic clustering evaluation. */
function TopicsFromEvaluationCard({
  project,
  monitorId,
}: {
  project: TopicHostProject;
  monitorId: string;
}) {
  const href = project.slug ? `/${project.slug}/online-evaluations/${monitorId}` : void 0;
  return (
    <Card title="Topics now come from an online evaluation" padding="lg">
      <VStack align="start" gap={3}>
        <Text>
          This project's topics are found by its <strong>Topics</strong> online evaluation, which
          groups your new traces on the same daily schedule. The runs below are from before the
          switch.
        </Text>
        {href && (
          <Link href={href} color="blue.fg" data-testid="topics-evaluation-link">
            Open the Topics evaluation
          </Link>
        )}
      </VStack>
    </Card>
  );
}

function ManualClusteringCard({ project }: { project: TopicHostProject }) {
  const host = useTopicHost();
  const utils = topicApi.useUtils();
  const accent = useProductAccent();

  const triggerClustering = topicApi.topics.triggerTopicClustering.useMutation({
    onSuccess: (result) => {
      if (result.started) {
        host.succeeded({
          title: "Topic clustering started",
          description: "This can take several minutes.",
        });
      } else if (result.reason === "topics_from_evaluation") {
        host.informed({
          title: "Topics now come from an online evaluation",
          description: "No run was started. Open the Topics online evaluation to see its runs.",
        });
      } else {
        // Not a failure: a run was already underway, and its results land here.
        host.informed({
          title: "A run is already in progress",
          description: "Its results will appear here when it finishes.",
        });
      }
      void utils.topics.getClusteringStatus.invalidate({
        projectId: project.id,
      });
      void utils.topics.getClusteringRunHistoryPage.invalidate({
        projectId: project.id,
      });
    },
    onError: (error) => {
      // The server's message is a fixed sentence (the failure detail is
      // internal and logged server-side), so don't echo it as the description.
      host.failed({
        error,
        fallbackTitle: "Failed to trigger topic clustering",
        description: "Please try again in a moment.",
      });
    },
  });

  return (
    <Card title="Manual topic clustering" padding="lg">
      <VStack align="start" gap={4}>
        <Text>
          Group your recent traces into topics and subtopics without waiting for the next scheduled
          run. Choose the model and embeddings it uses in{" "}
          <strong>Settings → Model Providers → Default Models</strong>.
        </Text>

        <Alert.Root>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>
              Topic clustering needs at least 10 traces to group anything, and can take several
              minutes.
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>

        <Button
          colorPalette={accent.colorPalette}
          onClick={() => triggerClustering.mutate({ projectId: project.id })}
          loading={triggerClustering.isPending}
        >
          Run topic clustering
        </Button>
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

function outcomeBadge(outcome: string | null, isRunInFlight: boolean) {
  if (isRunInFlight) return <Badge colorPalette="blue">Running</Badge>;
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
      return <Badge colorPalette="gray">Never run</Badge>;
  }
}

function ClusteringStatusBody({
  isLoading,
  data,
}: {
  isLoading: boolean;
  data: TopicClusteringStatus | undefined;
}) {
  if (isLoading) return <StatTileSkeleton columns={3} />;
  if (!data) return <Text color="fg.muted">Clustering status is unavailable.</Text>;
  const completed = data.lastRunOutcome === "completed";
  return (
    <VStack align="stretch" gap={3} width="full">
      <StatTileGrid columns={3}>
        <StatTile
          label="Last run"
          hint={data.lastRunAt ? (formatTimeAgo(data.lastRunAt) ?? void 0) : void 0}
        >
          <HStack>{outcomeBadge(data.lastRunOutcome, data.isRunInFlight)}</HStack>
        </StatTile>
        <StatTile label="Next scheduled run">
          <StatTileFigure muted={!data.nextRunAt}>
            {data.nextRunAt ? (formatTimeAgo(data.nextRunAt) ?? "") : "Not scheduled yet"}
          </StatTileFigure>
        </StatTile>
        <StatTile
          label="Topics"
          hint={
            completed
              ? `${data.lastRunSubtopicsCount} subtopics from ${data.lastRunTracesProcessed} traces`
              : void 0
          }
        >
          <StatTileFigure muted={!completed}>
            {completed ? data.lastRunTopicsCount : "None yet"}
          </StatTileFigure>
        </StatTile>
      </StatTileGrid>
      {data.lastRunOutcome === "completed" && (
        <Text fontSize="sm" color="fg.muted">
          {/* The mode is only trustworthy on a completed run: a failure
              leaves the previous run's mode in place. */}
          {(() => {
            const modeCopy = copyFor(RUN_MODE_COPY, data.lastRunMode);
            return modeCopy ? `${modeCopy}. ` : null;
          })()}
          {organizedSummary({
            tracesProcessed: data.lastRunTracesProcessed,
            topicsCount: data.lastRunTopicsCount,
            subtopicsCount: data.lastRunSubtopicsCount,
          })}
        </Text>
      )}
      {data.lastRunOutcome === "skipped" && data.lastRunSkippedReason && (
        <Text fontSize="sm" color="fg.muted">
          {copyFor(SKIP_REASON_COPY, data.lastRunSkippedReason) ?? "Skipped"}.
        </Text>
      )}
      {data.lastRunOutcome === "failed" &&
        (() => {
          const guidance = data.isLastRunErrorUserActionable
            ? copyFor(CLUSTERING_FAILURE_GUIDANCE, data.lastRunErrorCode)
            : undefined;
          return guidance ? (
            <Alert.Root status="warning">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{guidance.title}</Alert.Title>
                <Alert.Description>{guidance.description}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
          ) : (
            <Text fontSize="sm" color="red.fg">
              The last run failed on our side. It will retry automatically at the next scheduled
              run.
            </Text>
          );
        })()}
    </VStack>
  );
}

/**
 * What one history row says about its run, in the customer's terms. The
 * server never sends raw error text (ADR-051 §8) — a failed run's detail is
 * the same fixed guidance the status card uses.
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

/** A moved project's daily clustering never runs again, so no row promises a next run. */
function runDetail(
  run: {
    outcome: string;
    mode: string | null;
    skippedReason: string | null;
    errorCode: string | null;
    isErrorUserActionable: boolean;
    tracesProcessed: number;
    topicsCount: number;
    subtopicsCount: number;
  },
  fromEvaluation: boolean,
): string {
  switch (run.outcome) {
    case "completed": {
      const modeCopy = copyFor(RUN_MODE_COPY, run.mode);
      const summary = organizedSummary(run);
      return modeCopy ? `${modeCopy}. ${summary}` : summary;
    }
    case "skipped":
      return `${copyFor(SKIP_REASON_COPY, run.skippedReason) ?? "Skipped"}.`;
    case "failed": {
      const guidance = run.isErrorUserActionable
        ? copyFor(CLUSTERING_FAILURE_GUIDANCE, run.errorCode)
        : undefined;
      if (guidance) return guidance.title;
      return fromEvaluation
        ? "Failed on our side. The Topics evaluation has replaced the daily clustering."
        : "Failed on our side. It retries automatically at the next scheduled run.";
    }
    case "running":
      return "Working through your recent traces…";
    case "abandoned":
      return fromEvaluation
        ? "The run was interrupted."
        : "The run was interrupted; the next scheduled run starts fresh.";
    default:
      return "";
  }
}

function RunHistoryCard({
  projectId,
  fromEvaluation,
}: {
  projectId: string;
  fromEvaluation: boolean;
}) {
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
    if (runs.length === 0 && !history.isLoading) {
      return (
        <NoDataInfoBlock
          size="line"
          title="No runs yet. History appears here after the first scheduled or manual run."
          next={[{ kind: "docs", label: "About topic clustering", href: DOCS_URL }]}
        />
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
            {history.isLoading && <ListTable.LoadingRows rows={2} columns={4} />}
            {runs.map((run) => (
              <ListTable.Row key={run.runId}>
                <ListTable.Cell nowrap>{formatTimeAgo(run.startedAt) ?? ""}</ListTable.Cell>
                <ListTable.Cell nowrap>
                  {run.trigger === "manual" ? "You" : "Schedule"}
                </ListTable.Cell>
                <ListTable.Cell>{outcomeBadge(run.outcome, false)}</ListTable.Cell>
                <ListTable.Cell>
                  <Text fontSize="sm" color="fg.muted">
                    {runDetail(run, fromEvaluation)}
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

  return (
    <VStack align="stretch" gap={3} width="full">
      <Heading size="sm">Run history</Heading>
      {showBody()}
    </VStack>
  );
}
