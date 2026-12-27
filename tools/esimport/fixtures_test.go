package esimport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const elasticProject = "project_old"

// documentV1 is a trace as version 1 indexed it: evaluations named by check, times as text, an
// event with plain objects, one label, and metadata from before "custom".
func documentV1(id string, startedAt time.Time) string {
	return fmt.Sprintf(`{
		"trace_id": %q, "project_id": %q,
		"metadata": {"user_id": 42, "labels": "beta", "region": "north"},
		"timestamps": {"started_at": %q, "inserted_at": %q},
		"input": {"value": "Where is my order?"}, "output": {"value": "On its way."},
		"spans": [{
			"id": "span-1", "trace_id": %q, "type": "llm", "vendor": "openai", "model": "gpt-6-luna",
			"input": {"type": "chat_messages", "value": "[{\"role\":\"user\",\"content\":\"Where is my order?\"}]"},
			"output": {"type": "text", "value": "\"On its way.\""},
			"timestamps": {"started_at": %q, "finished_at": %q}
		}],
		"evaluations": [{
			"check_id": "check_tone", "check_type": "ragas/tone", "check_name": "Tone",
			"status": "processed", "score": 0.5, "passed": false,
			"timestamps": {"inserted_at": %d, "finished_at": %d}
		}, {"check_id": "check_late", "status": "in_progress"}],
		"events": [{"event_type": "thumbs_up_down", "metrics": {"vote": -1}, "event_details": {"feedback": "wrong order"}}]
	}`, id, elasticProject, startedAt.Format(time.RFC3339Nano), startedAt.Format(time.RFC3339Nano), id,
		startedAt.Format(time.RFC3339Nano), startedAt.Add(time.Second).Format(time.RFC3339Nano),
		startedAt.UnixMilli(), startedAt.Add(time.Minute).UnixMilli())
}

// documentV2 is a trace as version 2 indexed it.
func documentV2(id string, startedAt time.Time) string {
	at := startedAt.UnixMilli()
	return fmt.Sprintf(`{
		"trace_id": %q, "project_id": %q,
		"metadata": {
			"thread_id": "thread-1", "user_id": "user-1", "customer_id": "customer-1", "labels": ["beta", "web"],
			"topic_id": "topic-1", "sdk_language": "python", "all_keys": ["thread_id", "region"],
			"custom": {"region": "north", "cart": {"total": {"amount": {"eur": 3}}}, "tags": ["a", "b"]}
		},
		"timestamps": {"started_at": %d, "inserted_at": %d, "updated_at": %d},
		"expected_output": {"value": "It ships today."},
		"spans": [{
			"span_id": "span-rag", "trace_id": %q, "project_id": %q, "type": "rag", "name": "search", "parent_id": null,
			"input": {"type": "text", "value": "\"order\""}, "output": {"type": "json", "value": "{\"hits\":2}"},
			"contexts": [{"document_id": "doc-1", "chunk_id": "0", "content": "Orders ship daily."}],
			"error": {"has_error": true, "message": "slow", "stacktrace": ["line 1"]},
			"params": {"temperature": 0.2, "_keys": ["temperature"]},
			"metrics": {"prompt_tokens": 12, "cost": 0.0021, "tokens_estimated": true},
			"timestamps": {"started_at": %d, "first_token_at": %d, "finished_at": %d, "inserted_at": %d, "updated_at": %d}
		}],
		"evaluations": [{
			"evaluation_id": "eval_own", "evaluator_id": "evaluator_1", "type": "ragas/faithfulness", "name": "Faithfulness",
			"status": "processed", "score": 0.9, "passed": true, "inputs": {"output": "On its way."},
			"timestamps": {"started_at": %d, "finished_at": %d}
		}],
		"events": [{
			"event_id": "event-1", "event_type": "thumbs_up_down", "project_id": %q, "trace_id": %q,
			"metrics": [{"key": "vote", "value": 1}], "event_details": [{"key": "feedback", "value": "thanks"}],
			"timestamps": {"started_at": %d, "inserted_at": %d, "updated_at": %d}
		}]
	}`, id, elasticProject, at, at, at, id, elasticProject, at, at+200, at+1200, at, at, at+60000, at+61000,
		elasticProject, id, at+90000, at+90000, at+90000)
}

type stored struct {
	id        string
	startedAt int64
	source    string
	// nameless documents hold no trace id, so their sort value is null.
	nameless bool
}

func storedTrace(index int, startedAt time.Time) stored {
	id := fmt.Sprintf("trace-%04d", index)
	document := documentV2
	if index%2 == 1 {
		document = documentV1
	}
	return stored{id: id, startedAt: startedAt.UnixMilli(), source: document(id, startedAt)}
}

