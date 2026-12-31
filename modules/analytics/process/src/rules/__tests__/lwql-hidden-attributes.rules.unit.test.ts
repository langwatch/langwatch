/**
 * Which catalogue columns a restricted attribute reaches, and the statement a caller with
 * restricted attributes is sent as.
 * @see specs/lwql/restricted-attributes.feature
 */
import {
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { scopeLangWatchQL } from "../langwatch-ql-query-scope.rules.ts";
import { floorLangWatchQLDedup } from "../lwql-dedup-floor.rules.ts";
import {
  isAttributeColumnWithheld,
  isAttributeHidden,
  isNestedValueHidden,
} from "../lwql-hidden-attributes.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

/** The text columns that hold a platform id, a status, a measure's name or captured content. */
const NOT_FROM_AN_ATTRIBUTE: ReadonlySet<string> = new Set(
  `
    TenantId TraceId TraceName TopicId SubTopicId SourceType CapturedInput CapturedOutput
    SpanId ParentSpanId SpanName ScopeName EvaluationId EvaluatorId EvaluatorType
    EvaluatorName Status Label Details Engine JudgedOn Reason ScenarioRunId ScenarioId
    BatchRunId ScenarioSetId Name Verdict MetCriteria UnmetCriteria InconclusiveCriteria
    TraceIds MessageContents MessageRoles Reasoning SessionKeySource Agent
    RecordId EventKind RateLimitCarrier OutputText RunId
    QuestionId Kind Probabilities OrganizationId EventId EventType DeduplicationKey Id
    ExperimentId StepIndex WorkflowVersionId OptimizerName OptimizerParameters Predictors
    Examples LlmCalls ProjectionId TargetId ResultType DatasetEntry Predicted TargetError
    TargetDomainError EvaluationStatus EvaluationDetails EvaluationInputs Version Targets
    LastProcessedEventId BudgetId Scope ScopeId Window VirtualKeyId ProviderCredentialId
    GatewayRequestId ProviderSlot ProviderKey PrincipalUserId RequestType ErrorClass
    SettleReason RateVersion PodId RestatementKey CostSource IngestionSourceId Provider
    AgentId CurrencyCode RawActorId ExactOrEstimate PulledItemsJson AppliedEventIds SourceId
    OcsfSchemaVersion AnomalyAlertId MessageId Role Parts EventVersion AggregateId TurnId
    Outcome IdempotencyKey AggregateType ProcessingTraceparent SeverityText Body ScopeVersion
    MetricName MetricUnit MetricType ProviderKind ResourceSchemaUrl ScopeSchemaUrl WireTraceId
    WireSpanId CorrelationSource BodyType BodyJson BodyText PiiRedactionLevel PointId SeriesId
    MetricDescription MetricKind AggregationTemporality ValueType SummaryQuantilesJson id
    purpose owner_kind owner_id media_type sha256 storage_uri SuiteRunId SuiteId
    RoleCosts RoleLatencies
  `
    .trim()
    .split(/\s+/),
);

/** Counts, amounts, times and flags: what a row measures, not what an attribute says. */
const MEASURES: ReadonlySet<string> = new Set(
  `
    OccurredAt UpdatedAt TotalDurationMs TimeToFirstTokenMs TimeToLastTokenMs
    TokensPerSecond SpanCount ContainsErrorStatus ContainsOKStatus TotalCost
    UnpricedSpanCount TokensEstimated TotalPromptTokenCount TotalCompletionTokenCount
    SatisfactionScore ContainsPrompt StartTime EndTime DurationMs SpanKind Sampled Cost
    NonBilledCost RagContextCount IsGuardrail Score Passed ScheduledAt StartedAt CompletedAt
    ArchivedAt EvaluatorVersion CostUsd FinishedAt PromptTokens CompletionTokens
    CacheReadTokens CacheWriteTokens ReasoningTokens HasError BucketStart TraceCount
    ErrorCount CostSum NonBilledCostSum DurationSum PromptTokensSum CompletionTokensSum
    CacheReadTokensSum CacheWriteTokensSum ReasoningTokensSum EvalCount PassCount FailCount
    SkippedCount ScoreSum ScoreCount TraceOccurredAt Evaluations FirstTraceAt LastTraceAt
    Auxiliary ModelCalls ToolCalls SubAgents Prompts PromptChars ResponseChars
    InputTokens OutputTokens CacheCreationTokens AgentReportedCostUsd ModelCallMs ToolMs
    TtftMsTotal TtftSamples BlockedOnUserMs ActiveTimeUserSec ActiveTimeCliSec
    ToolResultBytes ToolInputBytes Compactions CompactionTokensBefore CompactionTokensAfter
    PeakContextTokens CacheRebuildCount LargestCacheRebuildTokens FailedTools ApiErrors
    RateLimited RateLimitEvents RetriesExhausted RetryMs Attempts Refusals InternalErrors
    ToolsDenied ToolsAborted PermissionChanges HooksBlocked HooksCancelled HookMs LinesAdded
    LinesRemoved Commits PullRequests EditsAccepted EditsRejected AtMentions Truncated
    TimeUnixMs TtftMs Attempt PreTokens PostTokens RetryDurationMs TotalTokens CapturedAt
    Probability CreatedAt DeduplicationKeyHash EventTimestamp _retention_days Removed
    LlmCallsTotal LlmCallsTotalTokens LlmCallsTotalCost InsertedAt _size_bytes RowIndex
    TargetCost TargetDurationMs EvaluationCost EvaluationDurationMs CarriedOver Total
    Progress CompletedCount FailedCount AvgScoreBps PassRateBps TotalScoreSum PassedCount
    GradedCount StoppedAt LastEventOccurredAt ExpectedTargetResults ExpectedEvaluatorResults
    Concurrency AmountUSD TokensInput TokensOutput TokensCacheRead TokensCacheWrite
    DurationMS AmountNanoUSD PeriodStart SpendUSD RequestCount SpendNanoUSD HttpStatus
    NeedsReconciliation TokensReasoning CostNanoUSD PodSeq CharsInput AudioMS
    TokensCacheWrite1h TokensInputAudio TokensOutputAudio TokensInputImage TokensOutputImage
    ImageCount WebSearchRequests Day AmountNanoUsd AmountNanoMinor RevisionCount
    PreviousAmountNanoUsd RevisedAt LastObservedAt HourBucket SpendUsd ClassUid CategoryUid
    ActivityId TypeUid SeverityId EventTime LastUpdatedAt AcceptedAt ProjectedAt
    EventOccurredAt SeverityNumber Value AcceptedHour CanonicalSourceBytes WrittenAt
    DedupVersion ResourceDroppedAttributesCount ScopeDroppedAttributesCount TimeUnixNano
    ObservedTimeUnixNano DroppedAttributesCount Flags IsMonotonic StartTimeUnixNano ValueInt
    ValueDouble Count Sum Min Max ExplicitBounds BucketCounts ExponentialScale
    ExponentialZeroThreshold ZeroCount PositiveOffset PositiveBucketCounts NegativeOffset
    NegativeBucketCounts BucketEnd GaugeLast ResetCount GapCount SourcePointCount LastSeenAt
    size_bytes created_at inserted_at DataPointCount AsOf PartitionMonth StartedCount
  `
    .trim()
    .split(/\s+/),
);

const HIDDEN = ["acme.payroll.*"];
const scope = (sql: string, hiddenAttributes: readonly string[] = HIDDEN) =>
  scopeLangWatchQL({ sql, database: "analytics", views: LWQL_VIEW_CATALOG, hiddenAttributes });

function refusalOf(sql: string): unknown {
  try {
    scope(sql);
  } catch (error) {
    return error;
  }
  throw new Error("expected the rewrite to refuse");
}

describe("given the shipped catalogue", () => {
  describe("when an attribute is restricted from the caller", () => {
    /** @scenario "Every catalogue column that holds attributes is covered" */
    it("filters each string map and withholds each column holding attributes in one text", () => {
      // Named like attributes, holding none a rule can name: counts, an evaluator's mapped inputs,
      // and PostgreSQL settings records, which are gated on output.
      const holdsNoAttribute = new Set([
        "ResourceDroppedAttributesCount",
        "ScopeDroppedAttributesCount",
        "DroppedAttributesCount",
        "PlanPayload",
        "ToolCallsPayload",
      ]);
      const uncovered = LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns
          .filter(
            ({ name }) =>
              /Attributes|Payload$|^Metadata$|RawOcsf/.test(name) && !holdsNoAttribute.has(name),
          )
          .filter(
            (column) =>
              column.type !== "Map(String, String)" &&
              !isAttributeColumnWithheld({ column, hiddenAttributes: HIDDEN }),
          )
          .map(({ name }) => `${view.name}.${name}`),
      );
      const maps = LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns.filter(({ type }) => type.startsWith("Map(")).map(({ type }) => type),
      );

      expect(uncovered).toEqual([]);
      // A map to numbers holds counts by name, and no attribute; any other type is a new case.
      expect(
        new Set(maps.filter((type) => !/^Map\(String, (UInt|Float)\d+\)$/.test(type))),
      ).toEqual(new Set(["Map(String, String)"]));
    });

    /** @scenario "Every catalogue column copied from an attribute is covered" */
    it("lists each text column of the captured data as a copy, or as not from an attribute", () => {
      const unlisted = LWQL_VIEW_CATALOG.filter(({ postgres }) => postgres === undefined)
        .flatMap(({ columns }) => columns)
        .filter(({ type }) => type.includes("String") && type !== "Map(String, String)")
        .filter((column) => !isAttributeColumnWithheld({ column, hiddenAttributes: ["*"] }))
        .map(({ name }) => name);

      expect([...new Set(unlisted)].filter((name) => !NOT_FROM_AN_ATTRIBUTE.has(name))).toEqual([]);
      expect([...NOT_FROM_AN_ATTRIBUTE].filter((name) => !unlisted.includes(name))).toEqual([]);
    });

    /** @scenario "Every catalogue column copied from an attribute is covered" */
    it("lists each number, time and flag as a copy, or as a measure", () => {
      const unlisted = LWQL_VIEW_CATALOG.filter(({ postgres }) => postgres === undefined)
        .flatMap(({ columns }) => columns)
        .filter(({ type }) => !type.includes("String"))
        .filter((column) => !isAttributeColumnWithheld({ column, hiddenAttributes: ["*"] }))
        .map(({ name }) => name);

      expect([...new Set(unlisted)].filter((name) => !MEASURES.has(name))).toEqual([]);
      expect([...MEASURES].filter((name) => !unlisted.includes(name))).toEqual([]);
    });

    it("withholds a prompt's version with the attribute that names it", () => {
      const withheld = (...hiddenAttributes: string[]) =>
        (LWQL_VIEW_CATALOG.find(({ name }) => name === "traces")?.columns ?? [])
          .filter((column) => isAttributeColumnWithheld({ column, hiddenAttributes }))
          .map(({ name }) => name)
          .filter((name) => name.startsWith("LastUsedPrompt"));

      expect(withheld("langwatch.prompt.version.id")).toEqual(["LastUsedPromptVersionId"]);
      expect(withheld("langwatch.prompt.version.number")).toEqual(["LastUsedPromptVersionNumber"]);
      expect(withheld("langwatch.prompt.handle")).toHaveLength(3);
    });
  });
});

