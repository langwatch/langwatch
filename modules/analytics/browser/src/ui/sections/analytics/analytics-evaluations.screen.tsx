import { Link } from "@langwatch/browser-host/link";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { Box, GridItem, HStack, SimpleGrid, Text } from "@langwatch/design-system/primitives";
import { findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { BarChart2 } from "lucide-react";
import { Fragment } from "react";

import { useProjectMonitors } from "../../../behavior/use-dashboards.ts";
import { useFilterOptions } from "../../../behavior/use-filter-options.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  traceExplorerQuery,
  type EvaluationDrilldown,
} from "../../../model/evaluation-drilldown.ts";
import { evaluatorCardsOf, type EvaluatorCard } from "../../../model/evaluator-cards.ts";
import AnalyticsLayout from "../../../ui/sections/analytics-layout.tsx";
import { CustomGraph, type CustomGraphInput } from "../../../ui/sections/custom-graph.tsx";
import { FilterSidebar } from "../../../ui/sections/filter-sidebar.tsx";

// Time unit conversion constants
const MINUTES_IN_DAY = 24 * 60; // 1440 minutes in a day
const ONE_DAY = MINUTES_IN_DAY;

const aggregateHealthSummary: CustomGraphInput = {
  graphId: "evaluationsHealthSummary",
  graphType: "summary",
  series: [
    {
      name: "Total evaluations",
      metric: "evaluations.evaluation_runs",
      aggregation: "cardinality",
      key: "",
      colorSet: "tealTones",
    },
  ],
  includePrevious: true,
  timeScale: ONE_DAY,
  height: 200,
};

const aggregatePassFailTrend: CustomGraphInput = {
  graphId: "evaluationsPassFailTrend",
  graphType: "stacked_bar",
  series: [
    {
      name: "Online evaluations",
      metric: "evaluations.evaluation_runs",
      aggregation: "cardinality",
      key: "",
      colorSet: "positiveNegativeNeutral",
    },
  ],
  groupBy: "evaluations.evaluation_passed",
  includePrevious: false,
  timeScale: ONE_DAY,
  height: 200,
};

const DisabledNote = () => (
  <Text color="fg.muted" fontSize="sm">
    (disabled)
  </Text>
);

