import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Card } from "@langwatch/design-system/card";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Alert,
  Badge,
  Box,
  Button,
  Code,
  Heading,
  HStack,
  Progress,
  Separator,
  Skeleton,
  SkeletonText,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { formatBudgetUsd, type GatewayBudgetDetailResponse } from "@langwatch/gateway-contract";
import { toEpochMs, readableDate } from "@langwatch/time";
import { Archive, FileClock, Gauge, Pencil, Receipt, TimerReset } from "lucide-react";
import { useState } from "react";

import { api } from "../../../behavior/gateway-api.ts";
import { useShowErrorToast } from "../../../behavior/gateway-feedback.ts";
import { useGatewayRouter } from "../../../behavior/gateway-router.ts";
import { useOrganizationTeamProject } from "../../../behavior/gateway-session.ts";
import { BudgetUnreportedSessions } from "../../../features/budgets/ui/elements/budget-unreported-sessions.tsx";
import { BudgetEditDrawer } from "../../../features/budgets/ui/sections/budget-edit-drawer.tsx";
import { useGatewayHost } from "../../../model/gateway-host.ts";
import { Link } from "../../../ui/elements/gateway-link.tsx";
import AiGatewayLayout from "../../../ui/sections/gateway-layout.tsx";

/** What can be done to the budget from its header, by its state and the viewer's grants. */
function BudgetHeaderActions({
  budgetId,
  isArchived,
  canUpdate,
  canDelete,
  onReset,
  onEdit,
  onArchive,
}: {
  budgetId: string;
  isArchived: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  onReset: () => void;
  onEdit: () => void;
  onArchive: () => void;
}) {
  return (
    <>
      {/* Audit history remains reachable even after archive —
          the full lifecycle trail stays queryable so operators
          can reconstruct why a budget was archived. */}
      <PageLayout.HeaderButton asChild>
        <Link href={`/settings/audit-log?targetKind=budget&targetId=${budgetId}`}>
          <FileClock size={14} /> Audit history
        </Link>
      </PageLayout.HeaderButton>
      {!isArchived && canUpdate && (
        <PageLayout.HeaderButton onClick={onReset}>
          <TimerReset size={14} /> Reset period
        </PageLayout.HeaderButton>
      )}
      {!isArchived && canUpdate && (
        <PageLayout.HeaderButton onClick={onEdit}>
          <Pencil size={14} /> Edit
        </PageLayout.HeaderButton>
      )}
      {!isArchived && canDelete && (
        <Button colorPalette="red" variant="outline" size="md" flexShrink={0} onClick={onArchive}>
          <Archive size={14} /> Archive
        </Button>
      )}
    </>
  );
}

/** Runs one action on a loaded budget; a failure is shown to the user, not thrown. */
async function runBudgetAction(input: {
  budget: { id: string } | undefined;
  organizationId: string | undefined;
  action: (id: string, organizationId: string) => Promise<void>;
  onFailure: (error: unknown) => void;
}): Promise<void> {
  if (!input.budget || !input.organizationId) return;
  try {
    await input.action(input.budget.id, input.organizationId);
  } catch (err) {
    input.onFailure(err);
  }
}

/**
 * Spend against the limit, and for per-person templates the headcount: they fan out into one
 * bucket per end user, so their standing is people over the limit rather than one total.
 */
function budgetStanding(
  budget:
    | {
        spentUsd: string;
        limitUsd: string;
        endUsersSeen?: number | null;
        endUsersOver?: number | null;
      }
    | undefined,
) {
  const spent = budget ? Number.parseFloat(budget.spentUsd) : 0;
  const limit = budget ? Number.parseFloat(budget.limitUsd) : 0;
  const pct = limit > 0 ? Math.min(100, (spent / limit) * 100) : 0;
  const seatsSeen = budget?.endUsersSeen ?? 0;
  const seatsOver = budget?.endUsersOver ?? 0;
  const seatsOverPct = seatsSeen > 0 ? (seatsOver / seatsSeen) * 100 : 0;
  return { spent, limit, pct, seatsSeen, seatsOver, seatsOverPct };
}