// fakeElastic answers the two searches the import makes, over traces held in order. A page of
// more than heaviest documents fails, as a cluster out of memory does.
type fakeElastic struct {
	traces []stored
	// timeless have no start time, so no range finds them.
	timeless []stored
	heaviest int
	toxic    string
	// broken answers so many searches without the documents of one shard.
	broken int
	// sizes are the page sizes asked for documents.
	sizes []int
}

type searchBody struct {
	Size   int   `json:"size"`
	Source any   `json:"_source"`
	After  []any `json:"search_after"`
	Query  struct {
		Term map[string]any `json:"term"`
		Bool struct {
			Filter []map[string]map[string]any `json:"filter"`
		} `json:"bool"`
	} `json:"query"`
}

func (f *fakeElastic) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body searchBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if f.broken > 0 && body.Size > 0 {
		f.broken--
		_ = json.NewEncoder(w).Encode(object{"_shards": object{"failed": 1}, "hits": object{"hits": []any{}}})
		return
	}
	found := f.matching(body)
	if body.Size > 0 && body.Source != false {
		f.sizes = append(f.sizes, body.Size)
	}
	if body.Size == 0 {
		answer := object{"hits": object{"total": object{"value": len(found)}}, "aggregations": object{"oldest": object{"value": nil}}}
		if len(found) > 0 {
			answer["aggregations"] = object{"oldest": object{"value": found[0].startedAt}}
		}
		_ = json.NewEncoder(w).Encode(answer)
		return
	}
	found = found[:min(body.Size, len(found))]
	if body.Source != false && f.tooHeavy(found) {
		http.Error(w, "circuit_breaking_exception", http.StatusServiceUnavailable)
		return
	}
	hits := []any{}
	for _, trace := range found {
		sort := []any{trace.startedAt, trace.id}
		if trace.nameless {
			sort[1] = nil
		}
		hits = append(hits, object{"_id": trace.id, "_source": json.RawMessage(trace.source), "sort": sort})
	}
	_ = json.NewEncoder(w).Encode(object{"hits": object{"hits": hits}})
}

func (f *fakeElastic) tooHeavy(found []stored) bool {
	return (f.heaviest > 0 && len(found) > f.heaviest) ||
		slices.ContainsFunc(found, func(trace stored) bool { return trace.id == f.toxic })
}

func (f *fakeElastic) matching(body searchBody) []stored {
	if body.Query.Term["project_id"] == elasticProject {
		return append(slices.Clone(f.traces), f.timeless...)
	}
	if len(body.Query.Bool.Filter) == 0 || body.Query.Bool.Filter[0]["term"]["project_id"] != elasticProject {
		return nil
	}
	window := objectOf(body.Query.Bool.Filter[1]["range"]["timestamps.started_at"])
	from, to := int64(window["gte"].(float64)), int64(window["lte"].(float64))
	var out []stored
	for _, trace := range f.traces {
		if trace.startedAt >= from && trace.startedAt <= to && isAfter(trace, body.After) {
			out = append(out, trace)
		}
	}
	return out
}

func isAfter(trace stored, after []any) bool {
	if len(after) == 0 {
		return true
	}
	at := int64(after[0].(float64))
	id, named := after[1].(string)
	if !named {
		return trace.startedAt > at
	}
	return trace.startedAt > at || (trace.startedAt == at && trace.id > id)
}

// fakeLangWatch keeps what it was sent, and answers as the import door does.
type fakeLangWatch struct {
	sync.Mutex
	settings settings
	disabled bool
	// writeOnly is a key that may not read traces.
	writeOnly bool
	traces    map[string]object
	// elsewhere is what another project holds that the key may read.
	elsewhere map[string]object
	requests  int
	// answer overrides the outcome of a trace; an empty status means imported.
	answer func(trace object) result
	// behind says that the worker has not stored the traces yet: a search finds none.
	behind func() bool
	// lost is a trace the door takes and the worker cannot store.
	lost string
	// most is how many traces a proxy before the install lets through in one request.
	most int
	// huge is a trace no request may hold.
	huge string
	// unfinished is a trace whose spans are stored and whose summary is not.
	unfinished string
	// status fails a whole request when it is not zero.
	status func() int
}

func (f *fakeLangWatch) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.Lock()
	defer f.Unlock()
	switch {
	case r.Header.Get("X-Auth-Token") != "key":
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	case r.URL.Path == importPath && f.disabled:
		http.Error(w, `{"error":{"code":"trace_import_disabled"}}`, http.StatusForbidden)
	case r.URL.Path == importPath && r.Method == http.MethodGet:
		_ = json.NewEncoder(w).Encode(f.settings)
	case r.URL.Path == importPath:
		f.take(w, r)
	case f.writeOnly:
		http.Error(w, "traces:view is missing", http.StatusForbidden)
	case r.URL.Path == "/api/traces/search":
		f.search(w, r)
	default:
		f.get(w, strings.TrimPrefix(r.URL.Path, "/api/traces/"))
	}
}

