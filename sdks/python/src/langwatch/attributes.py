"""OpenTelemetry metadata key name constants."""


class AttributeKey:
    """Attribute names organized by category. They come from the OpenTelemetry Spec https://opentelemetry.io/docs/specs/semconv/, version 1.32.0"""

    # Service attributes (OpenTelemetry Spec) - https://opentelemetry.io/docs/specs/semconv/attributes-registry/service/
    ServiceName = "service.name"
    ServiceVersion = "service.version"
    ServiceNamespace = "service.namespace"
    ServiceInstanceId = "service.instance.id"

    # Server attributes (OpenTelemetry Spec) - https://opentelemetry.io/docs/specs/semconv/attributes-registry/server/
    ServerAddress = "server.address"
    ServerPort = "server.port"

    # User attributes (OpenTelemetry Spec) - https://opentelemetry.io/docs/specs/semconv/attributes-registry/user/
    UserId = "user.id"
    UserEmail = "user.email"
    UserFullName = "user.full_name"
    UserHash = "user.email"
    UserName = "user.name"
    UserRoles = "user.roles"

    # Error attributes (OpenTelemetry Spec) - https://opentelemetry.io/docs/specs/semconv/attributes-registry/error/
    ErrorType = "error.type"
    ExceptionMessage = "exception.message"
    ExceptionStacktrace = "exception.stacktrace"
    ErrorStack = "error.stack"

    # GenAI (OpenTelemetry Spec) - https://opentelemetry.io/docs/specs/semconv/attributes-registry/gen-ai/
    GenAIAgentDescription = "gen_ai.agent.description"
    GenAIAgentId = "gen_ai.agent.id"
    GenAIAgentName = "gen_ai.agent.name"
    GenAIOperationName = "gen_ai.operation.name"
    GenAIOutputType = "gen_ai.output.type"
    GenAIRequestChoiceCount = "gen_ai.request.choice.count"
    GenAIRequestEncodingFormats = "gen_ai.request.encoding_formats"
    GenAIRequestFrequencyPenalty = "gen_ai.request.frequency_penalty"
    GenAIRequestMaxTokens = "gen_ai.request.max_tokens"
    GenAIRequestModel = "gen_ai.request.model"
    GenAIRequestPresencePenalty = "gen_ai.request.presence_penalty"
    GenAIRequestSeed = "gen_ai.request.seed"
    GenAIRequestStopSequences = "gen_ai.request.stop_sequences"
    GenAIRequestTemperature = "gen_ai.request.temperature"
    GenAIRequestTopK = "gen_ai.request.top_k"
    GenAIRequestTopP = "gen_ai.request.top_p"
    GenAIResponseFinishReasons = "gen_ai.response.finish_reasons"
    GenAIResponseId = "gen_ai.response.id"
    GenAIResponseModel = "gen_ai.response.model"
    GenAISystem = "gen_ai.system"
    GenAITokenType = "gen_ai.token.type"
    GenAIToolCallId = "gen_ai.tool.call.id"
    GenAIToolName = "gen_ai.tool.name"
    GenAIToolType = "gen_ai.tool.type"
    GenAIUsageInputTokens = "gen_ai.usage.input_tokens"
    GenAIUsageOutputTokens = "gen_ai.usage.output_tokens"

    # LangWatch
    LangWatchSpanType = "langwatch.span.type"
    LangWatchRAGContexts = "langwatch.rag_contexts"
    LangWatchInput = "langwatch.input"
    LangWatchSDKVersion = "langwatch.sdk.version"
    LangWatchSDKName = "langwatch.sdk.name"
    LangWatchSDKLanguage = "langwatch.sdk.language"
    LangWatchOutput = "langwatch.output"
    LangWatchTimestamps = "langwatch.timestamps"
    LangWatchParams = "langwatch.params"
    LangWatchMetrics = "langwatch.metrics"
    LangWatchCustomerId = "langwatch.customer.id"
    LangWatchThreadId = "langwatch.thread.id"
    LangWatchSessionId = "langwatch.session.id"  # Groups a coding agent's runs into one session
    LangWatchConversationEnded = "langwatch.conversation.ended"  # True on a span ends its conversation
    LangWatchEventEvaluationCustom = "langwatch.evaluation.custom"  # read by LangWatch, no longer sent

    # OpenTelemetry's GenAI evaluation event, and LangWatch's extension of it
    GenAIEvaluationResult = "gen_ai.evaluation.result"
    GenAIEvaluationName = "gen_ai.evaluation.name"
    GenAIEvaluationScoreValue = "gen_ai.evaluation.score.value"
    GenAIEvaluationScoreLabel = "gen_ai.evaluation.score.label"
    GenAIEvaluationExplanation = "gen_ai.evaluation.explanation"
    LangWatchEvaluationId = "langwatch.evaluation.id"
    LangWatchEvaluationType = "langwatch.evaluation.type"
    LangWatchEvaluationStatus = "langwatch.evaluation.status"
    LangWatchEvaluationPassed = "langwatch.evaluation.passed"
    LangWatchEvaluationIsGuardrail = "langwatch.evaluation.is_guardrail"
    LangWatchEvaluationCostAmount = "langwatch.evaluation.cost.amount"
    LangWatchEvaluationCostCurrency = "langwatch.evaluation.cost.currency"
    LangWatchEventEvaluationLog = "langwatch.evaluation.log"

    # LangWatch Prompt attributes
    LangWatchPromptId = "langwatch.prompt.id"
    LangWatchPromptHandle = "langwatch.prompt.handle"
    LangWatchPromptVersionId = "langwatch.prompt.version.id"
    LangWatchPromptVersionNumber = "langwatch.prompt.version.number"
    LangWatchPromptVariables = "langwatch.prompt.variables"
    LangWatchPromptSelectedId = "langwatch.prompt.selected.id"

    # Deprecated attributes
    DeprecatedTraceId = "deprecated.trace.id"
    DeprecatedSpanId = "deprecated.span.id"