function BudgetResets({ budget }: { budget: GatewayBudgetDetailResponse }) {
  if (budget.window === "TOTAL") return "never";
  if (budget.window === "MANUAL") return "on request";
  return (
    <Tooltip content={readableDate(budget.resetsAt).toLocaleString()}>
      <span>{formatTimeAgo(toEpochMs(budget.resetsAt))}</span>
    </Tooltip>
  );
}

function BudgetDetailPage() {
  const showErrorToast = useShowErrorToast();
  const { organization, project } = useOrganizationTeamProject();
  const host = useGatewayHost();
  const router = useGatewayRouter();
  const budgetId = typeof router.query.id === "string" ? router.query.id : "";

  const detailQuery = api.gatewayBudgets.get.useQuery(
    { organizationId: organization?.id ?? "", id: budgetId },
    { enabled: !!organization?.id && !!budgetId },
  );
  const utils = api.useUtils();
  const archiveMutation = api.gatewayBudgets.archive.useMutation({
    onSuccess: async () => {
      if (organization?.id) {
        await utils.gatewayBudgets.list.invalidate({
          organizationId: organization.id,
        });
        await utils.gatewayBudgets.get.invalidate({
          organizationId: organization.id,
          id: budgetId,
        });
      }
    },
  });

  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const canUpdate = host.hasPermission("gatewayBudgets:update");
  const canDelete = host.hasPermission("gatewayBudgets:delete");

  const budget = detailQuery.data;

  const confirmArchive = () =>
    runBudgetAction({
      budget,
      organizationId: organization?.id,
      action: async (id, organizationId) => {
        await archiveMutation.mutateAsync({ organizationId, id });
        setArchiving(false);
      },
      onFailure: (error) => showErrorToast({ error, fallbackTitle: "Couldn't archive the budget" }),
    });

  const resetMutation = api.gatewayBudgets.reset.useMutation({
    onSuccess: async () => {
      if (organization?.id) {
        await utils.gatewayBudgets.get.invalidate({
          organizationId: organization.id,
          id: budgetId,
        });
        await utils.gatewayBudgets.list.invalidate({
          organizationId: organization.id,
        });
      }
    },
  });

  const confirmReset = () =>
    runBudgetAction({
      budget,
      organizationId: organization?.id,
      action: async (id, organizationId) => {
        await resetMutation.mutateAsync({ organizationId, id });
        setResetting(false);
      },
      onFailure: (error) =>
        showErrorToast({ error, fallbackTitle: "Couldn't reset the budget period" }),
    });

  const { spent, limit, pct, seatsSeen, seatsOver, seatsOverPct } = budgetStanding(budget);
  const isArchived = !!budget?.archivedAt;
  const isLoadingBudget = detailQuery.isLoading;
  const budgetMissing = !isLoadingBudget && !budget;

  return (
    <AiGatewayLayout>
      <>
        <PageLayout.Header
          actions={
            budget && (
              <BudgetHeaderActions
                budgetId={budget.id}
                isArchived={isArchived}
                canUpdate={canUpdate}
                canDelete={canDelete}
                onReset={() => setResetting(true)}
                onEdit={() => setEditing(true)}
                onArchive={() => setArchiving(true)}
              />
            )
          }
        >
          <Box flex="1 1 12rem" minWidth={0}>
            <PageLayout.Heading>
              {budget?.name ?? "Budget"}
              {isArchived && (
                <Badge colorPalette="gray" ml={2}>
                  archived
                </Badge>
              )}
            </PageLayout.Heading>
          </Box>
        </PageLayout.Header>

        <PageLayout.Container>
          {isLoadingBudget && <BudgetDetailSkeleton />}
          {budgetMissing && (
            <NoDataInfoBlock
              title="Budget not found."
              description="It may have been deleted, or it belongs to another organization."
              icon={<Gauge size={24} />}
            />
          )}
          {!isLoadingBudget && budget && (
            <VStack align="stretch" gap={6}>
              {!budget.spendAvailable && (
                <Alert.Root status="warning" data-testid="budget-spend-unavailable">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>Spend figures are unavailable</Alert.Title>
                    <Alert.Description>
                      Spend cannot be totalled right now, so this budget is not stopping or warning
                      about anything.
                    </Alert.Description>
                  </Alert.Content>
                </Alert.Root>
              )}
              {budget.unreachableByAnyKey && (
                <Alert.Root status="warning" data-testid="budget-unreachable-alert">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>No key sends traffic here</Alert.Title>
                    <Alert.Description>
                      Traffic is attributed to the project a key is scoped to. No active key is
                      scoped so that its traffic reaches this budget, so it will stay at zero and
                      never stop a request.
                    </Alert.Description>
                  </Alert.Content>
                </Alert.Root>
              )}
              <Section title="Utilization">
                <VStack align="stretch" gap={2}>
                  <UtilizationHeadline
                    spendAvailable={budget.spendAvailable}
                    perPerson={budget.scopeType === "ATTRIBUTED_USER"}
                    spent={spent}
                    limit={limit}
                    pct={pct}
                    seatsSeen={seatsSeen}
                    seatsOver={seatsOver}
                    seatsOverPct={seatsOverPct}
                  />
                  <HStack fontSize="xs" color="fg.muted">
                    <Text>
                      Window: <strong>{budget.window.toLowerCase()}</strong>
                    </Text>
                    <Text>·</Text>
                    <Text>
                      Resets:{" "}
                      <strong>
                        <BudgetResets budget={budget} />
                      </strong>
                    </Text>
                    <Text>·</Text>
                    <Text>
                      On breach: <strong>{budget.onBreach.toLowerCase()}</strong>
                    </Text>
                  </HStack>
                  {budget.unreportedVoiceSessions && (
                    <BudgetUnreportedSessions
                      sessions={budget.unreportedVoiceSessions}
                      isBlocking={budget.onBreach === "BLOCK"}
                    />
                  )}
                </VStack>
              </Section>

              <Section title="Identity">
                <DetailRow label="ID">
                  <Code fontSize="xs">{budget.id}</Code>
                </DetailRow>
                {budget.description && (
                  <DetailRow label="Description">
                    <Text fontSize="sm">{budget.description}</Text>
                  </DetailRow>
                )}
                <DetailRow label="Scope">
                  {budget.scopeTarget ? (
                    <ScopeBadge target={budget.scopeTarget} projectSlug={project?.slug ?? null} />
                  ) : (
                    <Code fontSize="xs">{budget.scopeId}</Code>
                  )}
                </DetailRow>
                <DetailRow label="Created">
                  <Tooltip content={readableDate(budget.createdAt).toLocaleString()}>
                    <Text fontSize="sm" color="fg.muted">
                      {formatTimeAgo(toEpochMs(budget.createdAt))}
                    </Text>
                  </Tooltip>
                </DetailRow>
                {budget.lastResetAt && (
                  <DetailRow label="Last reset">
                    <Tooltip content={readableDate(budget.lastResetAt).toLocaleString()}>
                      <Text fontSize="sm" color="fg.muted">
                        {formatTimeAgo(toEpochMs(budget.lastResetAt))}
                      </Text>
                    </Tooltip>
                  </DetailRow>
                )}
                {budget.timezone && (
                  <DetailRow label="Timezone">
                    <Code fontSize="xs">{budget.timezone}</Code>
                  </DetailRow>
                )}
              </Section>

              <Section title="Recent activity">
                {budget.recentLedger.length === 0 ? (
                  <NoDataInfoBlock
                    title="No usage yet"
                    description="Activity shows up here after the first completed request against a virtual key in this scope."
                    icon={<Receipt size={24} />}
                  />
                ) : (
                  <Card variant="showcase" padding="none">
                    <ListTable
                      variant="embedded"
                      scroll="x"
                      scrollLabel="Recent budget activity table"
                    >
                      <ListTable.Header>
                        <ListTable.Row>
                          <ListTable.ColumnHeader>When</ListTable.ColumnHeader>
                          <ListTable.ColumnHeader>Virtual key</ListTable.ColumnHeader>
                          <ListTable.ColumnHeader>Model</ListTable.ColumnHeader>
                          <ListTable.ColumnHeader>Amount</ListTable.ColumnHeader>
                          <ListTable.ColumnHeader>Status</ListTable.ColumnHeader>
                        </ListTable.Row>
                      </ListTable.Header>
                      <ListTable.Body>
                        {budget.recentLedger.map((line) => (
                          <ListTable.Row key={line.id}>
                            <ListTable.Cell>
                              <Tooltip content={readableDate(line.occurredAt).toLocaleString()}>
                                <Text fontSize="xs" color="fg.muted">
                                  {formatTimeAgo(toEpochMs(line.occurredAt))}
                                </Text>
                              </Tooltip>
                            </ListTable.Cell>
                            <ListTable.Cell>
                              <Link
                                href={`/gateway/virtual-keys/${line.virtualKeyId}`}
                                color="orange.fg"
                              >
                                <Text fontSize="sm">{line.virtualKeyName}</Text>
                              </Link>
                            </ListTable.Cell>
                            <ListTable.Cell>
                              <Code fontSize="xs">{line.model}</Code>
                            </ListTable.Cell>
                            <ListTable.Cell>{formatAmount(line.amountUsd)}</ListTable.Cell>
                            <ListTable.Cell>
                              <StatusBadge status={line.status} />
                            </ListTable.Cell>
                          </ListTable.Row>
                        ))}
                      </ListTable.Body>
                    </ListTable>
                  </Card>
                )}
                <Text fontSize="xs" color="fg.muted" mt={1}>
                  Most recent 20 requests. See Usage for aggregates over the full history.
                </Text>
              </Section>
            </VStack>
          )}
        </PageLayout.Container>
      </>

      <BudgetEditDrawer
        budget={editing && budget ? budget : null}
        onOpenChange={(open) => {
          if (!open) setEditing(false);
        }}
        onSaved={() => {
          setEditing(false);
          void detailQuery.refetch();
        }}
      />
      <ConfirmDialog
        open={resetting}
        onOpenChange={setResetting}
        title={`Reset ${budget?.name ?? "budget"} period?`}
        message="Starts a new period from now. Recorded spend and the ledger are untouched; only the boundary moves."
        confirmLabel="Reset"
        tone="warning"
        loading={resetMutation.isPending}
        onConfirm={confirmReset}
      />
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title={`Archive ${budget?.name ?? "budget"}?`}
        message="Debits against this budget stop counting. The historical ledger is preserved but new requests route as if the budget didn't exist."
        confirmLabel="Archive"
        tone="warning"
        loading={archiveMutation.isPending}
        onConfirm={confirmArchive}
      />
    </AiGatewayLayout>
  );
}

