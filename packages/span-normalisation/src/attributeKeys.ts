/**
 * Canonical attribute key constants. These constants provide a single source of truth for all
 * attribute keys used in the canonicalization process, reducing magic strings and improving
 * maintainability.
 */
export const ATTR_KEYS = {
  // Span type
  SPAN_TYPE: "langwatch.span.type",

  // GenAI canonical attributes
  GEN_AI_OPERATION_NAME: "gen_ai.operation.name",
  GEN_AI_PROVIDER_NAME: "gen_ai.provider.name",
  GEN_AI_REQUEST_MODEL: "gen_ai.request.model",
  GEN_AI_RESPONSE_MODEL: "gen_ai.response.model",
  GEN_AI_RESPONSE_ID: "gen_ai.response.id",
  GEN_AI_RESPONSE_FINISH_REASONS: "gen_ai.response.finish_reasons",
  GEN_AI_SYSTEM_INSTRUCTIONS: "gen_ai.system_instructions",
  GEN_AI_REQUEST_TEMPERATURE: "gen_ai.request.temperature",
  GEN_AI_REQUEST_MAX_TOKENS: "gen_ai.request.max_tokens",
  GEN_AI_REQUEST_TOP_P: "gen_ai.request.top_p",
  GEN_AI_REQUEST_FREQUENCY_PENALTY: "gen_ai.request.frequency_penalty",
  GEN_AI_REQUEST_PRESENCE_PENALTY: "gen_ai.request.presence_penalty",
  GEN_AI_REQUEST_SEED: "gen_ai.request.seed",
  GEN_AI_REQUEST_STOP_SEQUENCES: "gen_ai.request.stop_sequences",
  GEN_AI_REQUEST_CHOICE_COUNT: "gen_ai.request.choice.count",
  // Reasoning effort knob (OpenAI low|medium|high; Anthropic emits it as
  // `effort`, e.g. xhigh, on its claude_code api_request events).
  GEN_AI_REQUEST_REASONING_EFFORT: "gen_ai.request.reasoning_effort",
  // Whether the request was made in streaming mode (OTel GenAI semconv v1.41).
  GEN_AI_REQUEST_STREAM: "gen_ai.request.stream",
  GEN_AI_INPUT_MESSAGES: "gen_ai.input.messages",
  GEN_AI_OUTPUT_MESSAGES: "gen_ai.output.messages",
  GEN_AI_OUTPUT_TYPE: "gen_ai.output.type",
  GEN_AI_USAGE_INPUT_TOKENS: "gen_ai.usage.input_tokens",
  GEN_AI_USAGE_OUTPUT_TOKENS: "gen_ai.usage.output_tokens",
  GEN_AI_USAGE_PROMPT_TOKENS: "gen_ai.usage.prompt_tokens",
  GEN_AI_USAGE_COMPLETION_TOKENS: "gen_ai.usage.completion_tokens",
  GEN_AI_USAGE_TOTAL_TOKENS: "gen_ai.usage.total_tokens",
  // Reasoning output tokens (OTel GenAI semconv v1.41). Supersedes the legacy
  // gen_ai.usage.reasoning_tokens; canonicalised onto it so downstream
  // metric/cost mapping keeps reading one key.
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS: "gen_ai.usage.reasoning.output_tokens",
  // Time to first streamed chunk, a duration in SECONDS (OTel GenAI semconv
  // v1.41). Canonicalised onto gen_ai.server.time_to_first_token (in ms).
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK: "gen_ai.response.time_to_first_chunk",
  // Time to first token in milliseconds, relative to the span start.
  GEN_AI_SERVER_TIME_TO_FIRST_TOKEN: "gen_ai.server.time_to_first_token",
  // Vercel AI SDK time to first token, a duration in milliseconds.
  AI_RESPONSE_MS_TO_FIRST_CHUNK: "ai.response.msToFirstChunk",
  GEN_AI_CONVERSATION_ID: "gen_ai.conversation.id",
  GEN_AI_AGENT_ID: "gen_ai.agent.id",
  GEN_AI_AGENT_DESCRIPTION: "gen_ai.agent.description",
  GEN_AI_DATA_SOURCE_ID: "gen_ai.data_source.id",
  GEN_AI_TOOL_DEFINITIONS: "gen_ai.tool.definitions",

  // GenAI agent attributes (OTel semconv)
  GEN_AI_AGENT_VERSION: "gen_ai.agent.version",

  // A2A (Agent2Agent) call attributes, as A2A instrumentations emit them
  A2A_METHOD: "a2a.method",
  A2A_CONTEXT_ID: "a2a.context.id",
  A2A_TASK_ID: "a2a.task.id",
  A2A_TASK_STATE: "a2a.task.state",
  A2A_AGENT_NAME: "a2a.agent.name",
  A2A_AGENT_CARD_NAME: "a2a.agent.card.name",
  A2A_AGENT_CARD_NAME_SNAKE: "a2a.agent_card.name",

  // RPC attributes (OTel semconv)
  RPC_METHOD: "rpc.method",
  RPC_SERVICE: "rpc.service",

  // GenAI request attributes (OTel semconv)
  GEN_AI_REQUEST_TOP_K: "gen_ai.request.top_k",

  // GenAI tool attributes (OTel semconv)
  GEN_AI_TOOL_CALL_ID: "gen_ai.tool.call.id",
  GEN_AI_TOOL_NAME: "gen_ai.tool.name",
  GEN_AI_TOOL_DESCRIPTION: "gen_ai.tool.description",
  GEN_AI_TOOL_TYPE: "gen_ai.tool.type",
  GEN_AI_TOOL_CALL_ARGUMENTS: "gen_ai.tool.call.arguments",
  GEN_AI_TOOL_CALL_RESULT: "gen_ai.tool.call.result",

  // GenAI retrieval attributes (OTel semconv)
  GEN_AI_RETRIEVAL_DOCUMENTS: "gen_ai.retrieval.documents",
  GEN_AI_RETRIEVAL_QUERY_TEXT: "gen_ai.retrieval.query.text",

  // GenAI evaluation event attributes (OTel semconv)
  GEN_AI_EVALUATION_NAME: "gen_ai.evaluation.name",
  GEN_AI_EVALUATION_SCORE_LABEL: "gen_ai.evaluation.score.label",
  GEN_AI_EVALUATION_SCORE_VALUE: "gen_ai.evaluation.score.value",

  // Legacy GenAI attributes
  GEN_AI_PROMPT: "gen_ai.prompt",
  GEN_AI_COMPLETION: "gen_ai.completion",
  GEN_AI_AGENT: "gen_ai.agent",
  GEN_AI_AGENT_NAME: "gen_ai.agent.name",
  GEN_AI_SYSTEM: "gen_ai.system",

  // Vercel AI SDK attributes
  AI_PROMPT: "ai.prompt",
  AI_PROMPT_MESSAGES: "ai.prompt.messages",
  AI_RESPONSE: "ai.response",
  AI_RESPONSE_TEXT: "ai.response.text",
  AI_RESPONSE_OBJECT: "ai.response.object",
  AI_MODEL: "ai.model",
  AI_USAGE: "ai.usage",
  // Vercel AI SDK cache token details (flat-dotted; opencode and other AI-SDK embedders emit
  // these instead of gen_ai.usage.cache_*). cacheReadTokens and cacheWriteTokens live under
  // inputTokenDetails; cachedInputTokens is the older flat alias for the read count.
  AI_USAGE_INPUT_TOKENS: "ai.usage.inputTokens",
  AI_USAGE_CACHED_INPUT_TOKENS: "ai.usage.cachedInputTokens",
  AI_USAGE_CACHE_READ_TOKENS: "ai.usage.inputTokenDetails.cacheReadTokens",
  AI_USAGE_CACHE_WRITE_TOKENS: "ai.usage.inputTokenDetails.cacheWriteTokens",
  AI_USAGE_NO_CACHE_TOKENS: "ai.usage.inputTokenDetails.noCacheTokens",
  AI_USAGE_REASONING_TOKENS: "ai.usage.reasoningTokens",
  AI_TOOL_CALL: "ai.toolCall",
  AI_TOOL_CALL_NAME: "ai.toolCall.name",
  AI_TOOL_CALL_ARGS: "ai.toolCall.args",
  AI_TOOL_CALL_RESULT: "ai.toolCall.result",

  // OpenTelemetry LLM attributes
  LLM_MODEL_NAME: "llm.model_name",
  LLM_INPUT_MESSAGES: "llm.input_messages",
  LLM_OUTPUT_MESSAGES: "llm.output_messages",
  LLM_INVOCATION_PARAMETERS: "llm.invocation_parameters",
  LLM_REQUEST_TYPE: "llm.request.type",

  // Legacy/other attributes
  TYPE: "type",
  LANGWATCH_TYPE: "langwatch.type",
  OPERATION_NAME: "operation.name",
  AGENT_NAME: "agent.name",
  SYSTEM_NAME: "system.name",
  SERVICE_NAME: "service.name",
  SPAN_KIND: "span.kind",
  OTEL_SPAN_KIND: "otel.span.kind",
  INCOMING_SPAN_KIND: "incomingSpan.kind",

  // LangWatch cost and estimation attributes
  LANGWATCH_SPAN_COST: "langwatch.span.cost",
  // Marks LLM usage covered by a flat subscription rather than billed per
  // token. The receiver stamps it at resource level for coding-agent tools
  // on a bundled plan; an extractor (or instrumentation) sets it at span
  // level when a single call is known to be bundled (e.g. the codex account
  // provider). The span-level value wins over the resource-level default.
  LANGWATCH_COST_NON_BILLABLE: "langwatch.cost.non_billable",
  LANGWATCH_TOKENS_ESTIMATED: "langwatch.tokens.estimated",
  LANGWATCH_METRICS: "langwatch.metrics",
  // SDK span timing blob: { started_at, first_token_at, finished_at }
  // in unix epoch milliseconds.
  LANGWATCH_TIMESTAMPS: "langwatch.timestamps",
  LANGWATCH_MODEL_INPUT_COST_PER_TOKEN: "langwatch.model.inputCostPerToken",
  LANGWATCH_MODEL_OUTPUT_COST_PER_TOKEN: "langwatch.model.outputCostPerToken",
  LANGWATCH_MODEL_CACHE_READ_COST_PER_TOKEN: "langwatch.model.cacheReadCostPerToken",
  LANGWATCH_MODEL_CACHE_CREATION_COST_PER_TOKEN: "langwatch.model.cacheCreationCostPerToken",
  // The customer's own rate for an hour-long cache entry, which bills above a
  // short-lived one. Absent, hour-long writes price at the rate above.
  LANGWATCH_MODEL_CACHE_CREATION_1H_COST_PER_TOKEN: "langwatch.model.cacheCreation1hCostPerToken",

  // LangWatch attributes
  LANGWATCH_INPUT: "langwatch.input",
  LANGWATCH_OUTPUT: "langwatch.output",
  // The verbatim provider request/response bodies a Claude Code model call was folded from. The
  // light gen_ai.input.messages / gen_ai.completion give the readable chat view; these carry
  // the FULL payload (system prompt, every tool/skill schema, the whole message history with
  // cache_control markers) so a call's cache_creation / cache_read token counts can be traced
  // to what actually filled the prompt cache. Surfaced in the drawer's Span Attributes.
  CLAUDE_CODE_REQUEST_BODY: "langwatch.claude_code.request_body",
  CLAUDE_CODE_RESPONSE_BODY: "langwatch.claude_code.response_body",
  LANGWATCH_RESERVED_VALUE_TYPES: "langwatch.reserved.value_types",
  LANGWATCH_PARAMS: "langwatch.params",
  LANGWATCH_RAG_CONTEXTS: "langwatch.rag.contexts",
  LANGWATCH_RAG_CONTEXTS_LEGACY: "langwatch.rag_contexts",
  LANGWATCH_THREAD_ID: "langwatch.thread.id",
  /** A launcher's own session over the harness sessions it runs (coding agents). */
  LANGWATCH_SESSION_ID: "langwatch.session.id",
  LANGWATCH_THREAD_ID_LEGACY: "langwatch.thread_id",
  /** The reserved field a span sets to true when its conversation is over (online evaluations). */
  LANGWATCH_CONVERSATION_ENDED: "langwatch.conversation.ended",
  LANGWATCH_THREAD_ID_LEGACY_ROOT: "thread_id",
  LANGWATCH_USER_ID: "langwatch.user.id",
  LANGWATCH_USER_ID_LEGACY: "langwatch.user_id",
  LANGWATCH_USER_ID_LEGACY_ROOT: "user_id",
  LANGWATCH_CUSTOMER_ID: "langwatch.customer.id",
  LANGWATCH_CUSTOMER_ID_LEGACY: "langwatch.customer_id",
  LANGWATCH_CUSTOMER_ID_LEGACY_ROOT: "customer_id",
  LANGWATCH_LANGGRAPH_THREAD_ID: "langwatch.langgraph.thread_id",
  LANGWATCH_LANGGRAPH_NODE: "langwatch.langgraph.langgraph_node",
  LANGWATCH_LANGGRAPH_STEP: "langwatch.langgraph.langgraph_step",
  LANGWATCH_LABELS: "langwatch.labels",
  LANGWATCH_TAGS: "langwatch.tags", // Legacy/alternative name

  // LangWatch reserved attributes
  LANGWATCH_RESERVED_PII_REDACTION_STATUS: "langwatch.reserved.pii_redaction_status",
  LANGWATCH_RESERVED_PII_REDACTION_PARTIAL_SPAN_IDS:
    "langwatch.reserved.pii_redaction_partial_span_ids",
  LANGWATCH_RESERVED_PII_REDACTION_SKIPPED_SPAN_IDS:
    "langwatch.reserved.pii_redaction_skipped_span_ids",
  LANGWATCH_RESERVED_EVALUATIONS: "langwatch.reserved.evaluations",

  // Error attributes
  ERROR_TYPE: "error.type",
  ERROR_MESSAGE: "error.message",
  ERROR_HAS_ERROR: "error.has_error",
  EXCEPTION_TYPE: "exception.type",
  EXCEPTION_MESSAGE: "exception.message",
  STATUS_MESSAGE: "status.message",
  SPAN_ERROR_HAS_ERROR: "span.error.has_error",
  SPAN_ERROR_MESSAGE: "span.error.message",

  // Output attributes
  OUTPUT: "output",
  OUTPUT_VALUE: "output.value",

  // Input attributes
  INPUT: "input",
  INPUT_VALUE: "input.value",

  // Traceloop attributes
  TRACELOOP_SPAN_KIND: "traceloop.span.kind",
  TRACELOOP_ENTITY_INPUT: "traceloop.entity.input",
  TRACELOOP_ENTITY_OUTPUT: "traceloop.entity.output",

  // OpenInference attributes
  OPENINFERENCE_SPAN_KIND: "openinference.span.kind",
  OPENINFERENCE_USER_ID: "user.id",
  OPENINFERENCE_SESSION_ID: "session.id",
  OPENINFERENCE_TAG_TAGS: "tag.tags",
  // OpenInference token-usage attributes (llm.token_count.*) — emitted by
  // openinference.instrumentation.{openai,anthropic,langchain,...}.
  // Mapped to canonical gen_ai.usage.* by OpenInferenceExtractor.
  OPENINFERENCE_LLM_TOKEN_COUNT_PROMPT: "llm.token_count.prompt",
  OPENINFERENCE_LLM_TOKEN_COUNT_COMPLETION: "llm.token_count.completion",
  OPENINFERENCE_LLM_TOKEN_COUNT_TOTAL: "llm.token_count.total",
  OPENINFERENCE_LLM_TOKEN_COUNT_COMPLETION_DETAILS_REASONING:
    "llm.token_count.completion_details.reasoning",
  OPENINFERENCE_LLM_TOKEN_COUNT_PROMPT_DETAILS_CACHE_READ:
    "llm.token_count.prompt_details.cache_read",
  OPENINFERENCE_LLM_TOKEN_COUNT_PROMPT_DETAILS_CACHE_WRITE:
    "llm.token_count.prompt_details.cache_write",

  // Haystack attributes
  RETRIEVAL_DOCUMENTS: "retrieval.documents",

  // Logfire attributes
  RAW_INPUT: "raw_input",

  // Extended GenAI usage tokens
  GEN_AI_USAGE_REASONING_TOKENS: "gen_ai.usage.reasoning_tokens",
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS: "gen_ai.usage.cache_read.input_tokens",
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS: "gen_ai.usage.cache_creation.input_tokens",
  // Anthropic's per-TTL cache-creation split (usage.cache_creation.
  // ephemeral_5m_input_tokens / ephemeral_1h_input_tokens in the response
  // body). The TTL is what decides the write's price, 5m bills at 1.25x base
  // input, 1h at 2x, so the split, not just the total, is what tells a
  // reader which cache a session is paying for.
  GEN_AI_USAGE_CACHE_CREATION_5M_INPUT_TOKENS: "gen_ai.usage.cache_creation_5m.input_tokens",
  GEN_AI_USAGE_CACHE_CREATION_1H_INPUT_TOKENS: "gen_ai.usage.cache_creation_1h.input_tokens",
  // The flat cache-read count the LangWatch SDKs and older Mastra releases send.
  GEN_AI_USAGE_CACHED_INPUT_TOKENS: "gen_ai.usage.cached_input_tokens",
  // Older OpenLLMetry and Strands releases' cache counts.
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS_LEGACY: "gen_ai.usage.cache_read_input_tokens",
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS_LEGACY: "gen_ai.usage.cache_creation_input_tokens",
  GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS_LEGACY: "gen_ai.usage.cache_write_input_tokens",
  // The Claude SDK's cache-write count. It sends the input count with the cache
  // reads and writes included.
  GEN_AI_USAGE_CACHE_WRITE_INPUT_TOKENS: "gen_ai.usage.cache_write.input_tokens",

  // Claude SDK and Claude API spans (platform.claude.com OpenTelemetry reference)
  ANTHROPIC_REQUEST_ID: "anthropic.request.id",
  ANTHROPIC_TOOL_RESULT_CONTENT: "anthropic.tool_result.content",
  ANTHROPIC_USAGE_COMPACTION_INPUT_TOKENS: "anthropic.usage.compaction.input_tokens",
  ANTHROPIC_USAGE_COMPACTION_OUTPUT_TOKENS: "anthropic.usage.compaction.output_tokens",
  ANTHROPIC_USAGE_CACHE_CREATION_5M_INPUT_TOKENS:
    "anthropic.usage.cache_creation.ephemeral_5m_input_tokens",
  ANTHROPIC_USAGE_CACHE_CREATION_1H_INPUT_TOKENS:
    "anthropic.usage.cache_creation.ephemeral_1h_input_tokens",

  // Audio usage measures the gateway emits: characters synthesized by a
  // TTS call and seconds of audio transcribed by an STT call — the units
  // character- and duration-priced audio models bill by.
  GEN_AI_USAGE_INPUT_CHARS: "gen_ai.usage.input_chars",
  GEN_AI_USAGE_AUDIO_SECONDS: "gen_ai.usage.audio_seconds",
  // Audio token counts, which audio-native models bill several times above
  // text ($32 per million against $4 on gpt-realtime). Emitted DISJOINT from
  // the input/output token attributes, the same exclusive convention as the
  // cache buckets, so each token prices once.
  GEN_AI_USAGE_INPUT_AUDIO_TOKENS: "gen_ai.usage.input_audio_tokens",
  GEN_AI_USAGE_OUTPUT_AUDIO_TOKENS: "gen_ai.usage.output_audio_tokens",
  // Image token counts on the gateway's image_generation / image_edit spans,
  // which the token-billed image models price far above text ($30 to $40 per
  // million output image tokens on gpt-image). Emitted DISJOINT from the
  // input/output token attributes, so each token prices once. The image
  // count is observability only and prices nothing.
  GEN_AI_USAGE_INPUT_IMAGE_TOKENS: "gen_ai.usage.input_image_tokens",
  GEN_AI_USAGE_OUTPUT_IMAGE_TOKENS: "gen_ai.usage.output_image_tokens",
  GEN_AI_USAGE_IMAGE_COUNT: "gen_ai.usage.image_count",

  // Set by an extractor on a span whose token usage is a redundant copy of
  // another span's (e.g. codex emits one turn-rollup span AND a lower-level
  // response span carrying the SAME usage). The fold skips token/cost/cache
  // accumulation for marked spans so the trace total counts the usage once,
  // while the per-span detail still shows it on each span.
  LANGWATCH_RESERVED_SKIP_TOKEN_ACCUMULATION: "langwatch.reserved.skip_token_accumulation",
  // Set on a span whose usage restates model calls traced as their own spans (an agent's
  // total). The trace counts the larger of its reports and its calls, never both.
  LANGWATCH_RESERVED_USAGE_REPORT: "langwatch.reserved.usage_report",

  // Mastra attributes
  MASTRA_INPUT: "input",
  MASTRA_OUTPUT: "mastra.output",
  MASTRA_SPAN_TYPE: "mastra.span.type",
  MASTRA_AGENT_RUN_INPUT: "mastra.agent_run.input",
  MASTRA_AGENT_RUN_OUTPUT: "mastra.agent_run.output",
  MASTRA_MODEL_STEP_OUTPUT: "mastra.model_step.output",
  MASTRA_METADATA_THREAD_ID: "mastra.metadata.threadId",
  MASTRA_MODEL_STEP_INPUT: "mastra.model_step.input",
  MASTRA_METADATA_PREFIX: "mastra.metadata.",
} as const;

export const CLAUDE_CODE_LLM_REQUEST_SPAN_NAME = "claude_code.llm_request";
export const CODEX_TURN_SPAN_NAME = "session_task.turn";

export const SPAN_TYPE_TO_GEN_AI_OP: Record<string, string> = {
  llm: "chat",
  tool: "tool",
  agent: "agent",
  rag: "retrieval",
};