describe("isAttributeHidden", () => {
  it("matches a key, a wildcard and a record the key is nested in", () => {
    const hiddenAttributes = ["acme.payroll.*", "profile"];

    expect(isAttributeHidden({ key: "acme.payroll.amount", hiddenAttributes })).toBe(true);
    expect(isAttributeHidden({ key: "profile.age", hiddenAttributes })).toBe(true);
    expect(isAttributeHidden({ key: "acme.plan", hiddenAttributes })).toBe(false);
    expect(isAttributeHidden({ key: "profiles", hiddenAttributes })).toBe(false);
  });
});

describe("isNestedValueHidden", () => {
  const isHidden = (value: string, ...hiddenAttributes: string[]) =>
    isNestedValueHidden({ key: "profile", value, hiddenAttributes });

  it("compares whole keys, wherever in the object they are", () => {
    expect(isHidden('{"age":42}', "profile.age")).toBe(true);
    expect(isHidden('{"owner":{"age" : 42}}', "profile.owner.age")).toBe(true);
    expect(isHidden('{"message":"age","language":"en"}', "profile.age")).toBe(false);
    expect(isHidden('{"note":"\\"age\\":1"}', "profile.age")).toBe(false);
    expect(isHidden('{"age":42}', "account.age")).toBe(false);
    expect(isHidden("age: 42", "profile.age")).toBe(false);
    expect(isHidden('\n\t{"age":42}', "profile.age")).toBe(true);
  });

  it("follows a wildcard, and counts a key written with an escape as a match", () => {
    expect(isHidden('{"home_address":"x"}', "profile.*_address")).toBe(true);
    expect(isHidden('{"address_line":"x"}', "profile.*_address")).toBe(false);
    expect(isHidden('{"city":"Utrecht"}', "profile.*")).toBe(true);
    expect(isHidden('{"\\u0061ge":42}', "profile.age")).toBe(true);
  });
});