/** The detail page while it loads: the utilization headline, then rows of facts. */
function BudgetDetailSkeleton() {
  return (
    <VStack align="stretch" gap={6} data-testid="budget-detail-skeleton">
      <Skeleton height="16px" width="120px" />
      <Skeleton height="32px" width="240px" />
      <Skeleton height="8px" width="full" />
      <SkeletonText noOfLines={5} gap={3} />
    </VStack>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box>
      <Heading textStyle="cardTitle" mb={2}>
        {title}
      </Heading>
      <Separator mb={3} />
      <VStack align="stretch" gap={2}>
        {children}
      </VStack>
    </Box>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <HStack gap={4} align="flex-start">
      <Text fontSize="sm" color="fg.muted" minWidth="140px">
        {label}
      </Text>
      {children}
    </HStack>
  );
}

type ScopeTarget = NonNullable<GatewayBudgetDetailResponse["scopeTarget"]>;
type LedgerStatus = GatewayBudgetDetailResponse["recentLedger"][number]["status"];

function ScopeBadge({
  target,
  projectSlug: _projectSlug,
}: {
  target: ScopeTarget;
  projectSlug: string | null;
}) {
  const kindLabel = target.kind.toLowerCase().replaceAll("_", " ");
  const vkHref = target.kind === "VIRTUAL_KEY" ? `/gateway/virtual-keys/${target.id}` : null;
  return (
    <HStack gap={2} align="baseline">
      <Badge colorPalette="gray">{kindLabel}</Badge>
      {vkHref ? (
        <Link href={vkHref} color="orange.fg">
          <Text fontSize="sm" fontWeight="medium">
            {target.name}
          </Text>
        </Link>
      ) : (
        <Text fontSize="sm" fontWeight="medium">
          {target.name}
        </Text>
      )}
      {target.secondary && (
        <Code fontSize="xs" color="fg.muted">
          {target.secondary}
        </Code>
      )}
      {target.kind === "GROUP" && typeof target.memberCount === "number" && (
        <Text fontSize="xs" color="fg.muted">
          {target.memberCount === 1 ? "1 member" : `${target.memberCount} members`}, each with their
          own allowance
        </Text>
      )}
    </HStack>
  );
}

