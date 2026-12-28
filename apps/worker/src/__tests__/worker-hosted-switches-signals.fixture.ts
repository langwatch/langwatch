/**
 * One span and one log record holding personal data, sent through the receivers behind the OTLP
 * doors of a live worker and read back as stored, each text under its own reference.
 */
import { randomBytes } from "node:crypto";

import { LogApi } from "@langwatch/log-contract";
import { parseOtlpTraces } from "@langwatch/otlp";
import { mintTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi } from "@langwatch/trace-contract";
import { expect } from "vitest";

import { NAME, personalText } from "./worker-hosted-switches-redaction.fixture.ts";
import type { LiveWorker } from "./worker-live.fixture.ts";

const POLL = { timeout: 180_000, interval: 500 };

export type Tenant = Readonly<{ organizationId: string; teamId: string; projectId: string }>;

let references = 0;

/** Plain enough that secrets redaction leaves it in the text. */
export function newReference(): string {
  references += 1;
  return `case-${String(references).padStart(4, "0")}`;
}

/** Sends one span holding personal data and reads back the span as stored. */
async function storedSpan({
  worker,
  projectId,
  references: [input = "", output = ""],
}: {
  worker: LiveWorker;
  projectId: string;
  references: string[];
}) {
  const traceId = randomBytes(16).toString("hex");
  const now = Date.now();
  const span = {
    traceId,
    spanId: randomBytes(8).toString("hex"),
    name: "chat",
    kind: 3,
    startTimeUnixNano: `${now - 1000}000000`,
    endTimeUnixNano: `${now}000000`,
    attributes: [
      { key: "langwatch.input", value: { stringValue: personalText(input) } },
      {
        key: "langwatch.output",
        value: { stringValue: `Hello ${NAME}, about ${output}` },
      },
    ],
  };
  const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] });
  const parsed = parseOtlpTraces(new TextEncoder().encode(body).buffer, "application/json");
  if (!parsed.ok) throw new Error(parsed.error);
  const traces = worker.application.service(TraceApi);
  await traces.otlpTraces({ tenantId: projectId, traceRequest: parsed.request });

  const authorization = await mintTestAuthorization({
    actor: { type: "internal", codePath: "worker-hosted-switches-redaction.test" },
    permission: "traces:view",
    projectId,
    purpose: { kind: "operator", entry: "worker-hosted-switches-redaction.test" },
  });
  const stored = () => traces.findNormalizedSpansByTraceId({ authorization, traceId });
  await expect.poll(async () => (await stored()).length, POLL).toBe(1);
  return JSON.stringify((await stored())[0]?.spanAttributes);
}

/** Sends one log record holding personal data and reads back the record as stored. */
async function storedLog({
  worker,
  tenant,
  references: [body = "", note = ""],
}: {
  worker: LiveWorker;
  tenant: Tenant;
  references: string[];
}) {
  const { projectId, teamId, organizationId } = tenant;
  const traceId = randomBytes(16).toString("hex");
  const logRecord = {
    traceId,
    spanId: randomBytes(8).toString("hex"),
    timeUnixNano: `${Date.now()}000000`,
    body: { stringValue: personalText(body) },
    attributes: [{ key: "customer.note", value: { stringValue: `From ${NAME}, about ${note}` } }],
  };
  const answer = await worker.application.service(LogApi).receiveOtlpLogs({
    request: {
      method: "POST",
      path: "/api/otel/v1/logs",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(
        JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [logRecord] }] }] }),
      ),
    },
    credential: {
      project: { id: projectId, teamId, organizationId },
      identity: {
        apiKeyId: null,
        organizationId,
        ingestSourceType: null,
        ingestionTemplateId: null,
      },
    },
  });
  expect(answer).toMatchObject({ outcome: "collected", acceptedLogRecords: 1 });
  const stored = () =>
    worker.application.service(TraceApi).readTraceLogRecords({ projectId, traceId });
  await expect.poll(async () => (await stored()).length, POLL).toBe(1);
  return JSON.stringify((await stored())[0]);
}

/** Both signals of one organization, each text under its own reference. */
export async function storedSignals({ worker, tenant }: { worker: LiveWorker; tenant: Tenant }) {
  const ofSpan = [newReference(), newReference()];
  const ofLog = [newReference(), newReference()];
  const span = await storedSpan({ worker, projectId: tenant.projectId, references: ofSpan });
  const log = await storedLog({ worker, tenant, references: ofLog });
  return [
    { references: ofSpan, stored: span },
    { references: ofLog, stored: log },
  ];
}
