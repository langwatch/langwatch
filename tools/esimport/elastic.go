package esimport

import (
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
	size    int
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
			client: &http.Client{Transport: transport, Timeout: 5 * time.Minute},
			base:   o.ElasticURL, header: header, backoff: o.backoff,
		},
		index: o.Index, project: project, size: o.Batch * o.Concurrency,
	}
}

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

func (e *elastic) search(ctx context.Context, body object) ([]byte, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	path := "/" + url.PathEscape(e.index) + "/_search?ignore_unavailable=true&allow_no_indices=false"
	answer, err := e.retrying(ctx, question{method: http.MethodPost, path: path, body: encoded})
	if err != nil {
		return nil, fmt.Errorf("elasticsearch: %w", err)
	}
	return answer, nil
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

// next reads the page after a position. A page too heavy for the cluster is halved, down to one
// document, which is then left out and named.
func (e *elastic) next(ctx context.Context, at position) (page, error) {
	for {
		out, err := e.fetch(ctx, e.pageBody(at, e.size))
		if err == nil || ctx.Err() != nil || !mayPass(errors.Unwrap(err)) {
			return out, err
		}
		if e.size > 1 {
			e.size /= 2
			continue
		}
		stepped, peekErr := e.stepOver(ctx, at)
		if peekErr != nil {
			return page{}, errors.Join(err, peekErr)
		}
		return stepped, nil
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

func (e *elastic) fetch(ctx context.Context, body object) (page, error) {
	answer, err := e.search(ctx, body)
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

// stepOver finds the next document without loading it, and moves past it.
func (e *elastic) stepOver(ctx context.Context, at position) (page, error) {
	body := e.pageBody(at, 1)
	body["_source"] = false
	peeked, err := e.fetch(ctx, body)
	if err != nil || len(peeked.hits) == 0 {
		return page{}, err
	}
	return page{after: peeked.after, unreadable: []string{peeked.hits[0].ID}}, nil
}
