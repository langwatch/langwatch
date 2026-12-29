package esimport

import (
	"cmp"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// elastic reads the traces of one project, oldest first. It only ever searches.
type elastic struct {
	endpoint
	index   string
	project string
	// full is the page size to read with, size the one the cluster manages now.
	full, size int
	// loaded counts the pages read since the size last changed.
	loaded int
}

func newElastic(o Options, project string) *elastic {
	header := http.Header{}
	if o.ElasticKey != "" {
		header.Set("Authorization", "ApiKey "+o.ElasticKey)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if o.ElasticInsecure {
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // -es-insecure, for a cluster's own certificate
	}
	return &elastic{
		endpoint: endpoint{
			client: &http.Client{Transport: transport, Timeout: 5 * time.Minute, CheckRedirect: stay},
			base:   o.ElasticURL, header: header, backoff: o.backoff,
		},
		index: o.Index, project: project, full: o.Batch * o.Concurrency, size: o.Batch * o.Concurrency,
	}
}

// listSize is how many ids one search names: under the 10,000 a cluster allows by default.
const listSize = 5000

type hit struct {
	Source json.RawMessage `json:"_source"`
	ID     string          `json:"_id"`
	Sort   json.RawMessage `json:"sort"`
}

// position is where a scan stands: its days, and the sort values of the last document read.
type position struct {
	from, to time.Time
	after    json.RawMessage
}

// page is one step of the scan. Unreadable holds the documents Elasticsearch could not load.
type page struct {
	hits       []hit
	after      json.RawMessage
	unreadable []string
}

func (e *elastic) query(from, to time.Time) object {
	return object{"bool": object{"filter": []any{
		object{"term": object{"project_id": e.project}},
		object{"range": object{"timestamps.started_at": object{
			"gte": from.UnixMilli(), "lte": to.UnixMilli(), "format": "epoch_millis",
		}}},
	}}}
}

// all is a query for every trace of the project, those without a usable start included.
func (e *elastic) all() object { return object{"term": object{"project_id": e.project}} }

// complete refuses an answer that leaves out the documents of a shard. Older clusters give one
// even when they are told not to.
func complete(answer []byte) error {
	var out struct {
		TimedOut bool `json:"timed_out"`
		Shards   struct {
			Failed int `json:"failed"`
		} `json:"_shards"`
	}
	if err := json.Unmarshal(answer, &out); err != nil {
		return err
	}
	if out.TimedOut || out.Shards.Failed > 0 {
		return fmt.Errorf("the answer is not complete: %d shards failed, timed out: %t", out.Shards.Failed, out.TimedOut)
	}
	return nil
}

func (e *elastic) search(ctx context.Context, body object) ([]byte, error) {
	return e.searching(ctx, body, attempts)
}

func (e *elastic) searching(ctx context.Context, body object, tries int) ([]byte, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	path := "/" + url.PathEscape(e.index) + "/_search?ignore_unavailable=true&allow_no_indices=false&allow_partial_search_results=false"
	answer, err := e.retrying(ctx, question{
		method: http.MethodPost, path: path, body: encoded, tries: tries, accept: complete,
	})
	if err != nil {
		return nil, fmt.Errorf("elasticsearch: %w", err)
	}
	return answer, nil
}

// count answers how many documents match.
func (e *elastic) count(ctx context.Context, query object) (int, error) {
	answer, err := e.search(ctx, object{"size": 0, "track_total_hits": true, "query": query})
	if err != nil {
		return 0, err
	}
	var out struct {
		Hits struct {
			Total struct {
				Value int `json:"value"`
			} `json:"total"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(answer, &out); err != nil {
		return 0, fmt.Errorf("elasticsearch: %w", err)
	}
	return out.Hits.Total.Value, nil
}

// overview is what the source holds in the range: how many traces, and the first start time.
func (e *elastic) overview(ctx context.Context, from, to time.Time) (count int, oldest time.Time, err error) {
	answer, err := e.search(ctx, object{
		"size": 0, "track_total_hits": true, "query": e.query(from, to),
		"aggs": object{"oldest": object{"min": object{"field": "timestamps.started_at"}}},
	})
	if err != nil {
		return 0, time.Time{}, err
	}
	var out struct {
		Hits struct {
			Total struct {
				Value int `json:"value"`
			} `json:"total"`
		} `json:"hits"`
		Aggregations struct {
			Oldest struct {
				Value *float64 `json:"value"`
			} `json:"oldest"`
		} `json:"aggregations"`
	}
	if err := json.Unmarshal(answer, &out); err != nil {
		return 0, time.Time{}, fmt.Errorf("elasticsearch: %w", err)
	}
	if out.Aggregations.Oldest.Value == nil {
		return 0, time.Time{}, nil
	}
	return out.Hits.Total.Value, time.UnixMilli(int64(*out.Aggregations.Oldest.Value)).UTC(), nil
}

const (
	// pageTries is how often a page of several documents is asked before it is halved.
	pageTries = 3
	// calmPages is how many pages load before a halved page is doubled again.
	calmPages = 4
)

// next reads the page after a position. A page too heavy for the cluster is halved, down to one
// document, which is then left out and named.
func (e *elastic) next(ctx context.Context, at position) (page, error) {
	for {
		out, err := e.load(ctx, at)
		if err == nil {
			e.grow()
			return out, nil
		}
		if ctx.Err() != nil || !mayPass(errors.Unwrap(err)) {
			return page{}, err
		}
		if e.size == 1 {
			return e.stepOver(ctx, at, err)
		}
		e.size, e.loaded = e.size/2, 0
	}
}

func (e *elastic) load(ctx context.Context, at position) (page, error) {
	tries := pageTries
	if e.size == 1 {
		tries = attempts
	}
	return e.fetch(ctx, e.pageBody(at, e.size), tries)
}

func (e *elastic) grow() {
	if e.loaded++; e.loaded >= calmPages && e.size < e.full {
		e.size, e.loaded = min(e.size*2, e.full), 0
	}
}

func (e *elastic) pageBody(at position, size int) object {
	body := object{
		"size": size, "query": e.query(at.from, at.to), "track_total_hits": false,
		"sort": []any{
			object{"timestamps.started_at": object{"order": "asc", "unmapped_type": "date"}},
			object{"trace_id": object{"order": "asc", "unmapped_type": "keyword"}},
		},
		"_source": object{"excludes": []string{"indexing_md5s", "metadata.all_keys", "contexts"}},
	}
	if len(at.after) > 0 {
		body["search_after"] = at.after
	}
	return body
}

func (e *elastic) fetch(ctx context.Context, body object, tries int) (page, error) {
	answer, err := e.searching(ctx, body, tries)
	if err != nil {
		return page{}, err
	}
	var out struct {
		Hits struct {
			Hits []hit `json:"hits"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(answer, &out); err != nil {
		return page{}, fmt.Errorf("elasticsearch: %w", err)
	}
	read := page{hits: out.Hits.Hits}
	if len(read.hits) > 0 {
		read.after = read.hits[len(read.hits)-1].Sort
	}
	return read, nil
}

// stepOver finds the next document without loading it, and moves past it. When the cluster was
// away and is back, the document loads after all.
func (e *elastic) stepOver(ctx context.Context, at position, reason error) (page, error) {
	body := e.pageBody(at, 1)
	body["_source"] = false
	peeked, err := e.fetch(ctx, body, attempts)
	if err != nil {
		return page{}, errors.Join(reason, err)
	}
	if loaded, err := e.fetch(ctx, e.pageBody(at, 1), 1); err == nil || len(peeked.hits) == 0 {
		return loaded, err
	}
	return page{after: peeked.after, unreadable: []string{peeked.hits[0].trace().id}}, nil
}

// sourceTrace is a trace as the index lists it, without its document.
type sourceTrace struct {
	id        string
	startedAt int64
}

// trace reads the id and the start off the sort values. A document without a trace id has its own.
func (h hit) trace() sourceTrace {
	decoded, _ := decodeJSON(h.Sort)
	values := listOf(decoded)
	if len(values) < 2 {
		return sourceTrace{id: h.ID}
	}
	startedAt, _ := millisOf(values[0])
	return sourceTrace{id: cmp.Or(textOf(values[1]), h.ID), startedAt: startedAt}
}

// list names the traces after a position without loading them.
func (e *elastic) list(ctx context.Context, at position) ([]sourceTrace, json.RawMessage, error) {
	body := e.pageBody(at, listSize)
	body["_source"] = false
	read, err := e.fetch(ctx, body, attempts)
	if err != nil {
		return nil, nil, err
	}
	out := make([]sourceTrace, 0, len(read.hits))
	for _, found := range read.hits {
		out = append(out, found.trace())
	}
	return out, read.after, nil
}
