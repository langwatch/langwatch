/**
 * OpenTelemetry's `gen_ai.evaluation.result`, sent as an exporter sends it, read back as the
 * trace's evaluation. The worker is booted wholly live over the test Postgres, Redis and
 * ClickHouse (§7); exports go in through the receivers behind the OTLP doors.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import { randomBytes } from "node:crypto";

import { EvaluationApi } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { LogApi } from "@langwatch/log-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { parseOtlpTraces } from "@langwatch/otlp";
import { ProjectApi } from "@langwatch/project-contract";
import { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bootIsolatedLiveWorker,
  liveStoresConfigured,
  type LiveWorker,
} from "./worker-live.fixture.ts";

/** No other suite names this Redis database. */
const REDIS_DB_INDEX = "11";
/** The boot migrates an empty Postgres database and an empty ClickHouse one. */
const BOOT_TIMEOUT_MS = 1_200_000;
/** Long enough for a busy machine; a passing read returns as soon as it matches. */
const POLL = { timeout: 180_000, interval: 500 };
const TEST_TIMEOUT_MS = 400_000;

const EVENT_NAME = "gen_ai.evaluation.result";

const RESULT_ATTRIBUTES = [
  { key: "gen_ai.evaluation.name", value: { stringValue: "studio.probe" } },
  { key: "gen_ai.evaluation.score.value", value: { doubleValue: 0.5 } },
  { key: "gen_ai.evaluation.score.label", value: { stringValue: "relevant" } },
  { key: "gen_ai.evaluation.explanation", value: { stringValue: "It answers the question." } },
];

const EXPECTED_RUN = {
  evaluatorName: "studio.probe",
  status: "processed",
  score: 0.5,
  passed: null,
  label: "relevant",
  details: "It answers the question.",
};

type Target = { traceId: string; spanId: string };

function newTarget(): Target {
  return { traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex") };
}

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  return [...out, rest];
}

function field(number: number, payload: Iterable<number>): number[] {
  const bytes = [...payload];
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
}

function fixed64(number: number, value: bigint | number): number[] {
  const bytes = Buffer.alloc(8);
  if (typeof value === "bigint") bytes.writeBigUInt64LE(value);
  else bytes.writeDoubleLE(value);
  return [...varint(number * 8 + 1), ...bytes];
}

/** The wire bytes the SDKs send; the pinned encoder predates `event_name` (field 12). */
function protobufLogs({ traceId, spanId }: Target): Uint8Array {
  const attributes = RESULT_ATTRIBUTES.flatMap(({ key, value }) =>
    field(6, [
      ...field(1, Buffer.from(key)),
      ...field(
        2,
        value.stringValue === undefined
          ? fixed64(4, value.doubleValue)
          : field(1, Buffer.from(value.stringValue)),
      ),
    ]),
  );
  const record = [
    ...fixed64(1, BigInt(Date.now()) * 1_000_000n),
    ...attributes,
    ...field(9, Buffer.from(traceId, "hex")),
    ...field(10, Buffer.from(spanId, "hex")),
    ...field(12, Buffer.from(EVENT_NAME)),
  ];
  return Uint8Array.from(field(1, field(2, field(2, record))));
}

function jsonLogs(target: Target): Uint8Array {
  const logRecord = {
    ...target,
    timeUnixNano: `${Date.now()}000000`,
    eventName: EVENT_NAME,
    attributes: RESULT_ATTRIBUTES,
  };
  return new TextEncoder().encode(
    JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [logRecord] }] }] }),
  );
}

const live = { skip: !liveStoresConfigured, timeout: TEST_TIMEOUT_MS };

