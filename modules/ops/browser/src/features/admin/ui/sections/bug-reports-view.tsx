import { Drawer } from "@langwatch/design-system/drawer";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import {
  Badge,
  Box,
  Button,
  HStack,
  SimpleGrid,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { TimeInput } from "@langwatch/time";
import { Copy, Download, Inbox } from "lucide-react";
import { useEffect, useState } from "react";
import { useDebounce } from "use-debounce";

import { api } from "../../../../behavior/ops-api.ts";
import { useOpsToaster } from "../../../../behavior/ops-feedback.ts";
import { useOpsRouter as useRouter } from "../../../../behavior/ops-router.ts";
import { AdminDate, EmptyCell, formatDateTime } from "../elements/admin-cells.tsx";
import { AdminTable } from "./admin-table-shell.tsx";
const PAGE_SIZE = 25;

const kindLabel: Record<string, string> = {
  summary: "Summary",
  full_session: "Full session",
};

/** Why intake screening held a report back from Slack, in the words an admin reads. */
const screeningReasonLabel: Record<string, string> = {
  caller_daily_volume: "Many reports from this caller today",
  repeated_shape: "Same title or summary from several callers",
  slack_markup: "Slack links or mentions in the text",
  staff_instruction: "Instructions aimed at staff or agents",
  call_to_action: "Asks the reader to click or hand over credentials",
  foreign_link: "Links to unknown sites",
  no_linked_project: "No linked project",
};

function SuspiciousBadge({ verdict }: { verdict: string | null }) {
  if (verdict !== "suspicious") return null;
  return (
    <Badge colorPalette="red" flexShrink={0}>
      Suspicious
    </Badge>
  );
}

/**
 * The global inbox of issue reports sent by customers' coding agents through
 * `langwatch report` and the MCP report tool. Read-only: the value is reading
 * what agents struggled with, transcript included.
 */
export default function BugReportsView() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [debouncedSearch] = useDebounce(search, 300);
  const [page, setPage] = useState(1);
  const openReportId = typeof router.query.report === "string" ? router.query.report : null;

  const list = api.bugReports.getAll.useQuery({
    page: page - 1,
    pageSize: PAGE_SIZE,
    search: debouncedSearch.trim() || undefined,
  });

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const setOpenReport = (reportId: string | null) => {
    const query = { ...router.query } as Record<string, unknown>;
    if (reportId) {
      query.report = reportId;
    } else {
      delete query.report;
    }
    router.replace({ query }, { shallow: true });
  };

  return (
    <>
      <AdminTable
        title="Bug reports"
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search title, summary, agent, contact, project"
        isLoading={list.isLoading}
        isFetching={list.isFetching}
        error={list.error as Error | null}
        pagination={{
          page,
          perPage: PAGE_SIZE,
          total: list.data?.total ?? 0,
          onPageChange: setPage,
        }}
      >
        <BugReportsTable reports={list.data?.reports} onOpen={setOpenReport} />
      </AdminTable>

      <BugReportDrawer reportId={openReportId} onClose={() => setOpenReport(null)} />
    </>
  );
}

interface BugReportRow {
  id: string;
  createdAt: TimeInput;
  source: string;
  kind: string;
  title: string;
  agent: string | null;
  linkedProjectId: string | null;
  contactEmail: string | null;
  screeningVerdict: string | null;
}

function BugReportsTable({
  reports,
  onOpen,
}: {
  reports: BugReportRow[] | undefined;
  onOpen: (reportId: string) => void;
}) {
  return (
    <ListTable density="compact" scroll="x" scrollLabel="Bug reports table">
      <ListTable.Header>
        <ListTable.Row>
          <ListTable.ColumnHeader>Received</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Title</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Kind</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Agent</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Source</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Project</ListTable.ColumnHeader>
          <ListTable.ColumnHeader>Contact</ListTable.ColumnHeader>
        </ListTable.Row>
      </ListTable.Header>
      <ListTable.Body>
        {reports?.length === 0 && (
          <ListTable.SpanRow columns={7}>
            <NoDataInfoBlock
              icon={<Inbox />}
              title="No reports yet"
              description="Reports arrive when a customer’s coding agent runs langwatch report."
            />
          </ListTable.SpanRow>
        )}
        {reports?.map((report) => (
          <ListTable.Row key={report.id} onActivate={() => onOpen(report.id)}>
            <ListTable.Cell nowrap>
              <AdminDate value={report.createdAt} display="datetime" />
            </ListTable.Cell>
            <ListTable.Cell maxWidth={320}>
              <HStack gap={2} minWidth={0}>
                <Button
                  variant="plain"
                  size="sm"
                  paddingX={0}
                  height="auto"
                  fontWeight="medium"
                  minWidth={0}
                  flexShrink={1}
                  onClick={() => onOpen(report.id)}
                >
                  <Text truncate>{report.title}</Text>
                </Button>
                <SuspiciousBadge verdict={report.screeningVerdict} />
              </HStack>
            </ListTable.Cell>
            <ListTable.Cell>
              <Badge colorPalette={report.kind === "full_session" ? "purple" : "gray"}>
                {kindLabel[report.kind] ?? report.kind}
              </Badge>
            </ListTable.Cell>
            <ListTable.Cell>{report.agent ?? <EmptyCell />}</ListTable.Cell>
            <ListTable.Cell>{report.source}</ListTable.Cell>
            <ListTable.Cell>{report.linkedProjectId ?? <EmptyCell />}</ListTable.Cell>
            <ListTable.Cell>{report.contactEmail ?? <EmptyCell />}</ListTable.Cell>
          </ListTable.Row>
        ))}
      </ListTable.Body>
    </ListTable>
  );
}

