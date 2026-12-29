package esimport

import (
	"errors"
	"math"
	"slices"
	"strings"
)

// errNoSpans is a trace that holds neither spans nor an input or output to make one from.
var errNoSpans = errors.New("the trace has no spans, input or output")

// converted is one trace in the shape POST /api/trace-import takes.
type converted struct {
	traceID            string
	startedAt          int64
	body               object
	skippedEvaluations int
}

// convert reads one document of a search-traces index, as LangWatch 1.x and 2.x wrote it. With
// plain set, chat messages travel as JSON: the second try for a trace whose messages were refused.
func convert(document object, plain bool) (converted, error) {
	out := converted{traceID: textOf(document["trace_id"])}
	if out.traceID == "" {
		return out, errors.New("the document has no trace_id")
	}
	started, ok := firstMillis(objectOf(document["timestamps"])["started_at"])
	if !ok {
		return out, errors.New("the trace has no start time")
	}
	reader := traceReader{traceID: out.traceID, startedAt: started, plain: plain}
	spans := reader.spans(document)
	if len(spans) == 0 {
		return out, errNoSpans
	}
	evaluations, skipped := reader.evaluations(listOf(document["evaluations"]))
	out.startedAt, out.skippedEvaluations = firstStart(spans), skipped
	out.body = object{
		"trace_id":    out.traceID,
		"spans":       spans,
		"metadata":    metadataOf(objectOf(document["metadata"])),
		"evaluations": evaluations,
		"events":      reader.events(listOf(document["events"])),
	}
	if expected := objectOf(document["expected_output"])["value"]; !isEmpty(expected) {
		out.body["expected_output"] = textOf(expected)
	}
	return out, nil
}

// firstStart is what LangWatch takes as the start of a trace: that of its earliest span.
func firstStart(spans []any) int64 {
	first := int64(math.MaxInt64)
	for _, span := range spans {
		at, _ := objectOf(objectOf(span)["timestamps"])["started_at"].(int64)
		first = min(first, at)
	}
	return first
}

type traceReader struct {
	traceID   string
	startedAt int64
	plain     bool
}

func (r traceReader) spans(document object) []any {
	out := []any{}
	for _, raw := range listOf(document["spans"]) {
		if span := objectOf(raw); span != nil {
			out = append(out, r.span(span))
		}
	}
	if len(out) == 0 && (document["input"] != nil || document["output"] != nil) {
		out = append(out, r.wholeTrace(document))
	}
	return out
}

// wholeTrace stands in for the spans of a trace that kept only its own input and output.
func (r traceReader) wholeTrace(document object) object {
	metrics := objectOf(document["metrics"])
	total, _ := numberOf(metrics["total_time_ms"])
	out := r.span(object{
		"span_id": derivedID(r.traceID, "trace")[:16],
		"type":    "span",
		"name":    "trace",
		"error":   document["error"],
		"metrics": object{
			"prompt_tokens": metrics["prompt_tokens"], "completion_tokens": metrics["completion_tokens"],
			"cost": metrics["total_cost"], "tokens_estimated": metrics["tokens_estimated"],
		},
		"timestamps": object{"started_at": number(r.startedAt), "finished_at": number(r.startedAt + int64(total))},
	})
	// Not through span: its values are JSON in a text, these are the text itself.
	put(out, "input", plainText(document["input"]))
	put(out, "output", plainText(document["output"]))
	return out
}

func plainText(value any) any {
	text := objectOf(value)["value"]
	if isEmpty(text) {
		return nil
	}
	return object{"type": "raw", "value": textOf(text)}
}

var spanTypes = []string{
	"span", "llm", "chain", "tool", "agent", "rag", "guardrail", "evaluation", "workflow", "component",
	"module", "server", "client", "producer", "consumer", "task", "unknown",
}

func (r traceReader) span(raw object) object {
	kind := textOf(raw["type"])
	if !slices.Contains(spanTypes, kind) {
		kind = "span"
	}
	out := object{
		"span_id":    firstText(raw["span_id"], raw["id"]),
		"trace_id":   r.traceID,
		"type":       kind,
		"timestamps": r.spanTimes(objectOf(raw["timestamps"])),
	}
	if out["span_id"] == "" {
		out["span_id"] = derivedID(r.traceID, compactJSON(raw))[:16]
	}
	put(out, "parent_id", textOf(raw["parent_id"]))
	put(out, "name", textOf(raw["name"]))
	put(out, "input", r.value(raw["input"]))
	put(out, "output", r.value(raw["output"]))
	put(out, "error", errorOf(raw["error"]))
	put(out, "metrics", spanMetrics(objectOf(raw["metrics"])))
	put(out, "params", spanParams(objectOf(raw["params"])))
	switch kind {
	case "llm":
		put(out, "vendor", textOf(raw["vendor"]))
		put(out, "model", textOf(raw["model"]))
	case "rag":
		out["contexts"] = contextsOf(listOf(raw["contexts"]))
	}
	return out
}

// put leaves an empty value out, which the import reads as absent.
func put(target object, key string, value any) {
	if asObject, ok := value.(map[string]any); isEmpty(value) || (ok && len(asObject) == 0) {
		return
	}
	target[key] = value
}

func (r traceReader) spanTimes(raw object) object {
	started, ok := millisOf(raw["started_at"])
	if !ok {
		started = r.startedAt
	}
	finished, _ := millisOf(raw["finished_at"])
	out := object{"started_at": started, "finished_at": max(started, finished)}
	if first, ok := millisOf(raw["first_token_at"]); ok {
		out["first_token_at"] = first
	}
	return out
}

