package langwatch

import "go.opentelemetry.io/otel/attribute"

// LangWatch span/trace attribute keys.
//
// These mirror the TypeScript SDK's semconv/attributes.ts and the server's
// canonical ingestion keys (modules/trace/process adapters). Keys
// in the langwatch.* namespace are either owned by LangWatch or not yet part of
// the OpenTelemetry GenAI semantic conventions. GenAI semconv keys (gen_ai.*)
// come from go.opentelemetry.io/otel/semconv and are not duplicated here.
const (
	AttributeLangWatchInput        = attribute.Key("langwatch.input")
	AttributeLangWatchOutput       = attribute.Key("langwatch.output")
	AttributeLangWatchInstructions = attribute.Key("langwatch.instructions")
	AttributeLangWatchSpanType     = attribute.Key("langwatch.span.type")

	// AttributeLangWatchRAGContexts is the canonical RAG contexts key. The
	// pre-0.3 Go SDK emitted "langwatch.contexts", which the server does NOT
	// recognise — this is the corrected key, matching the TypeScript SDK and the
	// server's canonicalisation layer.
	AttributeLangWatchRAGContexts = attribute.Key("langwatch.rag.contexts")

	AttributeLangWatchMetrics    = attribute.Key("langwatch.metrics")
	AttributeLangWatchTimestamps = attribute.Key("langwatch.timestamps")
	AttributeLangWatchParams     = attribute.Key("langwatch.params")

	AttributeLangWatchSDKVersion  = attribute.Key("langwatch.sdk.version")
	AttributeLangWatchSDKName     = attribute.Key("langwatch.sdk.name")
	AttributeLangWatchSDKLanguage = attribute.Key("langwatch.sdk.language")

	// Trace-metadata reserved keys. The server hoists these from span level to
	// trace level (thread/user/customer identity, labels). They may also be set
	// inside the langwatch.metadata blob — see AttributeLangWatchMetadata.
	AttributeLangWatchThreadID   = attribute.Key("langwatch.thread.id")
	AttributeLangWatchUserID     = attribute.Key("langwatch.user.id")
	AttributeLangWatchCustomerID = attribute.Key("langwatch.customer.id")
	AttributeLangWatchLabels     = attribute.Key("langwatch.labels")

	// AttributeLangWatchMetadata is a JSON object whose reserved fields
	// (thread_id/user_id/customer_id/labels) are hoisted to trace identity and
	// whose remaining fields are hoisted as metadata.<key> trace attributes.
	AttributeLangWatchMetadata = attribute.Key("langwatch.metadata")

	// AttributeLangWatchTraceName is an explicit display name for the trace.
	AttributeLangWatchTraceName = attribute.Key("langwatch.trace.name")

	// MetadataPrefix namespaces custom trace metadata. The server hoists
	// metadata.<key> attributes to trace-level metadata. See SetTraceMetadata.
	MetadataPrefix = "metadata."

	// AttributeLangWatchEvaluationCustom names the span event older SDK versions
	// sent evaluations as. LangWatch still reads it; RecordEvaluation sends
	// EventGenAIEvaluationResult.
	AttributeLangWatchEvaluationCustom = attribute.Key("langwatch.evaluation.custom")

	// AttributeEvaluationPayload carries the JSON-encoded evaluation on the
	// older langwatch.evaluation.custom span event.
	AttributeEvaluationPayload = attribute.Key("json_encoded_event")

	// LangWatch's extension of the gen_ai.evaluation.result event, for what the
	// semantic conventions have no attribute for. See RecordEvaluation.
	AttributeLangWatchEvaluationID           = attribute.Key("langwatch.evaluation.id")
	AttributeLangWatchEvaluationType         = attribute.Key("langwatch.evaluation.type")
	AttributeLangWatchEvaluationStatus       = attribute.Key("langwatch.evaluation.status")
	AttributeLangWatchEvaluationPassed       = attribute.Key("langwatch.evaluation.passed")
	AttributeLangWatchEvaluationIsGuardrail  = attribute.Key("langwatch.evaluation.is_guardrail")
	AttributeLangWatchEvaluationCostAmount   = attribute.Key("langwatch.evaluation.cost.amount")
	AttributeLangWatchEvaluationCostCurrency = attribute.Key("langwatch.evaluation.cost.currency")

	// AttributeLangWatchEvent names the span event carrying a LangWatch tracked
	// event — user feedback or a product signal. See RecordEvent.
	AttributeLangWatchEvent = attribute.Key("langwatch.event")

	// Tracked-event attribute keys on the langwatch.event span event, matching
	// the server's track-event model: a classifying type, numeric measurements
	// under EventMetricsPrefix and free-text annotations under
	// EventDetailsPrefix.
	AttributeEventType = attribute.Key("event.type")
	EventMetricsPrefix = "event.metrics."
	EventDetailsPrefix = "event.details."

	// Prompt-span identity (mirrors python-sdk attributes.py LangWatchPrompt*).
	//
	// PromptID carries either a bare prompt id ("prompt_4RXLJtB9Cj-OA1BaLpxWc")
	// or — preferred for trace-UI navigation — the combined "<handle>:<version>"
	// form (e.g. "pizza-prompt:6"). The TS consumer findPromptReferenceInAncestors
	// reads PromptID for the "Open in Prompts" deep-link target.
	AttributeLangWatchPromptID            = attribute.Key("langwatch.prompt.id")
	AttributeLangWatchPromptHandle        = attribute.Key("langwatch.prompt.handle")
	AttributeLangWatchPromptVersionID     = attribute.Key("langwatch.prompt.version.id")
	AttributeLangWatchPromptVersionNumber = attribute.Key("langwatch.prompt.version.number")
	// AttributeLangWatchPromptSelectedID attaches the selected prompt to the
	// trace; if set on multiple spans, the last one wins.
	AttributeLangWatchPromptSelectedID = attribute.Key("langwatch.prompt.selected.id")
	// PromptVariables is a JSON string of shape {"type":"json","value":{...}}
	// — same envelope as RecordInput. Reserved for Prompt.compile +
	// PromptApiService.get spans.
	AttributeLangWatchPromptVariables = attribute.Key("langwatch.prompt.variables")
	// PromptDraft signals that the executed prompt config diverges from the
	// saved version named by PromptID/Handle/Version*. The base identity
	// fields stay populated as the resume target; the trace-UI consumer
	// adds an "(unsaved edits)" suffix to the "Open in Prompts" affordance.
	AttributeLangWatchPromptDraft = attribute.Key("langwatch.prompt.draft")
)

