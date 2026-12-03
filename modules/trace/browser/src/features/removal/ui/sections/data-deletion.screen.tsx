/**
 * Settings, Data deletion: erase every trace one person sent, and the record of each request.
 * Spec: modules/trace/specs/trace-removal.feature. Decision: ADR-217.
 */

import { PageLayout } from "@langwatch/design-system/page-layout";
import { Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { useMemo } from "react";

import { api } from "../../../../behavior/trace-api.ts";
import { useTraceHost } from "../../../../behavior/trace-host.ts";
import { traceRemovalApi } from "../../behavior/trace-removal-api.ts";
import { useCanRemoveTraces } from "../../behavior/use-trace-removal.ts";
import { BILLING_LINE_PAGE, KEPT_AFTER_DELETION_LINE } from "../../model/removal-copy.ts";
import { MemberLockedPanel } from "../blocks/member-locked-panel.tsx";
import { BillingLine, KeptLine } from "../elements/billing-line.tsx";
import { ErasureRequestsSection } from "./erasure-requests-section.tsx";
import { PersonErasureCard } from "./person-erasure-card.tsx";

const INTRO = "Delete every trace one person sent, for example when they withdraw consent.";

export default function DataDeletionScreen() {
  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Data deletion</PageLayout.Heading>
      </PageLayout.Header>
      <VStack gap={6} width="full" align="stretch" maxWidth="1100px">
        <DataDeletionBody />
      </VStack>
    </>
  );
}

function DataDeletionBody() {
  const host = useTraceHost();
  const canRemoveHere = useCanRemoveTraces();
  const organization = host.organization();
  const isOrganizationAdmin = host.organizationRole() === "ADMIN";
  // A project admin elsewhere in the organization holds traces:delete there, not here: the server,
  // which keeps only the projects the caller may remove from, answers whether any exists.
  const shouldProbe = !canRemoveHere && !isOrganizationAdmin && organization !== undefined;
  const probe = traceRemovalApi.traceRemoval.listErasureRequests.useQuery(
    { organizationId: organization?.id ?? "" },
    { enabled: shouldProbe, retry: false },
  );
  const canRemove = canRemoveHere || isOrganizationAdmin || probe.isSuccess;
  if (host.isLoading() || !organization || (shouldProbe && probe.isLoading)) {
    return (
      <VStack align="stretch" gap={3}>
        <Skeleton height="20px" width="60%" />
        <Skeleton height="140px" />
      </VStack>
    );
  }
  if (!canRemove) {
    return (
      <>
        <Text color="fg.muted">{INTRO}</Text>
        <MemberLockedPanel />
      </>
    );
  }
  return <AdminView organizationId={organization.id} organizationName={organization.name} />;
}

function AdminView({
  organizationId,
  organizationName,
}: {
  organizationId: string;
  organizationName: string | undefined;
}) {
  const host = useTraceHost();
  const graph = api.organization.getScopeGraph.useQuery({});
  const projects = useMemo(
    () =>
      (graph.data ?? [])
        .filter((organization) => organization.id === organizationId)
        .flatMap((organization) => organization.teams.flatMap((team) => team.projects))
        .map((project) => ({ id: project.id, name: project.name })),
    [graph.data, organizationId],
  );
  const openRequestId = host.route().query.request;

  return (
    <>
      <Text color="fg.muted">
        {INTRO} Each request is recorded below with who asked, when, what and how many traces.
      </Text>
      <PersonErasureCard organizationId={organizationId} projects={projects} />
      <VStack align="stretch" gap={2}>
        <BillingLine text={BILLING_LINE_PAGE} />
        <KeptLine text={KEPT_AFTER_DELETION_LINE} />
      </VStack>
      <ErasureRequestsSection
        organizationId={organizationId}
        organizationName={organizationName}
        openRequestId={openRequestId}
        onOpenRequest={(requestId) => host.setQuery({ request: requestId })}
      />
    </>
  );
}
