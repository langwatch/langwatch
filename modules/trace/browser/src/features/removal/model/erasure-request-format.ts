/**
 * How an erasure request reads in the history, the record drawer and its exports.
 */

import {
  ERASURE_MARKING_STEP,
  type ErasureRequestDetail,
  type ErasureRequestRow,
  type TraceErasureStatus,
} from "@langwatch/trace-contract";

import {
  BILLING_LINE_PAGE,
  formatDayTime,
  KEPT_AFTER_DELETION_LINE,
  RECORD_KEEPS_LINE,
  requestLabel,
  tracesCount,
} from "./removal-copy.ts";

export type ErasureStatus = TraceErasureStatus;
export type ErasureRow = ErasureRequestRow;
export type ErasureDetail = ErasureRequestDetail;

export const STATUS_LABEL: Record<ErasureStatus, string> = {
  marked: "Marked for deletion",
  erasing: "Erasing",
  done: "Done",
  failed: "Failed",
};

const SOURCE_LABEL: Record<string, string> = {
  drawer: "from the drawer",
  table: "from the table",
  settings: "from Data deletion",
};

/** "User ID cust_8812" or "3 traces, from the table": the What column, as plain text. */
export function describeSubject({ row }: { row: ErasureRow }): string {
  if (row.subject.kind === "user_id") return `User ID ${row.subject.userId ?? ""}`;
  const from = SOURCE_LABEL[row.subject.source];
  return `${tracesCount({ count: row.traceCount })}${from ? `, ${from}` : ""}`;
}

/** What filing counted; a request filed before that was recorded shows the count it kept. */
const NOT_RECORDED = "Not recorded";

/** The traces filing counted, or "Not recorded" for a request filed before the count was kept. */
export function describeFiled({ row }: { row: ErasureRow }): string {
  return row.filedTraceCount === null ? NOT_RECORDED : row.filedTraceCount.toLocaleString("en-US");
}

/** "3 of 5 erased" in the Traces column; "3 erased" when the filed count was not recorded. */
export function describeErased({ row }: { row: ErasureRow }): string {
  const erased = row.erasedTraceCount.toLocaleString("en-US");
  if (row.filedTraceCount === null) return `${erased} erased`;
  return `${erased} of ${row.filedTraceCount.toLocaleString("en-US")} erased`;
}

export function requesterName({ row }: { row: ErasureRow }): string {
  return row.requestedBy.name ?? row.requestedBy.email ?? "Unknown";
}

/** What stopped, where and why, and that the traces it left wait for a retry. */
function describeFailure({
  entry,
  projectName,
}: {
  entry: ErasureDetail["timeline"][number];
  projectName: string;
}): string {
  const because = entry.detail ? `: ${entry.detail}` : "";
  if (entry.owner === ERASURE_MARKING_STEP) {
    return `Marking stopped in ${projectName}${because}. The traces not marked yet stay visible until it is retried.`;
  }
  const what = entry.owner ? ` ${erasureOwnerLabel(entry.owner)}` : "";
  const where = entry.projectId ? ` in ${projectName}` : "";
  return `Erasing${what} failed${where}${because}. The traces stay hidden until it is retried.`;
}

/** One timeline line, as the record says it. */
export function describeTimelineEntry({
  entry,
  detail,
}: {
  entry: ErasureDetail["timeline"][number];
  detail: ErasureDetail;
}): string {
  const projectName = (id: string | undefined) =>
    detail.projects.find((project) => project.id === id)?.name ?? id ?? "a project";
  switch (entry.kind) {
    case "requested": {
      const email = detail.requestedBy.email ? ` (${detail.requestedBy.email})` : "";
      return `Requested by ${requesterName({ row: detail })}${email}`;
    }
    case "marked":
      return "Marked for deletion. Hidden from every view and export.";
    case "erasing_started":
      return entry.projectId
        ? `Erasing started in ${projectName(entry.projectId)}`
        : `Erasing started in ${detail.projects.map((project) => project.name).join(" and ")}`;
    case "project_erased":
      return `Erased in ${projectName(entry.projectId)}${entry.detail ? `. ${entry.detail}` : ""}`;
    case "done":
      return `Erased ${tracesCount({ count: detail.erasedTraceCount })}.`;
    case "failed":
      return describeFailure({ entry, projectName: projectName(entry.projectId) });
    case "retried":
      return "Retried. The traces left are being erased.";
  }
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csv(rows: string[][]): string {
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

/** The request history as CSV, one row a request. */
export function requestsCsv({ rows }: { rows: ErasureRow[] }): string {
  return csv([
    [
      "Request",
      "Requested",
      "By",
      "What",
      "Reference",
      "Traces filed",
      "Traces erased",
      "Status",
      "Finished",
      "Projects",
    ],
    ...rows.map((row) => [
      requestLabel({ requestId: row.id }),
      formatDayTime({ at: row.requestedAt }),
      requesterName({ row }),
      describeSubject({ row }),
      row.reference ?? "",
      describeFiled({ row }),
      String(row.erasedTraceCount),
      STATUS_LABEL[row.status],
      row.finishedAt !== null ? formatDayTime({ at: row.finishedAt }) : "",
      row.projects.map((project) => project.name).join("; "),
    ]),
  ]);
}

/** The key values of one record, in the order the drawer and its exports show them. */
export function recordFields({ detail }: { detail: ErasureDetail }): [string, string][] {
  return [
    ["Request", requestLabel({ requestId: detail.id })],
    ["Status", STATUS_LABEL[detail.status]],
    ["For", describeSubject({ row: detail })],
    ["Projects", detail.projects.map((project) => project.name).join(", ")],
    ["Reason or reference", detail.reference ?? "-"],
    ["Traces filed", describeFiled({ row: detail })],
    ["Traces erased", detail.erasedTraceCount.toLocaleString("en-US")],
    ["Requested", formatDayTime({ at: detail.requestedAt })],
    ["By", requesterName({ row: detail })],
    ["Finished", detail.finishedAt !== null ? formatDayTime({ at: detail.finishedAt }) : "-"],
  ];
}

/** What is kept after the deletion, as the record and both of its downloads end. */
export const RECORD_NOTES: readonly string[] = [
  RECORD_KEEPS_LINE,
  BILLING_LINE_PAGE,
  KEPT_AFTER_DELETION_LINE,
];

/** One record as CSV: its key values, its timeline, then what is kept. */
export function recordCsv({ detail }: { detail: ErasureDetail }): string {
  return csv([
    ["Field", "Value"],
    ...recordFields({ detail }),
    [],
    ["Time", "Event"],
    ...detail.timeline.map((entry) => [
      formatDayTime({ at: entry.at }),
      describeTimelineEntry({ entry, detail }),
    ]),
    [],
    ["Kept after the deletion"],
    ...RECORD_NOTES.map((note) => [note]),
  ]);
}

/** What each erasure owner holds, as the Data deletion page names it when that owner fails. */
const ERASURE_OWNER_LABELS: Readonly<Record<string, string>> = {
  trace: "the traces and spans",
  "stored-object": "media",
  evaluation: "evaluation results",
  "instant-eval": "instant evaluation results",
  analytics: "evaluation analytics",
  log: "logs",
  "coding-agent": "coding agent sessions",
  annotation: "annotations",
  "data-retention": "pinned traces",
  automation: "trigger history",
  gateway: "gateway sessions and spend details",
  governance: "governance events",
  scenario: "simulation runs",
  experiment: "experiment results",
  webhook: "webhook deliveries",
};

export function erasureOwnerLabel(owner: string): string {
  return ERASURE_OWNER_LABELS[owner] ?? owner;
}
