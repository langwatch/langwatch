package cell

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

const (
	evaluatorCallsAtOnce = 4
	onlineWithin         = 10 * time.Minute
	experimentWithin     = 5 * time.Minute
	connectionTries      = 3
	connectionDropped    = "Evaluator cannot be reached" // the product's own words
)

// evaluatorProduct saves the cases and judges their samples through the product's own doors, on either release.
type evaluatorProduct struct {
	seeder     *seed.Seeder
	url        string
	stores     Stores
	guardrails map[string]bool
	saved      map[string]*savedCase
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

// provideModels gives the project a model provider and a safety provider that both answer from the stand-in.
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
	return nil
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

// saveCase saves the evaluator, then the online evaluation, the guardrail and the experiment that use it.
func (product *evaluatorProduct) saveCase(ctx context.Context, each *seed.EvaluatorCase) error {
	var created struct{ ID string }
	body := map[string]any{"name": each.Type, "config": map[string]any{"evaluatorType": each.Type, "settings": each.Settings}}
	if err := product.rest(ctx, restCall{http.MethodPost, "/api/evaluators", body, &created}); err != nil {
		return err
	}
	saved := &savedCase{evaluatorID: created.ID}
	product.saved[each.Type] = saved
	for _, place := range product.places(each) {
		var err error
		switch place {
		case seed.PlaceOnline:
			saved.monitorID, _, err = product.saveMonitor(ctx, each, monitorSpec{"online " + each.Type, "ON_MESSAGE"})
		case seed.PlaceGuardrail:
			_, saved.guardrailSlug, err = product.saveMonitor(ctx, each, monitorSpec{"guardrail " + each.Type, "AS_GUARDRAIL"})
		case seed.PlaceExperiment:
			saved.experimentSlug, err = product.saveExperiment(ctx, each)
		}
		if err != nil {
			return fmt.Errorf("%s: %w", place, err)
		}
	}
	return nil
}

type monitorSpec struct{ name, mode string }

// saveMonitor leaves the settings to the saved evaluator, as the product does when a monitor uses one.
func (product *evaluatorProduct) saveMonitor(ctx context.Context, each *seed.EvaluatorCase, spec monitorSpec) (id, slug string, err error) {
	mapping := map[string]any{}
	for _, field := range each.Fields() {
		mapping[field] = traceSource(field)
	}
	preconditions := []any{map[string]string{"field": "metadata.labels", "rule": "contains", "value": caseLabel(each.Type)}}
	var created struct{ ID, Slug string }
	err = product.seeder.Call(ctx, true, "monitors.create", map[string]any{"projectId": product.projectID(), "name": spec.name,
		"checkType": each.Type, "preconditions": preconditions, "settings": map[string]any{}, "sample": 1, "executionMode": spec.mode,
		"mappings": map[string]any{"mapping": mapping, "expansions": []any{}}, "evaluatorId": product.saved[each.Type].evaluatorID}, &created)
	return created.ID, created.Slug, err
}

// saveSwitchedOff saves an online evaluation and a guardrail a person then switched off.
func (product *evaluatorProduct) saveSwitchedOff(ctx context.Context, each *seed.EvaluatorCase) error {
	for name, mode := range map[string]string{"switched off online": "ON_MESSAGE", "switched off guardrail": "AS_GUARDRAIL"} {
		id, _, err := product.saveMonitor(ctx, each, monitorSpec{name, mode})
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if err := product.seeder.Call(ctx, true, "monitors.toggle", map[string]any{"id": id, "projectId": product.projectID(), "enabled": false}, nil); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

// caseLabel is the trace label an online evaluation's precondition waits for.
func caseLabel(evaluatorType string) string {
	return "case-" + strings.NewReplacer("/", "-", "_", "-").Replace(evaluatorType) + "-end"
}

// traceSource is where an online evaluation reads one field of the trace that traceOf sends.
func traceSource(field string) map[string]any {
	switch field {
	case "input", "output":
		return map[string]any{"source": field}
	case "contexts":
		return map[string]any{"source": "contexts.string_list"}
	case "conversation":
		return map[string]any{"type": "thread", "source": "traces", "selectedFields": []string{"input", "output"}}
	}
	return map[string]any{"source": "metadata", "key": field}
}

// saveExperiment saves a workbench with both samples as rows and the evaluator as its one target.
func (product *evaluatorProduct) saveExperiment(ctx context.Context, each *seed.EvaluatorCase) (string, error) {
	columns, inputs := []any{}, []any{}
	records, sources := map[string][]string{}, map[string]any{}
	for _, field := range each.Fields() {
		column, input := "string", "str"
		if field == "conversation" {
			column, input = "json", "chat_messages"
		} else if _, isText := cmp.Or(each.Pass[field], each.Fail[field]).(string); !isText {
			column, input = "json", "list"
		}
		columns = append(columns, map[string]string{"id": field, "name": field, "type": column})
		inputs = append(inputs, map[string]string{"identifier": field, "type": input})
		records[field] = []string{cellText(each.Pass[field]), cellText(each.Fail[field])}
		sources[field] = map[string]string{"type": "source", "source": "dataset", "sourceId": "rows", "sourceField": field}
	}
	state := map[string]any{"name": "experiment " + each.Type, "activeDatasetId": "rows", "evaluators": []any{},
		"datasets": []any{map[string]any{"id": "rows", "name": "rows", "type": "inline", "columns": columns,
			"inline": map[string]any{"columns": columns, "records": records}}},
		"targets": []any{map[string]any{"id": "judge", "type": "evaluator", "targetEvaluatorId": product.saved[each.Type].evaluatorID,
			"inputs": inputs, "outputs": evaluatorOutputs, "mappings": map[string]any{"rows": sources}}}}
	var created struct{ Slug string }
	err := product.seeder.Call(ctx, true, "experiments.saveEvaluationsV3", map[string]any{"projectId": product.projectID(), "state": state}, &created)
	return created.Slug, err
}

var evaluatorOutputs = []map[string]string{{"identifier": "passed", "type": "bool"}, {"identifier": "score", "type": "float"}, {"identifier": "label", "type": "str"}}

// cellText is a value as a dataset cell holds it: text as it is, anything else as JSON.
func cellText(value any) string {
	if value == nil {
		return ""
	}
	if text, ok := value.(string); ok {
		return text
	}
	data, _ := json.Marshal(value)
	return string(data)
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

// evaluate asks one door, again when the evaluator service dropped the connection: that is no judgment.
func (product *evaluatorProduct) evaluate(ctx context.Context, path string, data map[string]any) EvaluatorOutcome {
	var outcome EvaluatorOutcome
	for range connectionTries {
		var answer evaluateAnswer
		if err := product.rest(ctx, restCall{http.MethodPost, path, map[string]any{"data": data}, &answer}); err != nil && answer.Status == "" {
			return EvaluatorOutcome{Status: "error", Detail: err.Error()}
		}
		if outcome = answer.outcome(); outcome.Detail != connectionDropped {
			return outcome
		}
	}
	return outcome
}

// judgeExperiment runs the workbench, again when the evaluator service dropped a row's connection.
func (product *evaluatorProduct) judgeExperiment(ctx context.Context, slug string) []EvaluatorOutcome {
	var rows []EvaluatorOutcome
	for range connectionTries {
		rows = product.runExperiment(ctx, slug)
		if !slices.ContainsFunc(rows, func(row EvaluatorOutcome) bool { return row.Detail == connectionDropped }) {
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
