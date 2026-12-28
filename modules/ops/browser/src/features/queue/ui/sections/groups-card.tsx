import { Card } from "@langwatch/design-system/card";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { MoreVerticalIcon } from "@langwatch/design-system/icons";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import {
  Badge,
  Box,
  Button,
  Center,
  HStack,
  Input,
  Spacer,
  Spinner,
  Text,
} from "@langwatch/design-system/primitives";
import {
  type GrafanaDeepLinkConfig,
  grafanaGroupLogsUrl,
  grafanaGroupTracesUrl,
} from "@langwatch/observability/grafana-links";
import type { GroupInfo } from "@langwatch/ops-contract";
import { nowInstant } from "@langwatch/time";
import { Search } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { api } from "../../../../behavior/ops-api.ts";
import { useOpsToaster, useShowErrorToast } from "../../../../behavior/ops-feedback.ts";
import { readOverlayParts, useOpsOverlay } from "../../../../behavior/ops-overlays.ts";
import { useOpsPermission } from "../../../../behavior/ops-session.ts";
import { formatTimeAgo } from "../../../../model/ops-formatters.ts";
import { VirtualizedTableRows } from "../../../../ui/elements/ops-virtualized-table-rows.tsx";
import {
  classifyGroup,
  countGroupsByStatus,
  describeNextRun,
  filterGroups,
  isOverdue,
  tenantScopeOf,
  type GroupClassification,
} from "../../model/queue-pipeline-utils.ts";
import { type StatusFilter } from "../../model/queue-types.ts";
import { ReapStrandedGroupsAction } from "../blocks/reap-stranded-groups-action.tsx";
import { GroupStateBadge } from "../elements/queue-group-state-badge.tsx";
import { GroupDetailDrawer } from "./group-detail-drawer.tsx";
const GROUPS_VIEWPORT_HEIGHT = 480;
const GROUPS_ROW_HEIGHT = 49;

/** What stands in for the table while it loads, is idle, or is filtered empty. */
function GroupsPlaceholder({ isLoading, anyGroups }: { isLoading: boolean; anyGroups: boolean }) {
  if (isLoading) {
    return (
      <Center paddingY={6}>
        <Spinner size="sm" />
      </Center>
    );
  }
  return (
    <Box padding={4}>
      <Text textStyle="xs" color="fg.muted">
        {anyGroups ? "No groups match current filters." : "No groups. Queues are idle."}
      </Text>
    </Box>
  );
}

/**
 * The tone answers "what is wrong RIGHT NOW" at a glance: danger for groups an
 * operator must act on, warning for groups still failing on their own.
 */
function groupTone(classification: GroupClassification) {
  const needsAnOperator = classification.state === "blocked" || classification.state === "stale";
  if (needsAnOperator) return "danger";
  return classification.isFailing ? "warning" : void 0;
}

