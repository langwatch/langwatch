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

const onlineWithin = 10 * time.Minute

// onlineTrace is one sent sample: the trace that holds it and the online evaluation that waits for it.
type onlineTrace struct{ trace, monitor string }

// judgeOnline sends one trace per sample and waits for the online evaluation of each.
func (product *evaluatorProduct) judgeOnline(ctx context.Context, cases []seed.EvaluatorCase, outcomes map[EvaluatorKey]EvaluatorOutcome) error {
	waiting := map[onlineTrace]EvaluatorKey{}
	for index := range cases {
		each := &cases[index]
		if !slices.Contains(product.places(each), seed.PlaceOnline) {
			continue
		}
		if err := product.sendSamples(ctx, each, waiting); err != nil {
			return fmt.Errorf("%s: %w", each.Type, err)
		}
	}
	for sent, key := range waiting {
		outcomes[key] = EvaluatorOutcome{Status: "missing", Detail: "no online evaluation of trace " + sent.trace}
	}
	var readErr error
	err := waitFor(ctx, onlineWithin, func() bool {
		var judged map[onlineTrace]EvaluatorOutcome
		if judged, readErr = product.onlineResults(ctx); readErr != nil {
			return false
		}
		takeJudged(waiting, judged, outcomes)
		return len(waiting) == 0
	})
	if err != nil && readErr != nil {
		return readErr
	}
	return nil // what never came stays missing, and the comparison names it
}

func (product *evaluatorProduct) sendSamples(ctx context.Context, each *seed.EvaluatorCase, waiting map[onlineTrace]EvaluatorKey) error {
	for _, sample := range seed.EvaluatorSamples {
		trace := "evaluators-" + labMetricsKey()[:24]
		if err := product.rest(ctx, restCall{http.MethodPost, "/api/collector", traceOf(each, trace, sample), new(any)}); err != nil {
			return err
		}
		waiting[onlineTrace{trace, product.saved[each.Type].monitorID}] = EvaluatorKey{each.Type, seed.PlaceOnline, sample}
	}
	return nil
}

func takeJudged(waiting map[onlineTrace]EvaluatorKey, judged map[onlineTrace]EvaluatorOutcome, outcomes map[EvaluatorKey]EvaluatorOutcome) {
	for sent, outcome := range judged {
		if key, ok := waiting[sent]; ok {
			outcomes[key] = outcome
			delete(waiting, sent)
		}
	}
}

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

func chunksOf(value any) []any {
	texts, _ := value.([]any)
	chunks := make([]any, 0, len(texts))
	for index, text := range texts {
		chunks = append(chunks, map[string]any{"document_id": "doc-" + itoa(index), "content": text})
	}
	return chunks
}

// onlineResults reads the project's finished online evaluations, by trace and monitor.
func (product *evaluatorProduct) onlineResults(ctx context.Context) (map[onlineTrace]EvaluatorOutcome, error) {
	out, err := clickhouseQuery(ctx, product.stores.queryURL(""), fmt.Sprintf(`SELECT TraceId AS trace, EvaluatorId AS monitor, Status AS status,
		CAST(Passed AS Nullable(Bool)) AS passed, Score AS score, Label AS label, coalesce(Details, Error, '') AS details
		FROM evaluation_runs FINAL WHERE TenantId = '%s' AND Status IN ('processed', 'skipped', 'error') FORMAT JSONEachRow`, product.projectID()))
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