/** How an attached session transcript reads in the fact grid. */
function describeTranscript(report: { sessionData: string | null; sessionTruncated: boolean }) {
  if (!report.sessionData) return "none";
  return report.sessionTruncated ? "attached, truncated" : "attached";
}

function BugReportDrawer({ reportId, onClose }: { reportId: string | null; onClose: () => void }) {
  const toaster = useOpsToaster();
  const report = api.bugReports.getById.useQuery(
    { id: reportId ?? "" },
    { enabled: !!reportId, retry: false },
  );

  const downloadTranscript = () => {
    if (!report.data?.sessionData) return;
    const blob = new Blob([report.data.sessionData], {
      type: "application/jsonl",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `agent-report-${report.data.id}.jsonl`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const copyTranscript = async () => {
    if (!report.data?.sessionData) return;
    await navigator.clipboard.writeText(report.data.sessionData);
    toaster.create({ title: "Transcript copied", type: "success" });
  };

  return (
    <Drawer
      open={!!reportId}
      onClose={onClose}
      title={report.data?.title ?? "Bug report"}
      size="xl"
    >
      {report.error && (
        <Text color="fg.error" fontSize="sm">
          {report.error.message}
        </Text>
      )}
      {report.data && (
        <VStack align="stretch" gap={6}>
          <SimpleGrid columns={2} gap={3}>
            <Fact label="Received">{formatDateTime(report.data.createdAt)}</Fact>
            <Fact label="Kind">{kindLabel[report.data.kind] ?? report.data.kind}</Fact>
            <Fact label="Source">{report.data.source}</Fact>
            <Fact label="Agent">{report.data.agent ?? "unknown"}</Fact>
            <Fact label="CLI version">{report.data.cliVersion ?? "unknown"}</Fact>
            <Fact label="Project">{report.data.linkedProjectId ?? "not linked"}</Fact>
            <Fact label="Contact">{report.data.contactEmail ?? "none"}</Fact>
            <Fact label="Transcript">{describeTranscript(report.data)}</Fact>
          </SimpleGrid>

          {report.data.screeningVerdict === "suspicious" && (
            <Box>
              <HStack marginBottom={2}>
                <Text fontWeight="semibold">Screening</Text>
                <SuspiciousBadge verdict={report.data.screeningVerdict} />
              </HStack>
              <VStack align="start" gap={1}>
                {report.data.screeningReasons.map((reason) => (
                  <Text key={reason} fontSize="sm">
                    {screeningReasonLabel[reason] ?? reason}
                  </Text>
                ))}
              </VStack>
            </Box>
          )}

          {report.data.summary && (
            <Box>
              <Text fontWeight="semibold" marginBottom={2}>
                Summary
              </Text>
              <Box
                backgroundColor="bg.muted"
                borderRadius="md"
                padding={3}
                fontSize="sm"
                whiteSpace="pre-wrap"
                fontFamily="mono"
              >
                {report.data.summary}
              </Box>
            </Box>
          )}

          {report.data.sessionData && (
            <Box>
              <HStack marginBottom={2}>
                <Text fontWeight="semibold">Session transcript</Text>
                <Button size="sm" variant="outline" onClick={copyTranscript}>
                  <Copy size={12} /> Copy
                </Button>
                <Button size="sm" variant="outline" onClick={downloadTranscript}>
                  <Download size={12} /> Download .jsonl
                </Button>
              </HStack>
              <Box
                backgroundColor="bg.muted"
                borderRadius="md"
                padding={3}
                fontSize="xs"
                fontFamily="mono"
                whiteSpace="pre-wrap"
                wordBreak="break-all"
                maxHeight="480px"
                overflowY="auto"
              >
                {report.data.sessionData}
              </Box>
            </Box>
          )}
        </VStack>
      )}
    </Drawer>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box>
      <Text fontSize="xs" color="fg.muted">
        {label}
      </Text>
      <Text fontSize="sm">{children}</Text>
    </Box>
  );
}