// get answers a trace as it was sent, its user events as spans. Another project of the same key
// holds the traces of elsewhere.
func (f *fakeLangWatch) get(w http.ResponseWriter, id string) {
	trace, project := f.traces[id], f.settings.ProjectID
	if trace == nil {
		trace, project = f.elsewhere[id], "project_other"
	}
	if trace == nil {
		http.Error(w, "trace_not_found", http.StatusNotFound)
		return
	}
	spans := slices.Clone(listOf(trace["spans"]))
	for _, event := range listOf(trace["events"]) {
		sum := sha256.Sum256([]byte(id + ":" + textOf(objectOf(event)["event_id"])))
		spans = append(spans, object{"span_id": hex.EncodeToString(sum[:8])})
	}
	_ = json.NewEncoder(w).Encode(object{
		"trace_id": id, "project_id": project, "spans": spans, "evaluations": trace["evaluations"],
		"still_ingesting": id == f.unfinished,
	})
}

func (f *fakeLangWatch) take(w http.ResponseWriter, r *http.Request) {
	f.requests++
	if f.status != nil {
		if status := f.status(); status != 0 {
			http.Error(w, "busy", status)
			return
		}
	}
	var body struct {
		Traces []object `json:"traces"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.UseNumber()
	if err := decoder.Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if f.tooLarge(body.Traces) {
		http.Error(w, "request entity too large", http.StatusRequestEntityTooLarge)
		return
	}
	results := []result{}
	for _, trace := range body.Traces {
		outcome := result{Status: statusImported}
		if f.answer != nil {
			outcome = f.answer(trace)
		}
		outcome.TraceID = textOf(trace["trace_id"])
		if outcome.Status == statusImported && outcome.TraceID != f.lost {
			f.traces[outcome.TraceID] = trace
		}
		results = append(results, outcome)
	}
	_ = json.NewEncoder(w).Encode(object{"results": results})
}

func (f *fakeLangWatch) tooLarge(traces []object) bool {
	return (f.most > 0 && len(traces) > f.most) ||
		slices.ContainsFunc(traces, func(trace object) bool { return textOf(trace["trace_id"]) == f.huge })
}

func (f *fakeLangWatch) search(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TraceIDs           []string
		StartDate, EndDate int64
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	total := 0
	for _, trace := range f.traces {
		if f.behind != nil && f.behind() {
			break
		}
		at, _ := millisOf(objectOf(objectOf(listOf(trace["spans"])[0])["timestamps"])["started_at"])
		wanted := slices.Contains(body.TraceIDs, textOf(trace["trace_id"]))
		if wanted && at >= body.StartDate && at <= body.EndDate {
			total++
		}
	}
	_ = json.NewEncoder(w).Encode(object{"traces": []any{}, "pagination": object{"totalHits": total}})
}

func surroundings(t *testing.T, now time.Time, env map[string]string) Surroundings {
	t.Helper()
	return Surroundings{Getenv: func(name string) string { return env[name] }, Now: now, Stderr: t.Output()}
}

func (f *fakeLangWatch) held() int {
	f.Lock()
	defer f.Unlock()
	return len(f.traces)
}

// install is a source with traces an hour apart, two months old, and an empty target.
func install(t *testing.T, count int) (*fakeElastic, *fakeLangWatch, Options) {
	t.Helper()
	now := time.Now().UTC()
	first := now.AddDate(0, -2, 0).Add(-time.Duration(count) * time.Hour)
	source := &fakeElastic{}
	for index := range count {
		source.traces = append(source.traces, storedTrace(index, first.Add(time.Duration(index)*time.Hour)))
	}
	target := &fakeLangWatch{
		traces:   map[string]object{},
		settings: settings{ProjectID: "project_new", MaxPastDays: 1827, MaxTraces: 200, MaxBodyBytes: 1 << 20},
	}
	sourceServer, targetServer := httptest.NewServer(source), httptest.NewServer(target)
	t.Cleanup(sourceServer.Close)
	t.Cleanup(targetServer.Close)
	options, err := ParseOptions([]string{
		"-es-url", sourceServer.URL, "-langwatch-url", targetServer.URL, "-es-project", elasticProject,
		"-batch", "3", "-concurrency", "2", "-checkpoint", t.TempDir() + "/import.json",
	}, surroundings(t, now, map[string]string{"LANGWATCH_API_KEY": "key"}))
	require.NoError(t, err)
	options.backoff, options.SettleFor = time.Millisecond, 20*time.Millisecond
	return source, target, options
}
