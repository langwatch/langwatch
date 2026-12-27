import { Card } from "@langwatch/design-system/card";
import { FilterChips } from "@langwatch/design-system/filter-chips";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { LoadMore } from "@langwatch/design-system/load-more";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Badge,
  Button,
  createListCollection,
  HStack,
  Input,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Select } from "@langwatch/design-system/select";
import { Tooltip as UITooltip } from "@langwatch/design-system/tooltip";
import { isUnpricedRateVersion, ONLINE_EVALUATION_SPEND_LABEL } from "@langwatch/gateway-contract";
import { toEpochMs } from "@langwatch/time";
import { ReceiptText, X } from "lucide-react";
import { useEffect, useState } from "react";

import { api, type RouterOutputs } from "../../../behavior/gateway-api.ts";
import { useOrganizationTeamProject } from "../../../behavior/gateway-session.ts";
import { useRollingWindow } from "../../../behavior/use-rolling-window.ts";
import { keepPreviousData } from "../../../model/keep-previous-data.ts";
import { spendKeyLabel } from "../../../model/spend-key-label.ts";
import { Link } from "../../../ui/elements/gateway-link.tsx";
import AiGatewayLayout from "../../../ui/sections/gateway-layout.tsx";
import { ListSkeleton } from "../../elements/list-skeleton.tsx";

const PRESETS: { label: string; days: number }[] = [
  { label: "Last 24h", days: 1 },
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
];

const RANGE_CHIPS = PRESETS.map((p) => ({ value: String(p.days), label: p.label }));

type SpendEventsPage = RouterOutputs["gatewaySpendEvents"]["list"];
type SpendRow = SpendEventsPage["rows"][number];
type Cursor = NonNullable<SpendEventsPage["nextCursor"]>;
type StatusFilter = "all" | "confirmed" | "failed" | "admitted" | "settled";

const statusCollection = createListCollection({
  items: [
    { label: "All statuses", value: "all" },
    { label: "Confirmed", value: "confirmed" },
    { label: "Failed", value: "failed" },
    { label: "Admitted", value: "admitted" },
    { label: "Usage not reported", value: "settled" },
  ],
});

type SourceFilter = "all" | "online_evaluations";

const sourceCollection = createListCollection({
  items: [
    { label: "All spend", value: "all" },
    { label: "Online evaluations", value: "online_evaluations" },
  ],
});

function tokensSummary(row: SpendRow) {
  const parts = [`${row.tokensInput} in`, `${row.tokensOutput} out`];
  if (row.tokensCacheRead > 0) parts.push(`${row.tokensCacheRead} cr`);
  if (row.tokensCacheWrite > 0) parts.push(`${row.tokensCacheWrite} cw`);
  if (row.tokensReasoning > 0) parts.push(`${row.tokensReasoning} rsn`);
  return parts.join(" / ");
}

const COST_NOT_REPORTED = "No usage was reported for this request, so its cost is not known.";
const COST_NOT_PRICED = "Usage was reported, but there is no price for this model.";

/** Why the row has no cost to show, or nothing when its cost is known. */
function unknownCostReason(row: SpendRow) {
  if (row.status === "settled") return COST_NOT_REPORTED;
  if (row.status === "confirmed" && isUnpricedRateVersion(row.rateVersion)) return COST_NOT_PRICED;
  return undefined;
}

function SpendCost({ row }: { row: SpendRow }) {
  const reason = unknownCostReason(row);
  if (!reason) return formatCost(row.costUsd);
  return (
    <UITooltip content={reason}>
      <Text as="span" color="fg.muted">
        Not known
      </Text>
    </UITooltip>
  );
}

function SpendTokens({ row }: { row: SpendRow }) {
  if (row.status === "settled") {
    return (
      <Text fontSize="xs" color="fg.muted">
        Not reported
      </Text>
    );
  }
  return (
    <UITooltip
      content={`${tokensSummary(row)} · input / output / cache read / cache write / reasoning`}
    >
      <Text fontSize="xs" truncate>
        {tokensSummary(row)}
      </Text>
    </UITooltip>
  );
}

