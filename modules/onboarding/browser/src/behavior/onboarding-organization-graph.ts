/**
 * The organization graph the welcome redirect and the legacy project key
 * read off — this family's own borrowed `organization.getAll` query, kept
 * to one hook since both are read together on every onboarding screen.
 */

import { trpcQueryKey } from "@langwatch/api/web";
import { useUiHostServices } from "@langwatch/browser-host/capabilities";
import { useReadFreshness } from "@langwatch/browser-host/read-freshness";
import type { TimeInput } from "@langwatch/time";
import { useMemo } from "react";

import type { OnboardingOrganization, OnboardingTeam } from "../model/onboarding-host.ts";
import { onboardingApi } from "./onboarding-api.ts";

const GRAPH_INPUT = { isDemo: false };

type GraphProject = {
  id: string;
  name: string;
  slug: string;
  createdAt?: TimeInput | null;
};
type GraphTeam = {
  id: string;
  name: string;
  isPersonal?: boolean | null;
  projects: GraphProject[];
};
type GraphOrganization = {
  id: string;
  name: string;
  slug?: string;
  primaryIntent: string | null;
  signupData?: unknown;
  teams: GraphTeam[];
};

/** The one place this family narrows the borrowed procedure's `unknown` output. */
function asOrganizationGraph(data: unknown): GraphOrganization[] | undefined {
  return data as GraphOrganization[] | undefined;
}

function toHostTeams(entry: GraphOrganization): OnboardingTeam[] {
  return entry.teams.map((team) => ({
    id: team.id,
    name: team.name,
    isPersonal: team.isPersonal ?? false,
    projects: team.projects.map((project) => ({
      id: project.id,
      name: project.name,
      slug: project.slug,
      createdAt: project.createdAt ?? null,
    })),
  }));
}

function toHostOrganization(entry: GraphOrganization): OnboardingOrganization {
  return {
    id: entry.id,
    name: entry.name,
    slug: entry.slug,
    primaryIntent: entry.primaryIntent,
    signupData: entry.signupData,
    teams: toHostTeams(entry),
  };
}

export type OnboardingActiveProject = { project: GraphProject; teamId: string };

export type OnboardingOrganizationGraph = {
  organization: OnboardingOrganization | undefined;
  organizations: readonly OnboardingOrganization[] | undefined;
  activeProject: OnboardingActiveProject | undefined;
  isLoading: boolean;
  /** True while the list is still the copy restored from disk, which may predate a sign-up. */
  isOrganizationListUnconfirmed: boolean;
};

function findActiveProject(
  organization: GraphOrganization | undefined,
  projectId: string | undefined,
): OnboardingActiveProject | undefined {
  if (!projectId) return void 0;
  for (const team of organization?.teams ?? []) {
    const project = team.projects.find((candidate) => candidate.id === projectId);
    if (project) return { project, teamId: team.id };
  }
  return void 0;
}

export function useOnboardingOrganizationGraph(input: {
  organizationId: string | undefined;
  projectId: string | undefined;
}): OnboardingOrganizationGraph {
  const { session } = useUiHostServices();
  const graphQuery = onboardingApi.organization.getAll.useQuery(GRAPH_INPUT, {
    enabled: !!session.currentUser(),
  });
  const graph = asOrganizationGraph(graphQuery.data);
  // Read beside the list: a subscriber further down hears the fetch a tick before the list moves.
  const { confirmed } = useReadFreshness({
    queryKey: trpcQueryKey("organization.getAll", { input: GRAPH_INPUT, type: "query" }),
  });

  return useMemo(() => {
    const rawOrganization = graph?.find((candidate) => candidate.id === input.organizationId);
    return {
      organization: rawOrganization ? toHostOrganization(rawOrganization) : void 0,
      organizations: graph?.map(toHostOrganization),
      activeProject: findActiveProject(rawOrganization, input.projectId),
      isLoading: graphQuery.isLoading,
      isOrganizationListUnconfirmed: !confirmed,
    };
  }, [graph, graphQuery.isLoading, confirmed, input.organizationId, input.projectId]);
}