// GenAI attribute keys that the v1.41 semconv package does not declare — each
// one was checked against go.opentelemetry.io/otel/semconv/v1.41.0 and has no
// typed key or constructor there. They are declared once here so the provider
// instrumentations and the data-capture strip-list reference the same constant
// instead of re-typing the raw string. Keys that DO have a semconv constructor
// (e.g. gen_ai.usage.input_tokens, gen_ai.conversation.id,
// gen_ai.request.stream) are emitted via that constructor directly and are not
// duplicated here.
const (
	// AttributeGenAIRequestTools carries the request's tool/function definitions
	// as a JSON string (gen_ai.request.tools).
	AttributeGenAIRequestTools = attribute.Key("gen_ai.request.tools")
	// AttributeGenAIRequestParallelToolCalls records whether the request allowed
	// the model to emit tool calls in parallel
	// (gen_ai.request.parallel_tool_calls).
	AttributeGenAIRequestParallelToolCalls = attribute.Key("gen_ai.request.parallel_tool_calls")
	// AttributeGenAIRequestToolChoice carries the request's tool-choice
	// directive as a JSON string (gen_ai.request.tool_choice).
	AttributeGenAIRequestToolChoice = attribute.Key("gen_ai.request.tool_choice")
	// AttributeGenAIResponseStatus is the provider response status, e.g.
	// "completed" (gen_ai.response.status).
	AttributeGenAIResponseStatus = attribute.Key("gen_ai.response.status")
	// AttributeGenAIResponseEmbeddingsCount is the number of embedding vectors in
	// an embeddings response (gen_ai.response.embeddings_count).
	AttributeGenAIResponseEmbeddingsCount = attribute.Key("gen_ai.response.embeddings_count")
)

// EventGenAIEvaluationResult is OpenTelemetry's GenAI evaluation event, the span
// event RecordEvaluation sends. The v1.41 semconv package declares its
// attributes but not the event name.
const EventGenAIEvaluationResult = "gen_ai.evaluation.result"