export function GroupsCard({ queueNames }: { queueNames: string[] }) {
  const { hasAccess } = useOpsPermission();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Use the first queue name for the groups query (most setups have a single queue)
  const primaryQueue = queueNames[0];
  const groupsQuery = api.ops.listGroups.useQuery(
    { queueName: primaryQueue ?? "", page: 1, pageSize: 200 },
    { enabled: !!primaryQueue },
  );

  const allGroups = (() => {
    const groups: (GroupInfo & { queueName: string })[] = [];
    if (groupsQuery.data && primaryQueue) {
      for (const g of groupsQuery.data.groups) {
        groups.push({ ...g, queueName: primaryQueue });
      }
    }
    return groups;
  })();

  // Classification compares dispatch-eligibility scores against "now"; pinning
  // now to the fetch instant keeps the rows stable between refreshes instead of
  // reclassifying on every unrelated render.
  const now = groupsQuery.dataUpdatedAt || nowInstant().epochMilliseconds;

  const filteredGroups = filterGroups({ groups: allGroups, statusFilter, search, now });
  const counts = countGroupsByStatus(allGroups, now);

  // Filter changes shrink the visible row count without re-mounting the
  // scroll container, so the virtualizer's total height drops while
  // scrollTop holds its old value — leaving blank space below the rows
  // until the user scrolls. Snap back to the top on every filter change.
  useEffect(() => {
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [statusFilter, search]);

  const isLoading = !!primaryQueue && groupsQuery.isLoading;
  const hasGroupsToShow = !isLoading && filteredGroups.length > 0;

  const groupDetail = useOpsOverlay("group");
  const openGroup = readOverlayParts(groupDetail.value, 2);
  // One config fetch serves every row's Grafana links; the pure builders in
  // @langwatch/observability/grafana-links turn it into per-group hrefs client-side.
  const grafanaQuery = api.ops.getGrafanaLinkConfig.useQuery(undefined, {
    staleTime: 10 * 60 * 1000,
  });
  const grafana = grafanaQuery.data ?? null;

  const actions = useGroupActions();
  const {
    setDrainTarget,
    setDrainTenantTarget,
    unblockMutation,
    setDlqTarget,
    copyGroupId,
    pauseTenantMutation,
    unpauseTenantMutation,
  } = actions;

  // Tenant-scoped controls, shown when the search box holds one id: a project's or an
  // organization's. Reuses the search input the operator was already typing in.
  const tenantScope = tenantScopeOf(search);

  const pausedTenantsQuery = api.ops.listPausedTenants.useQuery(
    { queueName: primaryQueue ?? "" },
    { enabled: !!primaryQueue },
  );
  const isTenantPaused = !!(tenantScope && pausedTenantsQuery.data?.includes(tenantScope));

  const statusButtons: {
    value: StatusFilter;
    label: string;
    count: number;
    color: string;
  }[] = [
    { value: "all", label: "All", count: counts.all, color: "gray" },
    { value: "ok", label: "OK", count: counts.ok, color: "green" },
    { value: "blocked", label: "Blocked", count: counts.blocked, color: "red" },
    {
      value: "retrying",
      label: "Retrying",
      count: counts.retrying,
      color: "orange",
    },
    { value: "stale", label: "Stale", count: counts.stale, color: "orange" },
    { value: "active", label: "Active", count: counts.active, color: "blue" },
  ];

  return (
    <>
      <Card padding="none">
        {/* Paused-tenants banner: always visible when at least one tenant is paused so
              operators don't accidentally assume a tenant's silence means it's healthy. */}
        {hasAccess && primaryQueue && (
          <PausedTenantsBanner
            tenants={pausedTenantsQuery.data ?? []}
            unpausingTenantId={
              unpauseTenantMutation.isPending
                ? unpauseTenantMutation.variables?.tenantId
                : undefined
            }
            onUnpause={(tenantId) =>
              unpauseTenantMutation.mutate({ queueName: primaryQueue, tenantId })
            }
          />
        )}

        <GroupsFilterBar
          actions={hasAccess ? <ReapStrandedGroupsAction /> : undefined}
          showFilters={allGroups.length > 0}
          statusButtons={statusButtons}
          statusFilter={statusFilter}
          onStatusFilter={setStatusFilter}
          search={search}
          onSearch={setSearch}
        />

        {/* Tenant-scoped action bar: visible when the operator searches for an
              exact tenant id (e.g. project_W_7kPya...). Lets them pause/unpause
              ALL processing for that tenant or bulk-drain every group. Added
              post-2026-05-11 incident — clicking 500K Drain buttons by hand
              was the actual blocker that day. */}
        {hasAccess && tenantScope && primaryQueue && (
          <TenantActionBar
            tenantId={tenantScope}
            isPaused={isTenantPaused}
            pausing={pauseTenantMutation.isPending}
            unpausing={unpauseTenantMutation.isPending}
            onPause={() => {
              unpauseTenantMutation.reset();
              pauseTenantMutation.mutate({ queueName: primaryQueue, tenantId: tenantScope });
            }}
            onUnpause={() => {
              pauseTenantMutation.reset();
              unpauseTenantMutation.mutate({ queueName: primaryQueue, tenantId: tenantScope });
            }}
            onDrain={() => setDrainTenantTarget(tenantScope)}
          />
        )}

        {!hasGroupsToShow && (
          <GroupsPlaceholder isLoading={isLoading} anyGroups={allGroups.length > 0} />
        )}
        {hasGroupsToShow && (
          <Box
            as="section"
            ref={scrollContainerRef}
            aria-label="Queue groups"
            tabIndex={0}
            maxHeight={`${GROUPS_VIEWPORT_HEIGHT}px`}
            overflowY="auto"
          >
            <ListTable
              density="compact"
              variant="embedded"
              scroll="external"
              stickyHeader
              rowHeight={GROUPS_ROW_HEIGHT}
              aria-rowcount={filteredGroups.length + 1}
            >
              <ListTable.Header>
                <ListTable.Row aria-rowindex={1}>
                  <ListTable.ColumnHeader>Group ID</ListTable.ColumnHeader>
                  <ListTable.ColumnHeader width="140px">Pipeline</ListTable.ColumnHeader>
                  <ListTable.ColumnHeader align="end" width="60px">
                    Pending
                  </ListTable.ColumnHeader>
                  <ListTable.ColumnHeader align="end" width="65px">
                    Attempts
                  </ListTable.ColumnHeader>
                  <ListTable.ColumnHeader width="80px">Next run</ListTable.ColumnHeader>
                  <ListTable.ColumnHeader width="85px">Oldest wait</ListTable.ColumnHeader>
                  <ListTable.ColumnHeader width="70px">Status</ListTable.ColumnHeader>
                  {hasAccess && <ListTable.ActionHeader />}
                </ListTable.Row>
              </ListTable.Header>
              <ListTable.Body>
                <VirtualizedTableRows
                  count={filteredGroups.length}
                  rowHeight={GROUPS_ROW_HEIGHT}
                  columnCount={hasAccess ? 8 : 7}
                  scrollContainerRef={scrollContainerRef}
                  getItemKey={(i) => {
                    const g = filteredGroups[i]!;
                    return `${g.queueName}:${g.groupId}`;
                  }}
                  renderRow={(i) => (
                    <GroupRow
                      group={filteredGroups[i]!}
                      rowIndex={i + 2}
                      now={now}
                      hasAccess={hasAccess}
                      grafana={grafana}
                      onOpen={(group) => groupDetail.open(`${group.queueName}|${group.groupId}`)}
                      onRetry={(group) =>
                        unblockMutation.mutate({
                          queueName: group.queueName,
                          groupId: group.groupId,
                        })
                      }
                      onCopy={(group) => copyGroupId(group.groupId)}
                      onMoveToDlq={(group) =>
                        setDlqTarget({ queueName: group.queueName, groupId: group.groupId })
                      }
                      onDrain={(group) =>
                        setDrainTarget({ queueName: group.queueName, groupId: group.groupId })
                      }
                    />
                  )}
                />
              </ListTable.Body>
            </ListTable>
          </Box>
        )}
        <GroupsCapNotice loaded={allGroups.length} total={groupsQuery.data?.total} />
      </Card>

      <GroupConfirmDialogs actions={actions} primaryQueue={primaryQueue} />

      {/* The group's own address, rendered by the table that opened it: the
          application drawer registry is a composition this package may not
          carry, and the URL is the only part of it the operator uses. */}
      {openGroup && (
        <GroupDetailDrawer
          queueName={openGroup[0]}
          groupId={openGroup[1]}
          onClose={groupDetail.close}
        />
      )}
    </>
  );
}

/** The query loads one page of 200; say so when the queue holds more, never guess how many. */
function GroupsCapNotice({ loaded, total }: { loaded: number; total: number | undefined }) {
  if (total === void 0 || total <= loaded) return null;
  return (
    <Text
      as="output"
      display="block"
      textStyle="xs"
      color="fg.muted"
      paddingX={4}
      paddingY={2}
      borderTop="1px solid"
      borderTopColor="border"
    >
      Showing the first {loaded} of {total} groups. Search and the status filters cover these{" "}
      {loaded} only.
    </Text>
  );
}

/** Always shown while a tenant is paused, so silence is never read as health. */
function PausedTenantsBanner({
  tenants,
  unpausingTenantId,
  onUnpause,
}: {
  tenants: string[];
  unpausingTenantId: string | undefined;
  onUnpause: (tenantId: string) => void;
}) {
  if (tenants.length === 0) return null;

  return (
    <HStack
      paddingX={4}
      paddingY={2}
      borderBottom="1px solid"
      borderBottomColor="border"
      bg="yellow.subtle"
      gap={2}
      flexWrap="wrap"
    >
      <Text textStyle="xs" fontWeight="medium">
        Paused tenants:
      </Text>
      {tenants.map((tid) => (
        <HStack key={tid} gap={1}>
          <Badge size="xs" colorPalette="yellow" variant="solid">
            {tid}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            colorPalette="green"
            onClick={() => onUnpause(tid)}
            loading={unpausingTenantId === tid}
          >
            Unpause
          </Button>
        </HStack>
      ))}
    </HStack>
  );
}

/** Pause, unpause or drain every group of the one tenant the search names. */
function TenantActionBar({
  tenantId,
  isPaused,
  pausing,
  unpausing,
  onPause,
  onUnpause,
  onDrain,
}: {
  tenantId: string;
  isPaused: boolean;
  pausing: boolean;
  unpausing: boolean;
  onPause: () => void;
  onUnpause: () => void;
  onDrain: () => void;
}) {
  return (
    <HStack
      paddingX={4}
      paddingY={2}
      borderBottom="1px solid"
      borderBottomColor="border"
      gap={2}
      flexWrap="wrap"
      bg="bg.subtle"
    >
      <Text textStyle="xs" fontWeight="medium">
        Tenant actions:
      </Text>
      <Badge size="xs" variant="subtle">
        {tenantId}
      </Badge>
      {isPaused ? (
        <Button
          size="sm"
          variant="outline"
          colorPalette="green"
          onClick={onUnpause}
          loading={unpausing}
        >
          Unpause tenant
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          colorPalette="yellow"
          onClick={onPause}
          loading={pausing}
        >
          Pause tenant
        </Button>
      )}
      <Button size="sm" variant="outline" colorPalette="red" onClick={onDrain}>
        Drain all tenant groups
      </Button>
    </HStack>
  );
}

type QueuedGroup = GroupInfo & { queueName: string };

/** One group's row: its load, retry state and, for an operator, its actions. */
function GroupRow({
  group,
  rowIndex,
  now,
  hasAccess,
  grafana,
  onOpen,
  onRetry,
  onCopy,
  onMoveToDlq,
  onDrain,
}: {
  group: QueuedGroup;
  /** Header-inclusive, 1-based position in the virtualised table. */
  rowIndex: number;
  now: number;
  hasAccess: boolean;
  grafana: GrafanaDeepLinkConfig | null;
  onOpen: (group: QueuedGroup) => void;
  onRetry: (group: QueuedGroup) => void;
  onCopy: (group: QueuedGroup) => void;
  onMoveToDlq: (group: QueuedGroup) => void;
  onDrain: (group: QueuedGroup) => void;
}) {
  const c = classifyGroup(group, now);
  const overdue = !group.isBlocked && isOverdue(group.oldestJobMs);
  const tone = groupTone(c);

  return (
    <ListTable.Row
      key={`${group.queueName}:${group.groupId}`}
      aria-rowindex={rowIndex}
      tone={tone}
      onActivate={() => onOpen(group)}
    >
      <ListTable.Cell>
        <ListTable.RowAction label={`Open group ${group.groupId}`} onActivate={() => onOpen(group)}>
          <InlineCode variant="neutral">{group.groupId}</InlineCode>
        </ListTable.RowAction>
      </ListTable.Cell>
      <ListTable.Cell>
        <Text textStyle="xs" color="fg.muted" truncate>
          {group.pipelineName ?? "—"}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell align="end">
        <Text textStyle="caption" fontVariantNumeric="tabular-nums">
          {group.pendingJobs}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell align="end">
        <Text
          textStyle="caption"
          fontVariantNumeric="tabular-nums"
          color={c.attempt > 0 ? "orange.fg" : "fg.muted"}
        >
          {c.attempt > 0 ? c.attempt : "—"}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell>
        <Text textStyle="xs" color={c.state === "retrying" ? "orange.fg" : "fg.muted"}>
          {describeNextRun(c, now)}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell>
        <Text
          textStyle="xs"
          color={overdue ? "orange.fg" : "fg.muted"}
          fontWeight={overdue ? "medium" : undefined}
        >
          {formatTimeAgo(group.oldestJobMs)}
          {overdue ? " ⚠" : ""}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell title={c.isFailing ? (group.errorMessage ?? undefined) : undefined}>
        <GroupStateBadge c={c} />
      </ListTable.Cell>
      {hasAccess && (
        <ListTable.ActionCell>
          <Menu.Root>
            <Menu.Trigger asChild>
              <Button size="sm" variant="ghost" aria-label={`Actions for ${group.groupId}`}>
                <MoreVerticalIcon size={14} />
              </Button>
            </Menu.Trigger>
            <Menu.Content>
              {(c.state === "blocked" || c.state === "stale") && (
                <Menu.Item
                  value="retry"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRetry(group);
                  }}
                >
                  Retry now
                </Menu.Item>
              )}
              <Menu.Item
                value="copy-id"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopy(group);
                }}
              >
                Copy group ID
              </Menu.Item>
              {grafana && (
                <Menu.Item value="grafana-traces" asChild>
                  <a
                    href={grafanaGroupTracesUrl(group.groupId, grafana) ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    View traces in Grafana
                  </a>
                </Menu.Item>
              )}
              {grafana && (
                <Menu.Item value="grafana-logs" asChild>
                  <a
                    href={grafanaGroupLogsUrl(group.groupId, grafana) ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                  >
                    View logs in Grafana
                  </a>
                </Menu.Item>
              )}
              <Menu.Item
                value="move-to-dlq"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveToDlq(group);
                }}
              >
                Move to dead-letter queue
              </Menu.Item>
              <Menu.Item
                value="drain"
                color="fg.error"
                onClick={(e) => {
                  e.stopPropagation();
                  onDrain(group);
                }}
              >
                Drain
              </Menu.Item>
            </Menu.Content>
          </Menu.Root>
        </ListTable.ActionCell>
      )}
    </ListTable.Row>
  );
}