describe("given a project sends evaluations over OTLP", live, () => {
  let worker: LiveWorker;
  let projectId: string;
  let organizationId: string;
  let teamId: string;

  beforeAll(async () => {
    worker = await bootIsolatedLiveWorker({ redisDbIndex: REDIS_DB_INDEX });
    const { organization, team } = await worker.application
      .service(OrganizationApi)
      .createForProvisioning({ name: `OTel Evaluations ${generate("test").toString()}` });
    const project = await worker.application.service(ProjectApi).create(
      {
        organizationId: organization.id,
        teamId: team.id,
        name: "OTel Evaluations Project",
        language: "python",
        framework: "openai",
      },
      { id: "user-otel-evaluations" },
    );
    organizationId = organization.id;
    teamId = team.id;
    projectId = project.id;
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await worker?.close();
  });

  async function sendSpan({ traceId, spanId }: Target, events: unknown[] = []) {
    const now = Date.now();
    const span = {
      traceId,
      spanId,
      name: "chat gpt-5-mini",
      kind: 3,
      startTimeUnixNano: `${now - 1000}000000`,
      endTimeUnixNano: `${now}000000`,
      attributes: [{ key: "gen_ai.operation.name", value: { stringValue: "chat" } }],
      events,
    };
    const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] });
    const parsed = parseOtlpTraces(new TextEncoder().encode(body).buffer, "application/json");
    if (!parsed.ok) throw new Error(parsed.error);
    await worker.application
      .service(TraceApi)
      .otlpTraces({ tenantId: projectId, traceRequest: parsed.request });
  }

  function sendLogs({ body, contentType }: { body: Uint8Array; contentType: string }) {
    return worker.application.service(LogApi).receiveOtlpLogs({
      request: {
        method: "POST",
        path: "/api/otel/v1/logs",
        headers: { "content-type": contentType },
        body,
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
  }

  function runsOf({ traceId }: Target) {
    return worker.application
      .service(EvaluationApi)
      .findRunsByTraceId({ tenantId: projectId, traceId });
  }

  describe.each([
    { encoding: "protobuf", contentType: "application/x-protobuf", encode: protobufLogs },
    { encoding: "JSON", contentType: "application/json", encode: jsonLogs },
  ])("when the result is an OTLP $encoding log record", ({ contentType, encode }) => {
    /** @scenario "A log record named gen_ai.evaluation.result becomes an evaluation on its trace" */
    it("shows one evaluation on the span's trace and keeps the log, also when sent twice", async () => {
      const target = newTarget();
      await sendSpan(target);
      const body = encode(target);

      const answers = [
        await sendLogs({ body, contentType }),
        await sendLogs({ body, contentType }),
      ];

      expect(answers).toMatchObject([
        { outcome: "collected", acceptedLogRecords: 1, rejectedLogRecords: 0 },
        { outcome: "collected", acceptedLogRecords: 1, rejectedLogRecords: 0 },
      ]);
      await expect.poll(() => runsOf(target), POLL).toMatchObject([EXPECTED_RUN]);
      await expect
        .poll(
          () =>
            worker.application
              .service(TraceApi)
              .readTraceLogRecords({ projectId, traceId: target.traceId }),
          POLL,
        )
        .toHaveLength(1);
    });
  });

  describe("when the result is an event on the span", () => {
    /** @scenario "A span event named gen_ai.evaluation.result becomes an evaluation on its trace" */
    it("shows one evaluation on the trace", async () => {
      const target = newTarget();

      await sendSpan(target, [
        { name: EVENT_NAME, timeUnixNano: `${Date.now()}000000`, attributes: RESULT_ATTRIBUTES },
      ]);

      await expect.poll(() => runsOf(target), POLL).toMatchObject([EXPECTED_RUN]);
    });
  });

  describe("when one span carries the extended standard event and another the older SDK event", () => {
    /** @scenario "The standard event and the older event store the same evaluation" */
    it("stores the same evaluation on both traces", async () => {
      const standard = newTarget();
      const older = newTarget();
      const now = `${Date.now()}000000`;

      await sendSpan(standard, [
        {
          name: EVENT_NAME,
          timeUnixNano: now,
          attributes: [
            ...RESULT_ATTRIBUTES,
            { key: "langwatch.evaluation.id", value: { stringValue: `eval_${standard.traceId}` } },
            { key: "langwatch.evaluation.passed", value: { boolValue: true } },
            { key: "langwatch.evaluation.is_guardrail", value: { boolValue: false } },
          ],
        },
      ]);
      await sendSpan(older, [
        {
          name: "langwatch.evaluation.custom",
          timeUnixNano: now,
          attributes: [
            {
              key: "json_encoded_event",
              value: {
                stringValue: JSON.stringify({
                  evaluation_id: `eval_${older.traceId}`,
                  name: "studio.probe",
                  status: "processed",
                  passed: true,
                  score: 0.5,
                  label: "relevant",
                  details: "It answers the question.",
                  is_guardrail: false,
                }),
              },
            },
          ],
        },
      ]);

      const stored = { ...EXPECTED_RUN, passed: true, isGuardrail: false, evaluatorType: "custom" };
      await expect
        .poll(() => runsOf(standard), POLL)
        .toMatchObject([{ ...stored, evaluationId: `eval_${standard.traceId}` }]);
      await expect
        .poll(() => runsOf(older), POLL)
        .toMatchObject([{ ...stored, evaluationId: `eval_${older.traceId}` }]);
      const [standardRun] = await runsOf(standard);
      const [olderRun] = await runsOf(older);
      expect({ ...standardRun, ...ignoredFields }).toEqual({ ...olderRun, ...ignoredFields });
    });
  });
});

/** What differs between two runs of the same result on two traces: their ids and clocks. */
const ignoredFields = {
  evaluationId: "",
  traceId: "",
  LastEventOccurredAt: 0,
  scheduledAt: 0,
  startedAt: 0,
  completedAt: 0,
  createdAt: 0,
  updatedAt: 0,
};