function UtilizationHeadline({
  spendAvailable,
  perPerson,
  spent,
  limit,
  pct,
  seatsSeen,
  seatsOver,
  seatsOverPct,
}: {
  spendAvailable: boolean;
  perPerson: boolean;
  spent: number;
  limit: number;
  pct: number;
  seatsSeen: number;
  seatsOver: number;
  seatsOverPct: number;
}) {
  if (!spendAvailable) {
    return (
      <HStack>
        <Text fontWeight="medium" fontSize="2xl" color="fg.muted">
          Unavailable
        </Text>
        <Text color="fg.muted">/ {formatBudgetUsd(limit)}</Text>
      </HStack>
    );
  }
  if (perPerson) {
    // The template's limit belongs to each end user separately, so the
    // headline is the per-person cap and the standing underneath is a headcount.
    return (
      <VStack align="stretch" gap={2} data-testid="budget-attributed-user-utilization">
        <HStack>
          <Text fontWeight="medium" fontSize="2xl">
            {formatBudgetUsd(limit)}
          </Text>
          <Text color="fg.muted">per person</Text>
          <Spacer />
          <Badge colorPalette={seatsOver > 0 ? "red" : "green"}>
            {seatsOver} of {seatsSeen} people over cap
          </Badge>
        </HStack>
        <Progress.Root
          value={seatsOverPct}
          size="sm"
          colorPalette={seatsOver > 0 ? "red" : "green"}
        >
          <Progress.Track>
            <Progress.Range />
          </Progress.Track>
        </Progress.Root>
      </VStack>
    );
  }
  return (
    <>
      <HStack>
        <Text fontWeight="medium" fontSize="2xl">
          {formatBudgetUsd(spent)}
        </Text>
        <Text color="fg.muted">/ {formatBudgetUsd(limit)}</Text>
        <Spacer />
        <Badge colorPalette={usagePalette(pct)}>{pct.toFixed(1)}% used</Badge>
      </HStack>
      <Progress.Root value={pct} size="sm" colorPalette={usagePalette(pct)}>
        <Progress.Track>
          <Progress.Range />
        </Progress.Track>
      </Progress.Root>
    </>
  );
}

