package cell

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

const (
	experimentWithin  = 5 * time.Minute
	connectionTries   = 3
	connectionDropped = "Evaluator cannot be reached" // the product's own words
	serverBusy        = "main thread did not answer"
	busyPause         = 2 * time.Second
)

// isNoJudgment answers whether the machine, not the evaluator, gave this answer.
func isNoJudgment(outcome EvaluatorOutcome) bool {
	return outcome.Detail == connectionDropped || strings.Contains(outcome.Detail, serverBusy)
}

// placedCase is a case in one of the places it runs.
type placedCase struct {
	*seed.EvaluatorCase
	place string
}

// judgments are the calls that ask for one case's samples in one place; online answers come from judgeOnline.
func (product *evaluatorProduct) judgments(ctx context.Context, each placedCase, outcomes map[EvaluatorKey]EvaluatorOutcome) []func() {
	saved := product.saved[each.Type]
	keep := func(sample string, outcome EvaluatorOutcome) {
		product.mu.Lock()
		defer product.mu.Unlock()
		outcomes[EvaluatorKey{each.Type, each.place, sample}] = outcome
	}
	path := ""
	switch each.place {
	case seed.PlaceOnline:
		return nil
	case seed.PlaceExperiment:
		return []func(){func() {
			for index, outcome := range product.judgeExperiment(ctx, saved.experimentSlug) {
				keep(seed.EvaluatorSamples[index], outcome)
			}
		}}
	case seed.PlaceAPI:
		path = "/api/evaluations/evaluators/" + saved.evaluatorID + "/evaluate"
	case seed.PlaceGuardrail:
		path = "/api/guardrails/" + saved.guardrailSlug + "/evaluate"
	}
	var jobs []func()
	for _, sample := range seed.EvaluatorSamples {
		jobs = append(jobs, func() { keep(sample, product.evaluate(ctx, path, each.Sample(sample))) })
	}
	return jobs
}

// evaluateAnswer is an evaluate door's body, and an experiment target's output.
type evaluateAnswer struct {
	Status  string   `json:"status"`
	Passed  *bool    `json:"passed"`
	Score   *float64 `json:"score"`
	Label   *string  `json:"label"`
	Details string   `json:"details"`
}

func (answer evaluateAnswer) outcome() EvaluatorOutcome {
	return EvaluatorOutcome{Status: answer.Status, Passed: answer.Passed, Score: answer.Score, Label: answer.Label, Detail: answer.Details}
}

// evaluate asks one door, again when the evaluator service dropped the connection or the API was too busy to answer.
func (product *evaluatorProduct) evaluate(ctx context.Context, path string, data map[string]any) EvaluatorOutcome {
	var outcome EvaluatorOutcome
	for range connectionTries {
		if outcome = product.evaluateOnce(ctx, path, data); !isNoJudgment(outcome) {
			break
		}
		if outcome.Detail != connectionDropped {
			time.Sleep(busyPause)
		}
	}
	return outcome
}

func (product *evaluatorProduct) evaluateOnce(ctx context.Context, path string, data map[string]any) EvaluatorOutcome {
	var answer evaluateAnswer
	if err := product.rest(ctx, restCall{http.MethodPost, path, map[string]any{"data": data}, &answer}); err != nil && answer.Status == "" {
		return EvaluatorOutcome{Status: "error", Detail: err.Error()}
	}
	return answer.outcome()
}

// judgeExperiment runs the workbench, again when the evaluator service dropped a row's connection.
func (product *evaluatorProduct) judgeExperiment(ctx context.Context, slug string) []EvaluatorOutcome {
	var rows []EvaluatorOutcome
	for range connectionTries {
		rows = product.runExperiment(ctx, slug)
		if !slices.ContainsFunc(rows, isNoJudgment) {
			break
		}
	}
	return rows
}

// runExperiment runs the workbench as a CI job does and answers its two rows, the pass sample first.
func (product *evaluatorProduct) runExperiment(ctx context.Context, slug string) []EvaluatorOutcome {
	failed := func(err error) []EvaluatorOutcome {
		outcome := EvaluatorOutcome{Status: "error", Detail: err.Error()}
		return []EvaluatorOutcome{outcome, outcome}
	}
	var started struct{ RunID string }
	if err := product.rest(ctx, restCall{http.MethodPost, "/api/evaluations/v3/" + slug + "/run", map[string]any{}, &started}); err != nil {
		return failed(err)
	}
	run := "/api/evaluations/v3/runs/" + started.RunID
	var results experimentResults
	err := waitFor(ctx, experimentWithin, func() bool {
		var state struct{ Status string }
		if product.rest(ctx, restCall{http.MethodGet, run, nil, &state}) != nil || state.Status == "running" || state.Status == "pending" {
			return false
		}
		return product.rest(ctx, restCall{http.MethodGet, run + "/results", nil, &results}) == nil && len(results.Dataset) >= len(seed.EvaluatorSamples)
	})
	if err != nil {
		return failed(fmt.Errorf("run %s: %w", started.RunID, err))
	}
	return []EvaluatorOutcome{results.row(0), results.row(1)}
}

// experimentResults is GET /runs/<id>/results, as far as an evaluator target's rows need it.
type experimentResults struct {
	Dataset []struct {
		Index     int                        `json:"index"`
		Predicted map[string]json.RawMessage `json:"predicted"`
		Error     string                     `json:"error"`
	} `json:"dataset"`
	Evaluations []struct {
		evaluateAnswer
		Index int `json:"index"`
	} `json:"evaluations"`
}

// row is one row's judgment: the evaluation reported for it, else the target's own output.
func (results experimentResults) row(index int) EvaluatorOutcome {
	for _, each := range results.Evaluations {
		if each.Index == index {
			return each.outcome()
		}
	}
	for _, each := range results.Dataset {
		if each.Index != index {
			continue
		}
		if each.Error != "" {
			return EvaluatorOutcome{Status: "error", Detail: each.Error}
		}
		return targetOutcome(each.Predicted)
	}
	return EvaluatorOutcome{Status: "missing"}
}

// targetOutcome reads the result fields an evaluator target answered with, under "output" or at the top.
func targetOutcome(predicted map[string]json.RawMessage) EvaluatorOutcome {
	text, _ := json.Marshal(predicted)
	if output, ok := predicted["output"]; ok {
		text = output
	}
	var answer evaluateAnswer
	if err := json.Unmarshal(text, &answer); err != nil {
		return EvaluatorOutcome{Status: "error", Detail: fmt.Sprintf("the target answered no result: %.300s", text)}
	}
	if answer.Status == "" {
		answer.Status = statusProcessed
		if answer.Passed == nil && answer.Score == nil && answer.Label == nil {
			answer.Status = "skipped"
		}
	}
	return answer.outcome()
}