const renderGridItems = (
  checks: readonly EvaluatorCard[],
  onGraphClick: (params: EvaluationDrilldown) => void,
) => {
  return checks.map((check) => {
    // Both are assigned in every branch below; declared without an initialiser
    // so a branch that forgot one is a compile error rather than an empty card.
    let checksAverage: CustomGraphInput | Record<string, never>;
    let checksSummary: CustomGraphInput | Record<string, never>;
    let passRateTrend: CustomGraphInput | null = null;
    const [traceCheck] = findEvaluatorDefinitions(check.checkType);
    const isVerdictCard = check.chart === "verdict";

    if (isVerdictCard) {
      // Boolean/guardrail evaluators: show pass/fail distribution
      // Filter to only show processed evaluations (exclude error, scheduled, etc.)
      checksSummary = {
        graphId: `evalSummary_${check.id}`,
        graphType: "donnut",
        series: [
          {
            name: "Checks count",
            colorSet: "positiveNegativeNeutral",
            metric: "evaluations.evaluation_runs",
            aggregation: "cardinality",
            key: check.id,
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: check.id,
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 300,
      };

      checksAverage = {
        graphId: `evalTimeline_${check.id}`,
        graphType: "stacked_bar",
        series: [
          {
            name: "",
            colorSet: "positiveNegativeNeutral",
            metric: "evaluations.evaluation_runs",
            aggregation: "cardinality",
            pipeline: {
              field: "trace_id",
              aggregation: "sum",
            },
            key: check.id,
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        groupBy: "evaluations.evaluation_passed",
        groupByKey: check.id,
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 300,
      };

      passRateTrend = {
        graphId: `evalPassRate_${check.id}`,
        graphType: "line",
        series: [
          {
            name: "Pass rate",
            colorSet: "tealTones",
            metric: "evaluations.evaluation_pass_rate",
            aggregation: "avg",
            key: check.id,
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 200,
      };
    } else if (check.chart === "label") {
      // Category evaluators: show category distribution
      // Filter to only show processed evaluations (exclude error, scheduled, etc.)
      checksSummary = {
        graphId: `evalSummary_${check.id}`,
        graphType: "donnut",
        series: [
          {
            name: "Traces count",
            colorSet: "colors",
            metric: "metadata.trace_id",
            aggregation: "cardinality",
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        groupBy: "evaluations.evaluation_label",
        groupByKey: check.id,
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 400,
      };

      checksAverage = {
        graphId: `evalTimeline_${check.id}`,
        graphType: "horizontal_bar",
        series: [
          {
            name: "",
            colorSet: "colors",
            metric: "metadata.trace_id",
            aggregation: "cardinality",
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        groupBy: "evaluations.evaluation_label",
        groupByKey: check.id,
        includePrevious: false,
        timeScale: "full",
        height: 400,
      };
    } else {
      // Score-based evaluators: show average score
      // Filter to only show processed evaluations (exclude error, scheduled, etc.)
      checksSummary = {
        graphId: `evalSummary_${check.id}`,
        graphType: "summary",
        series: [
          {
            name: "Evaluation score average",
            colorSet: "tealTones",
            metric: "evaluations.evaluation_score",
            aggregation: "avg",
            key: check.id,
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 200,
      };

      checksAverage = {
        graphId: `evalTimeline_${check.id}`,
        graphType: "line",
        series: [
          {
            name: "Average score",
            colorSet: "colors",
            metric: "evaluations.evaluation_score",
            aggregation: "avg",
            key: check.id,
            filters: {
              "evaluations.state": {
                [check.id]: ["processed"],
              },
            },
          },
        ],
        includePrevious: false,
        timeScale: ONE_DAY,
        height: 200,
      };
    }

    // A monitor's cards count what its results list counts: its own online results only, and
    // for a conversation-level one each conversation's latest result.
    const scoped = (graph: CustomGraphInput): CustomGraphInput =>
      check.isMonitor
        ? {
            ...graph,
            onlineResultsOnly: true,
            ...(check.latestPerConversation ? { latestPerConversation: true } : {}),
          }
        : graph;

    return (
      <Fragment key={check.id}>
        <GridItem colSpan={1} display="inline-grid">
          <Card
            padding="lg"
            icon={<BarChart2 color="var(--chakra-colors-orange-fg)" />}
            title={check.name}
            badge={!check.enabled && <DisabledNote />}
          >
            <CustomGraph
              input={scoped(checksSummary as CustomGraphInput)}
              onDataPointClick={(params) => {
                onGraphClick({
                  evaluatorId: check.id,
                  groupKey: params.groupKey,
                  chart: check.chart,
                });
              }}
            />
          </Card>
        </GridItem>
        <GridItem colSpan={3} display="inline-grid">
          <Card
            padding="lg"
            icon={<BarChart2 color="var(--chakra-colors-orange-fg)" />}
            title={
              <>
                {check.name}
                {traceCheck && (
                  <Text as="span" fontWeight={300}>
                    {" "}
                    - {traceCheck.name}
                  </Text>
                )}
              </>
            }
            badge={!check.enabled && <DisabledNote />}
          >
            <CustomGraph
              input={scoped(checksAverage as CustomGraphInput)}
              onDataPointClick={(params) => {
                onGraphClick({
                  evaluatorId: check.id,
                  groupKey: params.groupKey,
                  date: params.date,
                  startDate: params.startDate,
                  endDate: params.endDate,
                  chart: check.chart,
                });
              }}
            />
          </Card>
        </GridItem>
        {passRateTrend && (
          <GridItem colSpan={4} display="inline-grid">
            <Card
              padding="lg"
              icon={<BarChart2 color="var(--chakra-colors-orange-fg)" />}
              title={`${check.name} - Pass Rate Trend`}
            >
              <CustomGraph input={scoped(passRateTrend)} />
            </Card>
          </GridItem>
        )}
      </Fragment>
    );
  });
};

function EvaluationsContent() {
  const host = useAnalyticsHost();
  const project = host.project();
  // No monitor runs on an aggregate's member traces, so it reads none and shows only the cards
  // over every evaluation, never a card, banner or setup link for one monitor (ADR-177 v4.15).
  const isAggregate = isAggregateProjectKind(project?.kind);
  const checks = useProjectMonitors({ projectId: isAggregate ? "" : (project?.id ?? "") });
  const monitors = isAggregate ? [] : checks.data;
  const evaluators = useFilterOptions({ field: "evaluations.evaluator_id" }).data?.options ?? [];
  const withVerdicts =
    useFilterOptions({ field: "evaluations.evaluator_id.has_passed" }).data?.options ?? [];
  const withScores =
    useFilterOptions({ field: "evaluations.evaluator_id.has_score" }).data?.options ?? [];
  // An aggregate's members run no monitor, so it shows only the cards over every evaluation.
  const cards = isAggregate
    ? []
    : evaluatorCardsOf({ monitors: monitors ?? [], evaluators, withVerdicts, withScores });
  const selectedEvaluationId = host.route().query.evaluationId;
  const selectedEvaluation = cards.find((check) => check.id === selectedEvaluationId);
  const visibleChecks = selectedEvaluation ? [selectedEvaluation] : cards;
  const showsOverallCards = (isAggregate || visibleChecks.length > 0) && !selectedEvaluation;

  const handleGraphClick = (params: EvaluationDrilldown) => {
    if (!project || !params.evaluatorId) {
      return;
    }
    host.navigate(`/${project.slug}/traces?${traceExplorerQuery(params)}`);
  };

  return (
    <AnalyticsLayout tab="evaluations">
      {monitors && monitors.length === 0 && cards.length === 0 && !isAggregate && (
        <Box marginBottom={6}>
          <Banner
            status="warning"
            title="No online evaluations yet"
            action={
              <BannerAction asChild>
                <Link href={`/${project?.slug}/online-evaluations`}>
                  Set up an online evaluation
                </Link>
              </BannerAction>
            }
          >
            Online evaluation results will be displayed here.
          </Banner>
        </Box>
      )}
      {selectedEvaluation && (
        <Box marginBottom={6}>
          <Banner
            status="info"
            title={selectedEvaluation.name}
            action={
              <BannerAction asChild>
                <Link href={`/${project?.slug}/analytics/evaluations`}>
                  View all online evaluations
                </Link>
              </BannerAction>
            }
          >
            Showing analytics for this online evaluation.
          </Banner>
        </Box>
      )}
      <HStack alignItems="start" gap={4}>
        <SimpleGrid templateColumns="repeat(4, 1fr)" gap={5} width="100%">
          {showsOverallCards && (
            <>
              <GridItem colSpan={1} display="inline-grid">
                <Card padding="lg" title="Overall Health">
                  <CustomGraph input={aggregateHealthSummary} />
                </Card>
              </GridItem>
              <GridItem colSpan={3} display="inline-grid">
                <Card padding="lg" title="Pass / Fail Trend">
                  <CustomGraph input={aggregatePassFailTrend} />
                </Card>
              </GridItem>
            </>
          )}
          {visibleChecks.length > 0
            ? renderGridItems(
                [...visibleChecks].toSorted((a, b) => {
                  // Enabled items first (true > false when comparing booleans)
                  if (a.enabled === b.enabled) return 0;
                  return a.enabled ? -1 : 1;
                }),
                handleGraphClick,
              )
            : null}
        </SimpleGrid>
        <Box padding={3}>
          <FilterSidebar hideTopics={true} />
        </Box>
      </HStack>
    </AnalyticsLayout>
  );
}

/**
 * The page guard is the routes section's, not this module's: permission
 * gating and layout chrome are stated once in `analytics-routes.tsx`, in
 * front of the loader registry these screens are children of.
 */
export default EvaluationsContent;