function formatCost(costUsd: string) {
  const n = Number(costUsd);
  if (!Number.isFinite(n)) return costUsd;
  return `$${n.toFixed(n >= 0.01 ? 4 : 6)}`;
}

/** A filter setter that starts the ledger over from a fresh first page. */
function resetsPaging<T>(set: (value: T) => void, reset: () => void) {
  return (value: T) => {
    set(value);
    reset();
  };
}

/** The window the presets pick, as the epoch milliseconds the query takes. */
function useWindowMs(days: number) {
  const { fromIso, toIso } = useRollingWindow(days);
  const fromMs = toEpochMs(fromIso);
  const toMs = toEpochMs(toIso);
  return { fromMs, toMs };
}

/**
 * Keyset paging that accumulates: every loaded page is appended, and a page
 * loaded without a cursor is a first page that replaces what came before.
 */
function useLedgerPaging() {
  const [pages, setPages] = useState<SpendRow[][]>([]);
  const [cursor, setCursor] = useState<Cursor | undefined>(undefined);

  const reset = () => {
    setPages([]);
    setCursor(undefined);
  };

  const append = (page: SpendEventsPage) => {
    setPages((prev) => (cursor === undefined ? [page.rows] : [...prev, page.rows]));
  };

  return { pages, cursor, setCursor, reset, append };
}

/**
 * The ledger's filters and the page they select. Changing any filter resets
 * paging, so the next result is a fresh first page rather than an append.
 */
