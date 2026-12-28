package cell

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

const evaluatorCallsAtOnce = 4

// evaluatorProduct saves the cases and judges their samples through the product's own doors, on either release.
type evaluatorProduct struct {
	seeder     *seed.Seeder
	url        string
	stores     Stores
	guardrails map[string]bool
	saved      map[string]*savedCase
	resent     int // online samples sent again because no result came
	mu         sync.Mutex
}

// savedCase is what the old release answered when the case was saved.
type savedCase struct{ evaluatorID, monitorID, guardrailSlug, experimentSlug string }

func (product *evaluatorProduct) projectID() string { return product.seeder.Context.ProjectID }

// restCall is one API call: body is sent as JSON, the answer is decoded into out.
type restCall struct {
	method, path string
	body, out    any
}

// rest sends one API-key call and decodes a JSON answer; the body of a refusal is in the error.
func (product *evaluatorProduct) rest(ctx context.Context, call restCall) error {
	data, err := json.Marshal(call.body)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, call.method, product.url+call.path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Auth-Token", product.seeder.Context.APIKey)
	request.Header.Set("X-Project-Id", product.projectID())
	response, err := (&http.Client{Timeout: 5 * time.Minute}).Do(request)
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	text, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return err
	}
	refused := response.StatusCode/100 != 2
	if err := json.Unmarshal(text, call.out); err != nil || refused {
		return fmt.Errorf("%s %s answered %d: %.400s", call.method, call.path, response.StatusCode, text)
	}
	return nil
}

// provideModels gives the project a model provider, a safety provider and a default model, all answered by the stand-in.
func (product *evaluatorProduct) provideModels(ctx context.Context, simURL string) error {
	scopes := []any{map[string]string{"scopeType": "PROJECT", "scopeId": product.projectID()}}
	for provider, keys := range map[string]map[string]string{
		"openai":       {"OPENAI_API_KEY": "llmsim", "OPENAI_BASE_URL": simURL + "/v1"},
		"azure_safety": {"AZURE_CONTENT_SAFETY_ENDPOINT": simURL, "AZURE_CONTENT_SAFETY_KEY": "llmsim"},
	} {
		input := map[string]any{"projectId": product.projectID(), "provider": provider, "enabled": true, "customKeys": keys, "scopes": scopes}
		if err := product.seeder.Call(ctx, true, "modelProvider.update", input, nil); err != nil {
			return err
		}
	}
	// A retired check asks the project's default model where the project has no decision model.
	return product.seeder.Call(ctx, true, "modelProvider.setRoleAssignmentForScope", map[string]any{"projectId": product.projectID(),
		"scopeType": "PROJECT", "scopeId": product.projectID(), "role": "DEFAULT", "model": "openai/gpt-6-luna"}, nil)
}

// readGuardrails learns which types can be guardrails from the product's own catalogue.
func (product *evaluatorProduct) readGuardrails(ctx context.Context) error {
	var catalogue struct {
		Evaluators map[string]struct {
			IsGuardrail bool `json:"isGuardrail"`
		} `json:"evaluators"`
	}
	if err := product.rest(ctx, restCall{http.MethodGet, "/api/evaluations/list", nil, &catalogue}); err != nil {
		return err
	}
	product.guardrails = map[string]bool{}
	for name, each := range catalogue.Evaluators {
		product.guardrails[name] = each.IsGuardrail
	}
	return nil
}

func (product *evaluatorProduct) places(each *seed.EvaluatorCase) []string {
	return each.Places(product.guardrails[each.Type])
}

// judge has both samples of every case judged in every place, and reads the switches and saved evaluators.
func (product *evaluatorProduct) judge(ctx context.Context, cases []seed.EvaluatorCase) (EvaluatorFacts, error) {
	facts := EvaluatorFacts{Outcomes: map[EvaluatorKey]EvaluatorOutcome{}}
	var jobs []func()
	for index := range cases {
		each := &cases[index]
		for _, place := range product.places(each) {
			jobs = append(jobs, product.judgments(ctx, placedCase{each, place}, facts.Outcomes)...)
		}
	}
	atOnce(evaluatorCallsAtOnce, jobs)
	err := product.judgeOnline(ctx, cases, facts.Outcomes)
	var readErr error
	facts.Switches, facts.Saved, readErr = product.readSaved(ctx)
	return facts, errors.Join(err, readErr)
}

// readSaved reads the switches and the saved evaluators from Postgres, by name: the doors of the two releases differ.
func (product *evaluatorProduct) readSaved(ctx context.Context) (map[string]bool, map[string]SavedEvaluator, error) {
	switches, saved := map[string]bool{}, map[string]SavedEvaluator{}
	err := product.readJSON(ctx, `SELECT coalesce(json_object_agg(name, enabled), '{}') FROM mydb."Monitor" WHERE "projectId" = '%s'`, &switches)
	err = errors.Join(err, product.readJSON(ctx, `SELECT coalesce(json_object_agg(name,
		json_build_object('type', config->>'evaluatorType', 'settings', config->'settings')), '{}')
		FROM mydb."Evaluator" WHERE "projectId" = '%s' AND "archivedAt" IS NULL`, &saved))
	return switches, saved, err
}

func (product *evaluatorProduct) readJSON(ctx context.Context, query string, out any) error {
	text, err := psql(ctx, product.stores.psqlURL(), fmt.Sprintf(query, product.projectID()))
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(text), out)
}

// atOnce runs the jobs, at most limit together.
func atOnce(limit int, jobs []func()) {
	var group sync.WaitGroup
	free := make(chan struct{}, limit)
	for _, job := range jobs {
		free <- struct{}{}
		group.Go(func() {
			defer func() { <-free }()
			job()
		})
	}
	group.Wait()
}
