package esimport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

const importPath = "/api/trace-import"

// sendTries is how often a batch is sent: the install holds an import back for 30 seconds at a
// time while its Redis is nearly full, which passes when the worker has caught up.
const sendTries = 20

// settings is what the install says an import must fit.
type settings struct {
	ProjectID     string `json:"project_id"`
	MaxPastDays   int    `json:"max_past_days"`
	RetentionDays int    `json:"retention_days"`
	MaxTraces     int    `json:"max_traces"`
	MaxBodyBytes  int    `json:"max_body_bytes"`
}

// result is the answer for one trace: imported, rejected, failed or over_limit.
type result struct {
	TraceID string `json:"trace_id"`
	Status  string `json:"status"`
	Counted bool   `json:"counted"`
	Error   string `json:"error"`
}

type langwatch struct{ endpoint }

func newLangWatch(o Options) langwatch {
	header := http.Header{}
	header.Set("X-Auth-Token", o.LangWatchKey)
	return langwatch{endpoint{
		client: &http.Client{Timeout: 5 * time.Minute, CheckRedirect: stay},
		base:   o.LangWatchURL, header: header, backoff: o.backoff,
	}}
}

func (l langwatch) settings(ctx context.Context) (settings, error) {
	var out settings
	answer, err := l.retrying(ctx, question{method: http.MethodGet, path: importPath})
	if err != nil {
		return out, doorError(err)
	}
	if err := json.Unmarshal(answer, &out); err != nil || out.ProjectID == "" {
		return out, errors.New("langwatch: the answer is not the import settings, check -langwatch-url")
	}
	return out, nil
}

// doorError says what to change when the install refuses the import as a whole.
func doorError(err error) error {
	var answer *answerError
	if !errors.As(err, &answer) {
		return fmt.Errorf("langwatch: %w", err)
	}
	switch {
	case strings.Contains(answer.body, "trace_import_disabled"):
		return errors.New("this LangWatch does not accept imports: set LANGWATCH_TRACE_IMPORT_ENABLED=true on the app, restart it, and run this again (LangWatch Cloud never accepts them)")
	case answer.status == http.StatusUnauthorized || answer.status == http.StatusForbidden:
		return fmt.Errorf("langwatch: LANGWATCH_API_KEY may not write traces to the project: %w", err)
	case answer.status == http.StatusNotFound:
		return errors.New("langwatch: no import at this address, check -langwatch-url and that the install has the version this command came with")
	}
	return fmt.Errorf("langwatch: %w", err)
}

// mayRead refuses a key that cannot look for the traces it sent: the check at the end needs it.
func (l langwatch) mayRead(ctx context.Context, now time.Time) error {
	_, err := l.count(ctx, []string{"esimport"}, period{now.Add(-time.Hour), now})
	var answer *answerError
	if errors.As(err, &answer) && (answer.status == http.StatusUnauthorized || answer.status == http.StatusForbidden) {
		return fmt.Errorf("LANGWATCH_API_KEY may not read traces of the project, which the check at the end needs: %w", err)
	}
	return err
}

func (l langwatch) send(ctx context.Context, body []byte) ([]result, error) {
	answer, err := l.retrying(ctx, question{method: http.MethodPost, path: importPath, body: body, tries: sendTries})
	if err != nil {
		return nil, err
	}
	var out struct {
		Results []result `json:"results"`
	}
	err = json.Unmarshal(answer, &out)
	return out.Results, err
}

// held is what the project shows of one trace.
type held struct {
	TraceID        string `json:"trace_id"`
	ProjectID      string `json:"project_id"`
	StillIngesting bool   `json:"still_ingesting"`
	Spans          []struct {
		ID string `json:"span_id"`
	} `json:"spans"`
	Evaluations []struct {
		ID string `json:"evaluation_id"`
	} `json:"evaluations"`
}

// find reads a trace, and answers an empty one when there is none.
func (l langwatch) find(ctx context.Context, traceID string) (held, error) {
	var out held
	body, err := l.retrying(ctx, question{method: http.MethodGet, path: "/api/traces/" + url.PathEscape(traceID)})
	var answer *answerError
	if errors.As(err, &answer) && (answer.status == http.StatusNotFound || answer.status == http.StatusConflict) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, fmt.Errorf("langwatch: %w", err)
	}
	return out, nil
}

// isWhole says whether everything that was sent of a trace is there. LangWatch also answers a
// trace of another project the key may read, and one the id is a prefix of: neither counts.
func (h held) isWhole(entry *item, project string) bool {
	if h.TraceID != entry.traceID || h.ProjectID != project || h.StillIngesting {
		return false
	}
	there := map[string]bool{}
	for _, one := range h.Spans {
		there["span:"+one.ID] = true
	}
	for _, one := range h.Evaluations {
		there["evaluation:"+one.ID] = true
	}
	return !slices.ContainsFunc(entry.parts(), func(part string) bool { return !there[part] })
}

// count answers how many of the named traces the project holds. The range tells LangWatch where
// to look, both ends included.
func (l langwatch) count(ctx context.Context, ids []string, within period) (int, error) {
	body, err := json.Marshal(object{
		"traceIds": ids, "startDate": within.from.UnixMilli(), "endDate": within.to.UnixMilli(), "pageSize": 1,
		"select": []string{"trace_id"},
	})
	if err != nil {
		return 0, err
	}
	answer, err := l.retrying(ctx, question{method: http.MethodPost, path: "/api/traces/search", body: body})
	if err != nil {
		return 0, fmt.Errorf("langwatch: looking for traces: %w", err)
	}
	var out struct {
		Pagination struct {
			TotalHits int `json:"totalHits"`
		} `json:"pagination"`
	}
	err = json.Unmarshal(answer, &out)
	return out.Pagination.TotalHits, err
}