describe("scopeLangWatchQL with hidden attributes", () => {
  describe("given a caller with none, or a statement that names no attribute map", () => {
    /** @scenario "A statement is sent as written when no attribute is restricted from the caller" */
    it("returns the statement byte for byte", () => {
      const named = "SELECT  Attributes['a']\nFROM traces -- as written";
      const unnamed = "WITH traces AS (SELECT 1 AS n)\nSELECT  n FROM traces";
      const plain = "SELECT count() FROM traces  WHERE OccurredAt >= today()";

      expect(scope(named, [])).toBe(named);
      expect(scope(unnamed)).toBe(unnamed);
      expect(scope(plain)).toBe(plain);
    });
  });

  describe("given a statement that bounds a view's time and reads its map", () => {
    /** @scenario "A time bound still limits what is read when attributes are withheld" */
    it("repeats the bound around the view, so the floored view still answers it", () => {
      const sql = "SELECT SpanAttributes FROM spans WHERE StartTime >= toDateTime('2026-03-01')";
      const scoped = scope(sql);
      const floored = floorLangWatchQLDedup({
        sql: scoped,
        database: "analytics",
        views: LWQL_VIEW_CATALOG,
      });

      expect(SHIPPED_LWQL_DEDUP).toBeDefined();
      expect(scoped).toContain("StartTime >= (toDateTime('2026-03-01'))) AS spans WHERE");
      expect(
        floorLangWatchQLDedup({ sql, database: "analytics", views: LWQL_VIEW_CATALOG }),
      ).toContain("spans__floor");
      expect(floored).toContain("spans__floor");
    });
  });

  describe("given a statement whose names the rewrite would change", () => {
    /** @scenario "A statement the rewrite cannot keep safe is refused" */
    it("refuses columns named by position, and a WITH by the view's name", () => {
      const positional = refusalOf("SELECT Attributes FROM traces AS t (Attributes, b)");
      const shadowed = refusalOf(
        "SELECT Attributes FROM traces WHERE TraceId IN (WITH traces AS (SELECT 'a' AS id) SELECT id FROM traces)",
      );

      expect(positional).toMatchObject({
        code: new LangWatchQLTableModifierError({ modifiers: [] }).code,
      });
      expect(shadowed).toBeInstanceOf(LangWatchQLShadowedViewError);
    });
  });
});