func errorOf(value any) object {
	raw := objectOf(value)
	message := textOf(raw["message"])
	if raw["has_error"] != true && message == "" {
		return nil
	}
	stack := []string{}
	switch typed := raw["stacktrace"].(type) {
	case []any:
		for _, line := range typed {
			stack = append(stack, textOf(line))
		}
	case string:
		stack = append(stack, typed)
	}
	return object{"has_error": true, "message": message, "stacktrace": stack}
}

func spanMetrics(raw object) object {
	out := object{}
	for _, key := range []string{
		"prompt_tokens", "completion_tokens", "reasoning_tokens", "cache_read_input_tokens",
		"cache_creation_input_tokens", "cost",
	} {
		if value, ok := numberOf(raw[key]); ok {
			out[key] = value
		}
	}
	if estimated, ok := raw["tokens_estimated"].(bool); ok {
		out["tokens_estimated"] = estimated
	}
	return out
}

// spanParams drops the search helper 2.x kept beside the params.
func spanParams(raw object) object {
	out := object{}
	for key, value := range raw {
		if key != "_keys" && value != nil {
			out[key] = value
		}
	}
	return out
}

func contextsOf(raw []any) []any {
	out := []any{}
	for _, entry := range raw {
		chunk := objectOf(entry)
		if chunk == nil || chunk["content"] == nil {
			continue
		}
		context := object{"content": chunk["content"]}
		if _, isNumber := numberOf(chunk["content"]); isNumber {
			context["content"] = textOf(chunk["content"])
		}
		put(context, "document_id", textOf(chunk["document_id"]))
		put(context, "chunk_id", textOf(chunk["chunk_id"]))
		out = append(out, context)
	}
	return out
}

// evaluations keeps those that finished; one still scheduled or running never will.
func (r traceReader) evaluations(raw []any) (out []any, skipped int) {
	out = []any{}
	for _, entry := range raw {
		evaluation := objectOf(entry)
		status := textOf(evaluation["status"])
		if evaluation == nil || status == "scheduled" || status == "in_progress" {
			skipped++
			continue
		}
		out = append(out, r.evaluation(evaluation, status))
	}
	return out, skipped
}

func (r traceReader) evaluation(raw object, status string) object {
	evaluator := firstText(raw["evaluator_id"], raw["check_id"])
	name := firstText(raw["name"], raw["check_name"], evaluator, "evaluation")
	out := object{"evaluation_id": r.evaluationID(raw, evaluator), "name": name}
	put(out, "evaluator_id", evaluator)
	put(out, "type", firstText(raw["type"], raw["check_type"]))
	if slices.Contains([]string{"processed", "skipped", "error"}, status) {
		out["status"] = status
	}
	for _, key := range []string{"span_id", "evaluation_thread_id", "label", "details"} {
		put(out, key, textOf(raw[key]))
	}
	for _, key := range []string{"passed", "is_guardrail"} {
		if value, ok := raw[key].(bool); ok {
			out[key] = value
		}
	}
	if score, ok := numberOf(raw["score"]); ok {
		out["score"] = score
	}
	put(out, "inputs", objectOf(raw["inputs"]))
	put(out, "error", errorOf(raw["error"]))
	put(out, "timestamps", evaluationTimes(objectOf(raw["timestamps"])))
	return out
}

// hashedID starts the id version 2 gave an evaluation that was sent without one: a hash of its
// content alone.
const hashedID = "eval_md5_"

// evaluationID keeps the document's own id, unless other traces may have the same one: a hash of
// its content, or in version 1 the name of its evaluator. Those get one made from the trace.
func (r traceReader) evaluationID(raw object, evaluator string) string {
	own := textOf(raw["evaluation_id"])
	if strings.HasPrefix(own, hashedID) {
		return "eval_" + derivedID(r.traceID, own)
	}
	if own != "" && own != evaluator {
		return own
	}
	return "eval_" + derivedID(r.traceID, textOf(raw["span_id"]), evaluator, textOf(raw["name"]))
}

func evaluationTimes(raw object) object {
	out := object{}
	if started, ok := millisOf(raw["started_at"]); ok {
		out["started_at"] = started
	}
	if finished, ok := firstMillis(raw["finished_at"], raw["updated_at"], raw["inserted_at"]); ok {
		out["finished_at"] = finished
	}
	return out
}

func (r traceReader) events(raw []any) []any {
	out := []any{}
	for _, entry := range raw {
		event := objectOf(entry)
		kind := textOf(event["event_type"])
		if kind == "" {
			continue
		}
		id := textOf(event["event_id"])
		if id == "" {
			id = "event_" + derivedID(r.traceID, compactJSON(event))
		}
		out = append(out, object{
			"event_id": id, "event_type": kind, "metrics": eventMetrics(event["metrics"]),
			"event_details": eventDetails(event["event_details"]), "timestamp": r.eventTime(event),
		})
	}
	return out
}

func (r traceReader) eventTime(event object) int64 {
	times := objectOf(event["timestamps"])
	if at, ok := firstMillis(times["started_at"], times["inserted_at"]); ok {
		return at
	}
	return r.startedAt
}

func eventMetrics(raw any) object {
	out := object{}
	eachPair(raw, func(key string, value any) {
		if score, ok := numberOf(value); ok {
			out[key] = score
		}
	})
	return out
}

func eventDetails(raw any) object {
	out := object{}
	eachPair(raw, func(key string, value any) {
		if value != nil {
			out[key] = textOf(value)
		}
	})
	return out
}

// eachPair reads the key and value list an index keeps, or the plain object before it.
func eachPair(value any, visit func(key string, value any)) {
	if list, ok := value.([]any); ok {
		for _, entry := range list {
			pair := objectOf(entry)
			if key := textOf(pair["key"]); key != "" {
				visit(key, pair["value"])
			}
		}
		return
	}
	for key, entry := range objectOf(value) {
		visit(key, entry)
	}
}
