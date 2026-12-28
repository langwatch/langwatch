package cell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

const (
	onlineWithin   = 12 * time.Minute
	resendAfter    = 3 * time.Minute // a judged sample takes a minute; one still waiting is sent again
	onlineResends  = 2
	unjudgedWithin = 2 * time.Minute // how long the run waits for a case the old release never judges
)

// onlineTrace is one sent sample: the trace that holds it and the online evaluation that waits for it.
type onlineTrace struct{ trace, monitor string }

// onlineSample is one case's sample as it is sent.
type onlineSample struct {
	*seed.EvaluatorCase
	sample string
}

func (each onlineSample) key() EvaluatorKey {
	return EvaluatorKey{each.Type, seed.PlaceOnline, each.sample}
}

// onlineWait is what judgeOnline still waits for: every trace sent, by the sample it holds.
type onlineWait struct {
	waiting map[onlineTrace]onlineSample
	state   map[onlineTrace]string // the status of a run that has not ended
	resent  int
}

// judgeOnline sends one trace per sample and waits for the online evaluation of each.
func (product *evaluatorProduct) judgeOnline(ctx context.Context, cases []seed.EvaluatorCase, outcomes map[EvaluatorKey]EvaluatorOutcome) error {
	wait := onlineWait{waiting: map[onlineTrace]onlineSample{}, state: map[onlineTrace]string{}}
	for index := range cases {
		each := &cases[index]
		if !slices.Contains(product.places(each), seed.PlaceOnline) {
			continue
		}
		for _, sample := range seed.EvaluatorSamples {
			if err := product.sendSample(ctx, onlineSample{each, sample}, &wait); err != nil {
				return fmt.Errorf("%s: %w", each.Type, err)
			}
		}
	}
	started, rounds := time.Now(), 0
	var readErr error
	err := waitFor(ctx, onlineWithin, func() bool {
		var judged map[onlineTrace]EvaluatorOutcome
		if judged, readErr = product.onlineResults(ctx); readErr != nil {
			return false
		}
		wait.take(judged, outcomes)
		if rounds < onlineResends && time.Since(started) > time.Duration(rounds+1)*resendAfter {
			rounds++
			readErr = product.sendAgain(ctx, &wait)
		}
		return wait.done(time.Since(started))
	})
	wait.missing(outcomes)
	product.resent += wait.resent
	if err != nil && readErr != nil {
		return readErr
	}
	return nil // what never came stays missing, and the comparison names it
}

func (product *evaluatorProduct) sendSample(ctx context.Context, each onlineSample, wait *onlineWait) error {
	trace := labMetricsKey()
	call := restCall{http.MethodPost, "/api/otel/v1/traces", otlpOf(trace, traceOf(each.EvaluatorCase, trace, each.sample)), new(any)}
	if err := product.rest(ctx, call); err != nil {
		return err
	}
	wait.waiting[onlineTrace{trace, product.saved[each.Type].monitorID}] = each
	return nil
}

// sendAgain sends each sample still waiting as a new trace; the first of its traces that is judged counts.
func (product *evaluatorProduct) sendAgain(ctx context.Context, wait *onlineWait) error {
	for _, each := range wait.late() {
		if err := product.sendSample(ctx, each, wait); err != nil {
			return fmt.Errorf("%s again: %w", each.Type, err)
		}
		wait.resent++
	}
	return nil
}

// late are the samples still waiting that the release is expected to judge, each once.
func (wait *onlineWait) late() map[EvaluatorKey]onlineSample {
	late := map[EvaluatorKey]onlineSample{}
	for _, each := range wait.waiting {
		if each.Unjudged == "" {
			late[each.key()] = each
		}
	}
	return late
}

func (wait *onlineWait) done(waited time.Duration) bool {
	return len(wait.waiting) == 0 || (waited > unjudgedWithin && len(wait.late()) == 0)
}

// take keeps each ended run's outcome and stops waiting for every trace of that sample.
func (wait *onlineWait) take(judged map[onlineTrace]EvaluatorOutcome, outcomes map[EvaluatorKey]EvaluatorOutcome) {
	for sent, outcome := range judged {
		each, ok := wait.waiting[sent]
		if !ok {
			continue
		}
		if !slices.Contains(endedStatuses, outcome.Status) {
			wait.state[sent] = outcome.Status
			continue
		}
		outcomes[each.key()] = outcome
		maps.DeleteFunc(wait.waiting, func(_ onlineTrace, other onlineSample) bool { return other.key() == each.key() })
	}
}

// missing says of each sample that never came what the product knows of its run.
func (wait *onlineWait) missing(outcomes map[EvaluatorKey]EvaluatorOutcome) {
	for sent, each := range wait.waiting {
		detail := "trace " + sent.trace + " has no online evaluation run"
		if state := wait.state[sent]; state != "" {
			detail = "the online evaluation run of trace " + sent.trace + " is still " + state
		}
		outcomes[each.key()] = EvaluatorOutcome{Status: "missing", Detail: detail}
	}
}

