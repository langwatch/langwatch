package esimport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const importPath = "/api/trace-import"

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
		client: &http.Client{Timeout: 5 * time.Minute}, base: o.LangWatchURL, header: header, backoff: o.backoff,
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

func (l langwatch) send(ctx context.Context, body []byte) ([]result, error) {
	answer, err := l.retrying(ctx, question{method: http.MethodPost, path: importPath, body: body})
	if err != nil {
		return nil, err
	}
	var out struct {
		Results []result `json:"results"`
	}
	err = json.Unmarshal(answer, &out)
	return out.Results, err
}

// has says whether the project already holds a trace.
func (l langwatch) has(ctx context.Context, traceID string) (bool, error) {
	_, err := l.retrying(ctx, question{method: http.MethodGet, path: "/api/traces/" + url.PathEscape(traceID)})
	var answer *answerError
	if errors.As(err, &answer) && answer.status == http.StatusNotFound {
		return false, nil
	}
	return err == nil, err
}

// count answers how many traces of the project started in the range, both ends included.
func (l langwatch) count(ctx context.Context, from, to time.Time) (int, error) {
	body, err := json.Marshal(object{"startDate": from.UnixMilli(), "endDate": to.UnixMilli(), "pageSize": 1})
	if err != nil {
		return 0, err
	}
	answer, err := l.retrying(ctx, question{method: http.MethodPost, path: "/api/traces/search", body: body})
	if err != nil {
		return 0, fmt.Errorf("langwatch: counting traces: %w", err)
	}
	var out struct {
		Pagination struct {
			TotalHits int `json:"totalHits"`
		} `json:"pagination"`
	}
	err = json.Unmarshal(answer, &out)
	return out.Pagination.TotalHits, err
}
