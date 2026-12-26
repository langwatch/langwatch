package cell

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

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