var endedStatuses = []string{statusProcessed, "skipped", "error"}

// traceOf is a trace holding one sample where traceSource reads it.
func traceOf(each *seed.EvaluatorCase, trace, sample string) map[string]any {
	fields := maps.Clone(each.Sample(sample))
	if turns, ok := fields["conversation"].([]any); ok && len(turns) > 0 {
		if turn, ok := turns[0].(map[string]any); ok {
			maps.Copy(fields, turn)
		}
	}
	metadata := map[string]any{"labels": []string{caseLabel(each.Type)}, "thread_id": "thread-" + trace}
	now := time.Now().UnixMilli()
	// The product reads no contexts from a RAG span that lacks an input or an output.
	unread := map[string]any{"type": "text", "value": "not judged"}
	span := map[string]any{"type": "rag", "span_id": "span-" + trace, "name": "seed", "contexts": []any{}, "input": unread, "output": unread,
		"timestamps": map[string]int64{"started_at": now - 1000, "finished_at": now}}
	for field, value := range fields {
		switch field {
		case "conversation":
		case "input", "output":
			span[field] = map[string]any{"type": "text", "value": value}
		case "contexts":
			span[field] = chunksOf(value)
		default:
			metadata[field] = value
		}
	}
	return map[string]any{"trace_id": trace, "metadata": metadata, "spans": []any{span}}
}

// otlpOf is that trace as OTLP with an origin. The collector of 3.35.0 takes no origin, and a trace whose
// origin is resolved later can miss its online evaluation there without a word.
func otlpOf(trace string, body map[string]any) map[string]any {
	attribute := func(key string, value any) any {
		text, ok := value.(string)
		if !ok {
			data, _ := json.Marshal(value)
			text = string(data)
		}
		return map[string]any{"key": key, "value": map[string]string{"stringValue": text}}
	}
	metadata, _ := body["metadata"].(map[string]any)
	resource := []any{attribute("langwatch.origin", "application")}
	for _, name := range slices.Sorted(maps.Keys(metadata)) {
		key, reserved := map[string]string{"labels": "langwatch.labels", "thread_id": "langwatch.thread.id"}[name]
		if !reserved {
			key = "langwatch.metadata." + name
		}
		resource = append(resource, attribute(key, metadata[name]))
	}
	spans, _ := body["spans"].([]any)
	span, _ := spans[0].(map[string]any)
	attributes := []any{attribute("langwatch.span.type", span["type"]), attribute("langwatch.input", span["input"]),
		attribute("langwatch.output", span["output"]), attribute("langwatch.rag.contexts", span["contexts"])}
	times, _ := span["timestamps"].(map[string]int64)
	sent := map[string]any{"traceId": trace, "spanId": trace[:16], "name": span["name"], "kind": 1, "attributes": attributes,
		"startTimeUnixNano": itoa(int(times["started_at"])) + "000000", "endTimeUnixNano": itoa(int(times["finished_at"])) + "000000",
		"status": map[string]int{"code": 1}}
	return map[string]any{"resourceSpans": []any{map[string]any{"resource": map[string]any{"attributes": resource},
		"scopeSpans": []any{map[string]any{"scope": scope, "spans": []any{sent}}}}}}
}

func chunksOf(value any) []any {
	texts, _ := value.([]any)
	chunks := make([]any, 0, len(texts))
	for index, text := range texts {
		chunks = append(chunks, map[string]any{"document_id": "doc-" + itoa(index), "content": text})
	}
	return chunks
}

// onlineResults reads the project's online evaluation runs, ended or not, by trace and monitor.
func (product *evaluatorProduct) onlineResults(ctx context.Context) (map[onlineTrace]EvaluatorOutcome, error) {
	out, err := clickhouseQuery(ctx, product.stores.queryURL(""), fmt.Sprintf(`SELECT TraceId AS trace, EvaluatorId AS monitor, Status AS status,
		CAST(Passed AS Nullable(Bool)) AS passed, Score AS score, Label AS label, coalesce(Details, Error, '') AS details
		FROM evaluation_runs FINAL WHERE TenantId = '%s' FORMAT JSONEachRow`, product.projectID()))
	if err != nil {
		return nil, err
	}
	judged := map[onlineTrace]EvaluatorOutcome{}
	decoder := json.NewDecoder(strings.NewReader(out))
	for {
		var row struct {
			evaluateAnswer
			Trace, Monitor string
		}
		if err := decoder.Decode(&row); errors.Is(err, io.EOF) {
			return judged, nil
		} else if err != nil {
			return nil, fmt.Errorf("evaluation_runs: %w", err)
		}
		judged[onlineTrace{row.Trace, row.Monitor}] = row.outcome()
	}
}
