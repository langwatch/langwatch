/**
 * Personal data stays masked for an organization whose hosted judge models are switched off or
 * restricted. The worker is booted wholly live over the test Postgres, Redis and ClickHouse (§7);
 * spans and logs go in through the receivers behind the OTLP doors and are read back from storage.
 * @vitest-environment node
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 */
import { randomBytes } from "node:crypto";

import { DataPrivacyApi, type PiiLevel } from "@langwatch/data-privacy-contract";
import { MODEL_CREDITS_FLAG, STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import {
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
} from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import { LogApi } from "@langwatch/log-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { parseOtlpTraces } from "@langwatch/otlp";
import { ProjectApi } from "@langwatch/project-contract";
import { mintTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CARD,
  EMAIL,
  NAME,
  personalText,
  type PiiService,
  startPiiService,
} from "./worker-hosted-switches-redaction.fixture.ts";
import {
  bootIsolatedLiveWorker,
  type LiveWorker,
  liveStoresConfigured,
} from "./worker-live.fixture.ts";

/** No other suite names this Redis database. */
const REDIS_DB_INDEX = "15";
/** The boot migrates an empty Postgres database and an empty ClickHouse one. */
const BOOT_TIMEOUT_MS = 1_200_000;
const POLL = { timeout: 180_000, interval: 500 };
const live = { skip: !liveStoresConfigured, timeout: 400_000 };

const USER_ID = "user-hosted-switches";
/** Routes an organization's checks to the PII model, which LangWatch then pays for. */
const PII_MODEL_FLAGS = ["release_pii_redaction_model_enabled", "release_pii_redaction_model_free"];
/** Lets a gateway guardrail name its evaluator without an online evaluation. */
const GUARDRAIL_FLAGS = ["release_online_evaluations_editor"];
/** Every rule that asks who pays: for PII checks, for Strict and for LangWatch model calls. */
const PAYER_FLAGS = ["release_pii_checks_need_payer", STRICT_CREDITS_FLAG, MODEL_CREDITS_FLAG];

const SWITCHES = [
  { switched: "hosted models off", flags: [INSTANT_EVALS_HOSTED_DISABLED_FLAG] },
  { switched: "the hosted classifier only", flags: [INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG] },
  {
    switched: "both switches on",
    flags: [INSTANT_EVALS_HOSTED_DISABLED_FLAG, INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG],
  },
] as const;

/** One organization per case, as what PII routing reads is kept a minute per organization. */
const KINDS = ["detector", "model", "first", "firstOnModel", "payer"] as const;
type Kind = (typeof KINDS)[number];
type Tenant = Readonly<{ organizationId: string; teamId: string; projectId: string }>;

const FLAGS_OF: Readonly<Record<Kind, readonly string[]>> = {
  detector: [],
  model: [...PII_MODEL_FLAGS, ...GUARDRAIL_FLAGS],
  first: [],
  firstOnModel: PII_MODEL_FLAGS,
  payer: ["release_pii_redaction_model_enabled", ...PAYER_FLAGS],
};

let references = 0;

/** Plain enough that secrets redaction leaves it in the text. */
function newReference(): string {
  references += 1;
  return `case-${String(references).padStart(4, "0")}`;
}

async function newTenant({ application }: LiveWorker): Promise<Tenant> {
  const { organization, team } = await application
    .service(OrganizationApi)
    .createForProvisioning({ name: `Hosted Switches ${generate("test").toString()}` });
  const project = await application.service(ProjectApi).create(
    {
      organizationId: organization.id,
      teamId: team.id,
      name: "Hosted Switches Project",
      language: "python",
      framework: "openai",
    },
    { id: USER_ID },
  );
  return { organizationId: organization.id, teamId: team.id, projectId: project.id };
}

const setLevel = ({
  worker,
  organizationId,
  level,
}: {
  worker: LiveWorker;
  organizationId: string;
  level: PiiLevel;
}) =>
  worker.application.service(DataPrivacyApi).setForScope({
    organizationId,
    scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
    personalOnly: false,
    config: { pii: { level } },
  });

async function tenantFor({ worker, kind }: { worker: LiveWorker; kind: Kind }): Promise<Tenant> {
  const tenant = await newTenant(worker);
  const { organizationId } = tenant;
  if (kind !== "first" && kind !== "firstOnModel") {
    await setLevel({ worker, organizationId, level: "strict" });
  }
  if (kind === "model") {
    // A guardrail that finds personal data is only made once its price is settled.
    await worker.application
      .service(DataPrivacyApi)
      .setPiiCheckTerms({ organizationId, kind: "kept_free", monthlyMaximumUsd: 1 });
  }
  if (kind === "payer") {
    await worker.application
      .service(OrganizationApi)
      .recordPiiRedactionModelAcceptance({ organizationId, userId: USER_ID });
  }
  return tenant;
}

/** One organization for every switch state and kind, with its flags on. */
async function makeTenants(worker: LiveWorker): Promise<Map<string, Tenant>> {
  const tenants = new Map<string, Tenant>();
  const organizationsOn = new Map<string, string[]>();
  for (const { switched, flags } of [...SWITCHES, { switched: "no switch", flags: [] }]) {
    for (const kind of KINDS) {
      const tenant = await tenantFor({ worker, kind });
      tenants.set(`${switched}:${kind}`, tenant);
      for (const flag of [...flags, ...FLAGS_OF[kind]]) {
        organizationsOn.set(flag, [...(organizationsOn.get(flag) ?? []), tenant.organizationId]);
      }
    }
  }
  for (const [key, organizationIds] of organizationsOn) {
    await worker.application.service(FeatureFlagApi).setRules({
      key,
      rules: organizationIds.map((organizationId) => ({
        match: { organizationId },
        enabled: true,
      })),
      lastEditedBy: null,
    });
  }
  return tenants;
}

describe("given an organization's hosted judge models are switched off or restricted", live, () => {
  let worker: LiveWorker;
  /** The detector Strict uses by default, and LangWatch's own PII model. */
  let detector: PiiService;
  let model: PiiService;
  let tenants: Map<string, Tenant>;

  const tenantOf = ({ switched, kind }: { switched: string; kind: Kind }) => {
    const tenant = tenants.get(`${switched}:${kind}`);
    if (!tenant) throw new Error(`no organization was made for ${switched}, ${kind}`);
    return tenant;
  };

  beforeAll(async () => {
    detector = await startPiiService();
    model = await startPiiService();
    worker = await bootIsolatedLiveWorker({
      redisDbIndex: REDIS_DB_INDEX,
      environment: {
        IS_SAAS: "true",
        // Never called: billing refuses a Cloud boot without one.
        STRIPE_SECRET_KEY: "sk_test_synthetic",
        LANGEVALS_ENDPOINT: detector.url,
        PII_REDACTION_MODEL_ENDPOINT: model.url,
      },
    });
    tenants = await makeTenants(worker);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await worker?.close();
    await Promise.all([detector?.close(), model?.close()]);
  });

  /** Sends one span holding personal data and reads back the span as stored. */
  async function storedSpan({
    projectId,
    references: [input = "", output = ""],
  }: {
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
    tenant,
    references: [body = "", note = ""],
  }: {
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
  async function storedSignals(tenant: Tenant) {
    const ofSpan = [newReference(), newReference()];
    const ofLog = [newReference(), newReference()];
    const span = await storedSpan({ projectId: tenant.projectId, references: ofSpan });
    const log = await storedLog({ tenant, references: ofLog });
    return [
      { references: ofSpan, stored: span },
      { references: ofLog, stored: log },
    ];
  }

  /** Names, emails and cards all masked, and the rest of every text kept. */
  function expectMasked({ references, stored }: { references: string[]; stored: string }) {
    for (const reference of references) expect(stored).toContain(reference);
    expect(stored).toContain("[PERSON]");
    for (const personal of [NAME, EMAIL, CARD]) expect(stored).not.toContain(personal);
  }

  /** Every text went to the one service and none to the other. */
  function expectSentOnly({
    references,
    to,
    never,
  }: {
    references: string[];
    to: PiiService;
    never: PiiService;
  }) {
    expect(references.filter((reference) => !to.wasSent(reference))).toEqual([]);
    expect(references.filter((reference) => never.wasSent(reference))).toEqual([]);
  }

  function runPiiEvaluator({ projectId }: Tenant) {
    return worker.application.service(EvaluationApi).runEvaluator({
      projectId,
      evaluatorType: PII_DETECTION_EVALUATOR,
      data: { type: "default", data: { input: personalText(newReference()) } },
      settings: {},
    });
  }

  /** One call through a gateway guardrail that runs the PII evaluator and fails closed. */
  async function checkPiiGuardrail({ projectId }: Tenant) {
    const evaluator = await worker.application.service(EvaluatorApi).createWithResolvedDefaults({
      projectId,
      name: `PII ${generate("test").toString()}`,
      config: { evaluatorType: PII_DETECTION_EVALUATOR, settings: {} },
    });
    const gateway = worker.application.service(GatewayApi);
    const guardrail = await gateway.createGuardrail({
      projectId,
      name: "No personal data",
      evaluatorId: evaluator.id,
      direction: "PRE",
      failureMode: "FAIL_CLOSED",
      actorUserId: USER_ID,
    });
    const check = (content: string) =>
      gateway.checkGuardrails({
        projectId,
        guardrailIds: [guardrail.id],
        direction: "request",
        content: { messages: [{ role: "user", content }] },
      });
    return {
      personal: await check(personalText(newReference())),
      clean: await check("What time do you open?"),
    };
  }

  describe.each(SWITCHES)("when it has $switched", ({ switched, flags }) => {
    it("reads the switches as on for every organization of the case", async () => {
      for (const kind of KINDS) {
        const { organizationId } = tenantOf({ switched, kind });
        await expect(
          worker.application
            .service(FeatureFlagApi)
            .findEnabledFlagsForOrganization({ organizationId }),
        ).resolves.toEqual(expect.arrayContaining([...flags, ...FLAGS_OF[kind]]));
      }
    });

    /** @scenario "Strict keeps masking spans and logs with the detector it uses by default" */
    it("stores a span and a log masked by the default detector", async () => {
      for (const signal of await storedSignals(tenantOf({ switched, kind: "detector" }))) {
        expectMasked(signal);
        expectSentOnly({ references: signal.references, to: detector, never: model });
      }
    });

    /** @scenario "Strict keeps masking spans and logs with LangWatch's own PII model" */
    it("stores a span and a log masked by the PII model", async () => {
      for (const signal of await storedSignals(tenantOf({ switched, kind: "model" }))) {
        expectMasked(signal);
        expectSentOnly({ references: signal.references, to: model, never: detector });
      }
    });

    /** @scenario "Strict turned on for the first time under a switch masks what arrives next" */
    it.each([{ kind: "first" as const }, { kind: "firstOnModel" as const }])(
      "masks names from the moment Strict is turned on ($kind)",
      async ({ kind }) => {
        const tenant = tenantOf({ switched, kind });
        for (const { stored } of await storedSignals(tenant)) {
          expect(stored).toContain(NAME);
          expect(stored).not.toContain(EMAIL);
        }

        await setLevel({ worker, organizationId: tenant.organizationId, level: "strict" });

        for (const signal of await storedSignals(tenant)) expectMasked(signal);
      },
    );

    /** @scenario "A PII evaluator and a PII guardrail still find personal data" */
    it("finds personal data with an evaluator and blocks it with a guardrail", async () => {
      const tenant = tenantOf({ switched, kind: "model" });

      await expect(runPiiEvaluator(tenant)).resolves.toMatchObject({
        status: "processed",
        passed: false,
      });
      await expect(checkPiiGuardrail(tenant)).resolves.toMatchObject({
        personal: { status: "evaluated", verdict: { decision: "block", failed_open: [] } },
        clean: { status: "evaluated", verdict: { decision: "allow", failed_open: [] } },
      });
    });

    /** @scenario "The rules on who pays change nothing about masking under a switch" */
    it("masks with the default detector when no one pays for the model", async () => {
      const tenant = tenantOf({ switched, kind: "payer" });
      const withoutSwitch = tenantOf({ switched: "no switch", kind: "payer" });

      for (const signal of await storedSignals(tenant)) {
        expectMasked(signal);
        expectSentOnly({ references: signal.references, to: detector, never: model });
      }
      for (const checked of [tenant, withoutSwitch]) {
        await expect(runPiiEvaluator(checked)).rejects.toMatchObject({
          code: "pii_model_plan_required",
        });
      }
    });
  });
});