function useBillingEventsLedger(projectId: string) {
  const [days, setDays] = useState<number>(7);
  const [virtualKeyFilter, setVirtualKeyFilter] = useState("");
  const [endUserFilter, setEndUserFilter] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const paging = useLedgerPaging();
  const { fromMs, toMs } = useWindowMs(days);

  const query = api.gatewaySpendEvents.list.useQuery(
    {
      projectId,
      fromMs,
      toMs,
      filters: {
        virtualKeyIds: virtualKeyFilter ? [virtualKeyFilter] : undefined,
        endUserIds: endUserFilter ? [endUserFilter] : undefined,
        models: modelFilter ? [modelFilter] : undefined,
        status: statusFilter === "all" ? undefined : statusFilter,
        labels: sourceFilter === "all" ? undefined : [ONLINE_EVALUATION_SPEND_LABEL],
      },
      cursor: paging.cursor,
      limit: 50,
    },
    {
      enabled: !!projectId,
      placeholderData: keepPreviousData,
    },
  );

  // Append per fetch, keyed on `dataUpdatedAt` so a cursor page that happens
  // to equal the previous one (identity held by structural sharing) still
  // lands exactly once per response.
  const { data: pageData, dataUpdatedAt } = query;
  useEffect(() => {
    if (dataUpdatedAt === 0 || !pageData) return;
    paging.append(pageData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt]);

  const rows = (() => {
    if (paging.pages.length === 0) return query.data?.rows ?? [];
    return paging.pages.flat();
  })();

  return {
    days,
    setDays: resetsPaging(setDays, paging.reset),
    virtualKey: virtualKeyFilter,
    setVirtualKey: resetsPaging(setVirtualKeyFilter, paging.reset),
    endUser: endUserFilter,
    setEndUser: resetsPaging(setEndUserFilter, paging.reset),
    model: modelFilter,
    setModel: resetsPaging(setModelFilter, paging.reset),
    status: statusFilter,
    setStatus: resetsPaging(setStatusFilter, paging.reset),
    source: sourceFilter,
    setSource: resetsPaging(setSourceFilter, paging.reset),
    query,
    rows,
    names: query.data?.virtualKeyNames ?? {},
    hasMore: query.data?.nextCursor != null,
    loadMore: () => paging.setCursor(query.data?.nextCursor ?? undefined),
  };
}

type Ledger = ReturnType<typeof useBillingEventsLedger>;

/** One text filter, with the button that clears it. */
function FilterInput({
  value,
  onChange,
  placeholder,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  testId: string;
}) {
  return (
    <HStack gap={1} flex="1 1 160px" minWidth={0}>
      <Input
        size="sm"
        width="full"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        data-testid={testId}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Clear ${placeholder}`}
          onClick={() => onChange("")}
        >
          <X size={12} />
        </Button>
      )}
    </HStack>
  );
}

function BillingEventFilters({ ledger }: { ledger: Ledger }) {
  return (
    <HStack gap={2} flexWrap="wrap" width="full">
      <FilterInput
        value={ledger.virtualKey}
        onChange={ledger.setVirtualKey}
        placeholder="Virtual key id"
        testId="filter-virtual-key"
      />
      <FilterInput
        value={ledger.endUser}
        onChange={ledger.setEndUser}
        placeholder="End user id"
        testId="filter-end-user"
      />
      <FilterInput
        value={ledger.model}
        onChange={ledger.setModel}
        placeholder="Model"
        testId="filter-model"
      />
      <Select.Root
        collection={sourceCollection}
        size="sm"
        width={{ base: "full", sm: "180px" }}
        value={[ledger.source]}
        onValueChange={({ value }) => ledger.setSource((value[0] as SourceFilter) ?? "all")}
        data-testid="filter-source"
      >
        <Select.Trigger>
          <Select.ValueText />
        </Select.Trigger>
        <Select.Content>
          {sourceCollection.items.map((item) => (
            <Select.Item key={item.value} item={item}>
              {item.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
      <Select.Root
        collection={statusCollection}
        size="sm"
        width={{ base: "full", sm: "160px" }}
        value={[ledger.status]}
        onValueChange={({ value }) => ledger.setStatus((value[0] as StatusFilter) ?? "all")}
        data-testid="filter-status"
      >
        <Select.Trigger>
          <Select.ValueText />
        </Select.Trigger>
        <Select.Content>
          {statusCollection.items.map((item) => (
            <Select.Item key={item.value} item={item}>
              {item.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </HStack>
  );
}

function NoBillingEventsState() {
  return (
    <NoDataInfoBlock
      title="No billing events"
      description="Every gateway request lands here, budget or no budget."
      icon={<ReceiptText />}
    />
  );
}

/** The row's billing status, with the reason behind the ones that need one. */
function SpendStatusBadge({ row }: { row: SpendRow }) {
  if (row.status === "confirmed") {
    return (
      <Badge size="sm" colorPalette="green">
        confirmed
      </Badge>
    );
  }
  if (row.status === "failed") {
    return (
      <UITooltip content={row.errorClass || `HTTP ${row.httpStatus}`}>
        <Badge size="sm" colorPalette="red">
          failed
        </Badge>
      </UITooltip>
    );
  }
  if (row.status === "settled") {
    return (
      <UITooltip content={COST_NOT_REPORTED}>
        <Badge size="sm" colorPalette="yellow">
          cost not known
        </Badge>
      </UITooltip>
    );
  }
  return (
    <Badge size="sm" colorPalette="gray">
      admitted
    </Badge>
  );
}

/** One gateway request as billing sees it, newest first in the ledger. */
function BillingEventRow({
  row,
  virtualKeyName,
  projectSlug,
}: {
  row: SpendRow;
  virtualKeyName: string | undefined;
  projectSlug: string | undefined;
}) {
  return (
    <ListTable.Row>
      <ListTable.Cell nowrap>
        <FormattedDate value={row.occurredAt} display="auto" seconds={false} />
      </ListTable.Cell>
      <ListTable.Cell>
        {row.traceId && projectSlug ? (
          <Link href={`/${projectSlug}/traces/${row.traceId}`} fontFamily="mono" fontSize="xs">
            {row.gatewayRequestId.slice(0, 12)}
          </Link>
        ) : (
          <Text fontFamily="mono" fontSize="xs">
            {row.gatewayRequestId.slice(0, 12)}
          </Text>
        )}
      </ListTable.Cell>
      <ListTable.Cell>
        <Text truncate title={spendKeyLabel({ row, virtualKeyName })}>
          {spendKeyLabel({ row, virtualKeyName })}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell>
        <Text truncate title={row.endUserId || ""}>
          {row.endUserId || "—"}
        </Text>
      </ListTable.Cell>
      <ListTable.Cell>
        <VStack align="start" gap={1} minWidth={0}>
          <Text fontSize="sm" truncate maxWidth="full" title={row.model}>
            {row.model}
          </Text>
          {row.providerKey && (
            <Badge size="sm" colorPalette="gray" maxWidth="full" title={row.providerKey}>
              {row.providerKey}
            </Badge>
          )}
        </VStack>
      </ListTable.Cell>
      <ListTable.Cell nowrap>
        <SpendTokens row={row} />
      </ListTable.Cell>
      <ListTable.Cell align="end" nowrap>
        <SpendCost row={row} />
      </ListTable.Cell>
      <ListTable.Cell nowrap>
        <SpendStatusBadge row={row} />
      </ListTable.Cell>
    </ListTable.Row>
  );
}

function BillingEventsTable({
  rows,
  names,
  projectSlug,
}: {
  rows: SpendRow[];
  names: SpendEventsPage["virtualKeyNames"];
  projectSlug: string | undefined;
}) {
  return (
    <Card variant="showcase" padding="none">
      <ListTable
        variant="embedded"
        scroll="x"
        scrollLabel="Billing events table"
        minWidth="960px"
        tableLayout="fixed"
        density="compact"
        data-testid="billing-events-table"
      >
        <ListTable.Header>
          <ListTable.Row>
            <ListTable.ColumnHeader width="100px">Time</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="110px">Request</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="120px">Virtual key</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="110px">End user</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="180px">Model</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="110px">Tokens</ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="105px" align="end">
              Cost
            </ListTable.ColumnHeader>
            <ListTable.ColumnHeader width="125px">Status</ListTable.ColumnHeader>
          </ListTable.Row>
        </ListTable.Header>
        <ListTable.Body>
          {rows.map((row) => (
            <BillingEventRow
              key={row.gatewayRequestId}
              row={row}
              virtualKeyName={names[row.virtualKeyId]}
              projectSlug={projectSlug}
            />
          ))}
        </ListTable.Body>
      </ListTable>
    </Card>
  );
}

/**
 * The billing events ledger: the per-request `gateway_spend_events` table,
 * newest-first with keyset load-more. Each row: token classes, rated cost,
 * attribution and status, with a drill-through to the trace behind it.
 */
function BillingEventsPage() {
  const { project } = useOrganizationTeamProject();
  const ledger = useBillingEventsLedger(project?.id ?? "");

  return (
    <AiGatewayLayout>
      <PageLayout.Header>
        <PageLayout.Heading>Billing events</PageLayout.Heading>
      </PageLayout.Header>

      <PageLayout.Container>
        <VStack gap={6} width="full" align="stretch">
          <HStack gap={4} flexWrap="wrap" justify="space-between">
            <FilterChips
              groupLabel="Time range"
              value={String(ledger.days)}
              items={RANGE_CHIPS}
              onChange={(next) => ledger.setDays(Number(next))}
            />
            <BillingEventFilters ledger={ledger} />
          </HStack>

          {ledger.query.isLoading && <ListSkeleton />}

          {ledger.query.data?.clickHouseDisabled && (
            <NoDataInfoBlock
              title="Billing events are off"
              description="Billing events need ClickHouse, which is not enabled on this deployment."
              icon={<ReceiptText />}
            />
          )}

          {!ledger.query.isLoading &&
            ledger.rows.length === 0 &&
            !ledger.query.data?.clickHouseDisabled && <NoBillingEventsState />}

          {ledger.rows.length > 0 && (
            <BillingEventsTable
              rows={ledger.rows}
              names={ledger.names}
              projectSlug={project?.slug}
            />
          )}

          <LoadMore
            hasMore={ledger.hasMore}
            loading={ledger.query.isFetching}
            onLoadMore={ledger.loadMore}
            data-testid="billing-events-load-more"
          />
        </VStack>
      </PageLayout.Container>
    </AiGatewayLayout>
  );
}

export default BillingEventsPage;
