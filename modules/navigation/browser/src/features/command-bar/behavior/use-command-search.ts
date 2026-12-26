import { datasetClient } from "@langwatch/dataset-client";
import { evaluatorClient } from "@langwatch/evaluator-client";
import { promptClient } from "@langwatch/prompt-client";
import { BookText, Bot, Percent, Table, Workflow } from "lucide-react";
import { useMemo } from "react";
import { useDebounceValue } from "usehooks-ts";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { useIsProjectWithheld } from "../../../behavior/use-personal-project-privacy.ts";
import { useNavigationHost } from "../../../model/navigation-host.ts";
import { MIN_SEARCH_QUERY_LENGTH, SEARCH_DEBOUNCE_MS } from "../model/command-bar-constants.ts";
import type { SearchResult } from "../model/command-bar-types.ts";
import {
  agentPath,
  findEntityByPrefix,
  isSpanId,
  isTraceId,
  traceIcon,
} from "../model/command-entity-registry.ts";
import { useDashboardSearch } from "./use-dashboard-search.ts";

/**
 * Detects whether the query is an entity ID and returns navigation info.
 * Trace/span hits route to the v2 page so destinations match the v2
 * traces UI everyone is on; direct in-app navigation stays separate.
 */
export function detectEntityId({
  query,
  projectSlug,
}: {
  query: string;
  projectSlug: string;
}): SearchResult | null {
  const trimmedQuery = query.trim();
  if (!trimmedQuery || !projectSlug) return null;

  // Check KSUID-prefixed entities using the registry
  const entityConfig = findEntityByPrefix(trimmedQuery);
  if (entityConfig) {
    return {
      id: `id-${trimmedQuery}`,
      label: `Go to ${entityConfig.label}`,
      description: trimmedQuery,
      icon: entityConfig.icon,
      path: entityConfig.pathBuilder(trimmedQuery, projectSlug),
      type: entityConfig.type,
    };
  }

  if (isTraceId(trimmedQuery)) {
    return {
      id: `trace-${trimmedQuery}`,
      label: "Open trace",
      description: trimmedQuery,
      icon: traceIcon,
      path: `/${projectSlug}/traces?drawer.open=traceV2Details&drawer.traceId=${trimmedQuery}`,
      type: "trace",
    };
  }

  // Check for span ID patterns. v2 stores filter state in the URL
  // fragment as `#<lensId>?q=<query>`, and uses a small query language
  // (`spanId:<id>`) for field lookups. The default lens id matches
  // `useURLSync`'s DEFAULT_LENS_ID.
  if (isSpanId(trimmedQuery)) {
    return {
      id: `span-${trimmedQuery}`,
      label: "Find span in traces",
      description: trimmedQuery,
      icon: traceIcon,
      path: `/${projectSlug}/traces#all-traces?q=${encodeURIComponent(`spanId:${trimmedQuery}`)}`,
      type: "trace",
    };
  }

  return null;
}

/**
 * Hook for searching entities (prompts, agents, datasets, workflows, evaluators, dashboards).
 * Uses debounced query to prevent excessive API calls.
 */