/** The operator's group and tenant actions, each toasting its own outcome. */
function useGroupActions() {
  const toaster = useOpsToaster();
  const showErrorToast = useShowErrorToast();
  const utils = api.useUtils();

  const [drainTarget, setDrainTarget] = useState<{
    queueName: string;
    groupId: string;
  } | null>(null);
  const [drainTenantTarget, setDrainTenantTarget] = useState<string | null>(null);
  const drainGroupMutation = api.ops.drainGroup.useMutation({
    onSuccess: (data) => {
      toaster.create({
        title: `Drained, removed ${data.jobsRemoved} jobs`,
        type: "success",
      });
      setDrainTarget(null);
      void utils.ops.invalidate();
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't drain the group" }),
  });
  const unblockMutation = api.ops.unblockGroup.useMutation({
    onSuccess: () => {
      toaster.create({ title: "Group unblocked", type: "success" });
      void utils.ops.invalidate();
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't unblock the group" }),
  });
  const [dlqTarget, setDlqTarget] = useState<{
    queueName: string;
    groupId: string;
  } | null>(null);
  const moveToDlqMutation = api.ops.moveToDlq.useMutation({
    onSuccess: (data) => {
      toaster.create({
        title: `Moved ${data.jobsMoved} jobs to the dead-letter queue`,
        type: "success",
      });
      setDlqTarget(null);
      void utils.ops.invalidate();
    },
    onError: (error) =>
      showErrorToast({
        error,
        fallbackTitle: "Couldn't move the group to the dead-letter queue",
      }),
  });
  const copyGroupId = (groupId: string) => {
    navigator.clipboard
      .writeText(groupId)
      .then(() => toaster.create({ title: "Group ID copied", type: "success" }))
      .catch(() => toaster.create({ title: "Couldn't copy the group ID", type: "error" }));
  };

  const pauseTenantMutation = api.ops.pauseTenant.useMutation({
    onSuccess: (_, vars) => {
      toaster.create({
        title: `Paused tenant ${vars.tenantId}`,
        type: "success",
      });
      void utils.ops.invalidate();
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't pause the tenant" }),
  });
  const unpauseTenantMutation = api.ops.unpauseTenant.useMutation({
    onSuccess: (_, vars) => {
      toaster.create({
        title: `Unpaused tenant ${vars.tenantId}`,
        type: "success",
      });
      void utils.ops.invalidate();
    },
    onError: (error) => showErrorToast({ error, fallbackTitle: "Couldn't unpause the tenant" }),
  });
  const drainTenantMutation = api.ops.drainTenant.useMutation({
    onSuccess: (data, vars) => {
      toaster.create({
        title: `Drained ${data.groupsDrained} groups (${data.jobsDrained} jobs) for ${vars.tenantId}`,
        type: "success",
      });
      setDrainTenantTarget(null);
      void utils.ops.invalidate();
    },
    onError: (error) => {
      showErrorToast({
        error,
        fallbackTitle: "Couldn't drain the tenant's groups",
      });
      setDrainTenantTarget(null);
    },
  });

  return {
    drainTarget,
    setDrainTarget,
    drainTenantTarget,
    setDrainTenantTarget,
    drainGroupMutation,
    unblockMutation,
    dlqTarget,
    setDlqTarget,
    moveToDlqMutation,
    copyGroupId,
    pauseTenantMutation,
    unpauseTenantMutation,
    drainTenantMutation,
  };
}

type StatusButton = { value: StatusFilter; label: string; count: number; color: string };

/** The groups heading with its status filters and search. */
function GroupsFilterBar({
  actions,
  showFilters,
  statusButtons,
  statusFilter,
  onStatusFilter,
  search,
  onSearch,
}: {
  actions?: ReactNode;
  /** The status filters; the search stays, since an idle tenant can be paused too. */
  showFilters: boolean;
  statusButtons: StatusButton[];
  statusFilter: StatusFilter;
  onStatusFilter: (filter: StatusFilter) => void;
  search: string;
  onSearch: (search: string) => void;
}) {
  return (
    <HStack
      paddingX={4}
      paddingY={2.5}
      borderBottom="1px solid"
      borderBottomColor="border"
      gap={2}
      flexWrap="wrap"
    >
      <Text textStyle="sm" fontWeight="medium">
        Groups
      </Text>
      <Spacer />
      {actions}
      {showFilters && (
        <HStack gap={1}>
          {statusButtons.map((btn) => (
            <Button
              key={btn.value}
              size="sm"
              variant={statusFilter === btn.value ? "solid" : "ghost"}
              colorPalette={btn.color}
              onClick={() => onStatusFilter(btn.value)}
            >
              {btn.label} {btn.count > 0 ? `(${btn.count})` : ""}
            </Button>
          ))}
        </HStack>
      )}
      <Box position="relative" width="200px">
        <Box position="absolute" left={2.5} top="50%" transform="translateY(-50%)" zIndex={1}>
          <Search size={11} color="var(--chakra-colors-fg-muted)" />
        </Box>
        <Input
          size="sm"
          aria-label="Search groups, or an id to pause"
          placeholder="Search..."
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          paddingLeft={7}
        />
      </Box>
    </HStack>
  );
}

/** The three confirmations that stand before a destructive group or tenant action. */
function GroupConfirmDialogs({
  actions,
  primaryQueue,
}: {
  actions: ReturnType<typeof useGroupActions>;
  primaryQueue: string | undefined;
}) {
  const {
    drainTarget,
    setDrainTarget,
    drainGroupMutation,
    dlqTarget,
    setDlqTarget,
    moveToDlqMutation,
    drainTenantTarget,
    setDrainTenantTarget,
    drainTenantMutation,
  } = actions;

  return (
    <>
      <ConfirmDialog
        open={!!drainTarget}
        onClose={() => setDrainTarget(null)}
        onConfirm={() => {
          if (drainTarget) drainGroupMutation.mutate(drainTarget);
        }}
        title="Drain Group"
        description={`Permanently remove all jobs from "${drainTarget?.groupId}". Cannot be undone.`}
        loading={drainGroupMutation.isPending}
      />

      <ConfirmDialog
        open={!!dlqTarget}
        onClose={() => setDlqTarget(null)}
        onConfirm={() => {
          if (dlqTarget) moveToDlqMutation.mutate(dlqTarget);
        }}
        title="Move Group to Dead-Letter Queue"
        description={`Move all jobs from "${dlqTarget?.groupId}" to the dead-letter queue. They stop processing until replayed from the Dead Letter Queue card.`}
        loading={moveToDlqMutation.isPending}
      />

      <ConfirmDialog
        open={!!drainTenantTarget}
        onClose={() => setDrainTenantTarget(null)}
        onConfirm={() => {
          if (drainTenantTarget && primaryQueue) {
            drainTenantMutation.mutate({
              queueName: primaryQueue,
              tenantId: drainTenantTarget,
            });
          }
        }}
        title="Drain all tenant groups"
        description={`Permanently remove ALL pending groups for tenant "${drainTenantTarget}" across every pipeline. Cannot be undone. The event log in ClickHouse is preserved; you can replay later if needed.`}
        loading={drainTenantMutation.isPending}
      />
    </>
  );
}