function usagePalette(pct: number): "red" | "orange" | "green" {
  if (pct >= 100) return "red";
  if (pct >= 80) return "orange";
  return "green";
}

function statusPalette(status: LedgerStatus): "green" | "red" | "orange" | "gray" {
  if (status === "SUCCESS") return "green";
  if (status === "BLOCKED_BY_GUARDRAIL") return "red";
  if (status === "PROVIDER_ERROR") return "orange";
  return "gray";
}

const KNOWN_LEDGER_STATUSES: readonly string[] = [
  "SUCCESS",
  "BLOCKED_BY_GUARDRAIL",
  "PROVIDER_ERROR",
  "CANCELLED",
];

function StatusBadge({ status }: { status: LedgerStatus }) {
  const label = KNOWN_LEDGER_STATUSES.includes(status) ? status.toLowerCase() : status;
  return <Badge colorPalette={statusPalette(status)}>{label}</Badge>;
}

// Per-row ledger debit formatter. Same precision tiers as
// formatBudgetUsd but with one extra digit at $1+ (.0001 vs .00) so
// per-request line items surface micro-cents even when summed totals
// would round. Reuses the shared trim-trailing-zeros logic for a
// consistent look across the budget surfaces.
function formatAmount(raw: string | number): string {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(6)}`;
}

export default BudgetDetailPage;