export function useCommandSearch(query: string, isOpen: boolean) {
  const project = useNavigationHost().project();
  const projectId = project?.id ?? "";
  const projectSlug = project?.slug ?? "";

  // Debounce the query to prevent excessive filtering
  const [debouncedQuery] = useDebounceValue(query, SEARCH_DEBOUNCE_MS);
  const shouldSearch = debouncedQuery.length >= MIN_SEARCH_QUERY_LENGTH;

  // Only fetch entities when the command bar is open, and never of a project closed to the reader
  const isWithheld = useIsProjectWithheld();
  const canFetch = isOpen && !!projectId && !isWithheld;

  // Dashboards are the organization's, so no project need be in view. `analytics:view` is then
  // asked of the organization, which its admins hold and a member of single projects does not.
  const { results: dashboardResults, isLoading: dashboardsLoading } = useDashboardSearch({
    query: shouldSearch ? debouncedQuery : "",
    canFetch: isOpen && !isWithheld,
  });

  const { data: prompts, isLoading: promptsLoading } =
    promptClient.prompts.getAllPromptsForProject.useQuery({ projectId }, { enabled: canFetch });

  const { data: agents, isLoading: agentsLoading } = navigationApi.agents.getAll.useQuery(
    { projectId },
    { enabled: canFetch },
  );

  const { data: datasets, isLoading: datasetsLoading } = datasetClient.dataset.getAll.useQuery(
    { projectId },
    { enabled: canFetch },
  );

  const { data: workflows, isLoading: workflowsLoading } = navigationApi.workflow.getAll.useQuery(
    { projectId },
    { enabled: canFetch },
  );

  const { data: evaluators, isLoading: evaluatorsLoading } =
    evaluatorClient.evaluators.getAll.useQuery({ projectId }, { enabled: canFetch });

  const isLoading =
    promptsLoading ||
    agentsLoading ||
    datasetsLoading ||
    workflowsLoading ||
    evaluatorsLoading ||
    dashboardsLoading;

  // Detect ID-based navigation (immediate, no debounce needed)
  const idResult = useMemo<SearchResult | null>(() => {
    if (query.trim().length < MIN_SEARCH_QUERY_LENGTH) return null;
    return detectEntityId({ query, projectSlug });
  }, [query, projectSlug]);

  // Filter and transform results
  const searchResults = useMemo<SearchResult[]>(() => {
    if (!shouldSearch) return [];

    const lowerQuery = debouncedQuery.toLowerCase();
    const results: SearchResult[] = [];

    // Filter prompts
    prompts
      ?.filter((p) => p.handle?.toLowerCase().includes(lowerQuery))
      .forEach((p) => {
        results.push({
          id: `prompt-${p.id}`,
          label: p.handle!,
          description: `Prompt v${p.version}`,
          icon: BookText,
          path: `/${projectSlug}/prompts?handle=${encodeURIComponent(p.handle!)}`,
          type: "prompt",
        });
      });

    // Filter agents
    agents
      ?.filter((a) => a.name.toLowerCase().includes(lowerQuery))
      .forEach((a) => {
        results.push({
          id: `agent-${a.id}`,
          label: a.name,
          description: "Agent",
          icon: Bot,
          path: agentPath({ projectSlug, agentId: a.id, type: a.type }),
          type: "agent",
        });
      });

    // Filter datasets
    datasets
      ?.filter((d) => d.name.toLowerCase().includes(lowerQuery))
      .forEach((d) => {
        results.push({
          id: `dataset-${d.id}`,
          label: d.name,
          description: "Dataset",
          icon: Table,
          path: `/${projectSlug}/datasets/${d.id}`,
          type: "dataset",
        });
      });

    // Filter workflows
    workflows
      ?.filter((w) => w.name.toLowerCase().includes(lowerQuery))
      .forEach((w) => {
        results.push({
          id: `workflow-${w.id}`,
          label: w.name,
          description: "Workflow",
          icon: Workflow,
          path: `/${projectSlug}/workflows/${w.id}`,
          type: "workflow",
        });
      });

    // Filter evaluators
    evaluators
      ?.filter((e) => e.name.toLowerCase().includes(lowerQuery))
      .forEach((e) => {
        results.push({
          id: `evaluator-${e.id}`,
          label: e.name,
          description: "Evaluator",
          icon: Percent,
          path: `/${projectSlug}/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=${e.id}`,
          type: "evaluator",
        });
      });

    return [...results, ...dashboardResults];
  }, [
    shouldSearch,
    debouncedQuery,
    prompts,
    agents,
    datasets,
    workflows,
    evaluators,
    projectSlug,
    dashboardResults,
  ]);

  return {
    idResult,
    searchResults,
    isLoading: shouldSearch && isLoading,
  };
}
