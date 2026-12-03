/**
 * Hands an erasure record to the reader: a CSV file, or a print view the browser saves as PDF.
 */

import {
  describeTimelineEntry,
  type ErasureDetail,
  RECORD_NOTES,
  recordFields,
} from "../model/erasure-request-format.ts";
import { formatDayTime, requestLabel } from "../model/removal-copy.ts";

export function downloadCsv({ filename, content }: { filename: string; content: string }) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Opens the record as a plain printable page and asks the browser to print it. */
export function printRecord({ detail }: { detail: ErasureDetail }) {
  const title = `GDPR erasure request ${requestLabel({ requestId: detail.id })}`;
  const fields = recordFields({ detail })
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join("");
  const timeline = detail.timeline
    .map(
      (entry) =>
        `<li><time>${escapeHtml(formatDayTime({ at: entry.at }))}</time> ${escapeHtml(describeTimelineEntry({ entry, detail }))}</li>`,
    )
    .join("");
  const notes = RECORD_NOTES.map((note) => `<p>${escapeHtml(note)}</p>`).join("");
  const page = window.open("", "_blank", "noopener=no,width=800,height=900");
  if (!page) return;
  page.document.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
      "<style>body{font:14px system-ui,sans-serif;margin:40px}h1{font-size:20px}" +
      "th{text-align:left;padding:4px 16px 4px 0;opacity:.7;font-weight:500}td{padding:4px 0}" +
      "ol{padding-left:18px}li{margin:6px 0}time{opacity:.7;margin-right:8px}p{opacity:.7}</style>" +
      `</head><body><h1>${escapeHtml(title)}</h1><table>${fields}</table><h2>Timeline</h2>` +
      `<ol>${timeline}</ol><h2>Kept after the deletion</h2>${notes}` +
      "</body></html>",
  );
  page.document.close();
  page.focus();
  page.print();
}

export function recordCsvFilename({ requestId }: { requestId: string }): string {
  return `gdpr-erasure-${requestLabel({ requestId }).toLowerCase()}.csv`;
}
