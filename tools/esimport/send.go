package esimport

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
)

// item is one trace on its way: the document it came from, and what became of it.
type item struct {
	document object
	// source is where the scan finds the document again.
	source sourceTrace
	converted
	encoded []byte
	outcome result
}

const (
	statusImported     = "imported"
	statusRejected     = "rejected"
	statusFailed       = "failed"
	statusOverLimit    = "over_limit"
	statusAlreadyThere = "already_there"
)

var errMonthFull = errors.New("the plan's month is full: a trace that started in the current month counts towards it like any other. Traces of earlier months are imported without counting. Run this again next month or on a larger plan, it goes on where it stopped")

type sender struct {
	langwatch
	project     string
	batch       int
	maxBytes    int
	concurrency int
}

// send delivers every item and fills its outcome. It answers an error when the install refuses a
// request as a whole.
func (s sender) send(ctx context.Context, items []*item) error {
	batches := s.batches(items)
	return s.parallel(len(batches), func(index int) error { return s.deliver(ctx, batches[index]) })
}

func (s sender) parallel(count int, work func(index int) error) error {
	problems := make([]error, count)
	slots := make(chan struct{}, s.concurrency)
	var group sync.WaitGroup
	for index := range count {
		slots <- struct{}{}
		group.Go(func() {
			defer func() { <-slots }()
			problems[index] = work(index)
		})
	}
	group.Wait()
	for _, problem := range problems {
		if problem != nil {
			return problem
		}
	}
	return nil
}

// batches groups the items by number and size.
func (s sender) batches(items []*item) [][]*item {
	var out [][]*item
	var current []*item
	size := 0
	for _, entry := range s.fitting(items) {
		if len(current) == s.batch || (len(current) > 0 && size+len(entry.encoded) > s.maxBytes) {
			out, current, size = append(out, current), nil, 0
		}
		current, size = append(current, entry), size+len(entry.encoded)+1
	}
	if len(current) > 0 {
		out = append(out, current)
	}
	return out
}

// fitting answers the items a request can hold, and gives the others their outcome.
func (s sender) fitting(items []*item) []*item {
	var out []*item
	for _, entry := range items {
		if len(entry.encoded) > s.maxBytes {
			entry.outcome = result{Status: statusRejected, Error: s.tooLarge(entry)}
			continue
		}
		out = append(out, entry)
	}
	return out
}

func (s sender) tooLarge(entry *item) string {
	return fmt.Sprintf("the trace is %d bytes and the install takes %d in one request: raise OTLP_TRACES_MAX_BODY_BYTES", len(entry.encoded), s.maxBytes)
}

// deliver sends one batch, then the refused traces once more with their chat messages as JSON.
func (s sender) deliver(ctx context.Context, batch []*item) error {
	if err := s.persist(ctx, batch); err != nil {
		return err
	}
	if err := s.sendPlain(ctx, withStatus(batch, statusRejected)); err != nil {
		return err
	}
	if len(withStatus(batch, statusOverLimit)) > 0 {
		return errMonthFull
	}
	return nil
}

// persist sends one batch, then the traces it reported as failed again, until none is left or it
// was tried often enough.
func (s sender) persist(ctx context.Context, batch []*item) error {
	pending := batch
	for attempt := range attempts {
		if err := s.post(ctx, pending); err != nil {
			return err
		}
		if pending = withStatus(batch, statusFailed); len(pending) == 0 || attempt == attempts-1 {
			break
		}
		s.notice.retrying(attempt, fmt.Errorf("%d traces were not stored: %s", len(pending), pending[0].outcome.Error))
		if err := pause(ctx, s.wait(attempt, nil)); err != nil {
			return err
		}
	}
	for _, entry := range pending {
		entry.outcome.Error = fmt.Sprintf("LangWatch did not store the trace in %d tries: %s", attempts, entry.outcome.Error)
	}
	return nil
}

func (s sender) sendPlain(ctx context.Context, refused []*item) error {
	var again []*item
	for _, entry := range refused {
		plain, err := prepare(entry.document, true)
		if err != nil || bytes.Equal(plain.encoded, entry.encoded) {
			continue
		}
		entry.converted, entry.encoded = plain.converted, plain.encoded
		again = append(again, entry)
	}
	if len(again) == 0 {
		return nil
	}
	return s.post(ctx, again)
}

func withStatus(items []*item, status string) []*item {
	var out []*item
	for _, entry := range items {
		if entry.outcome.Status == status {
			out = append(out, entry)
		}
	}
	return out
}

// post sends the items in one request, or in two halves when the install finds it too large.
func (s sender) post(ctx context.Context, items []*item) error {
	results, err := s.langwatch.send(ctx, bodyOf(items))
	var answer *answerError
	if errors.As(err, &answer) && answer.status == http.StatusRequestEntityTooLarge {
		if len(items) == 1 {
			items[0].outcome = result{Status: statusRejected, Error: "the install finds the trace too large for one request"}
			return nil
		}
		half := len(items) / 2
		return errors.Join(s.post(ctx, items[:half]), s.post(ctx, items[half:]))
	}
	if err != nil {
		return fmt.Errorf("sending %d traces, %s to %s: %w", len(items), items[0].traceID, items[len(items)-1].traceID, doorError(err))
	}
	if len(results) != len(items) {
		return fmt.Errorf("langwatch answered %d results for %d traces", len(results), len(items))
	}
	for index, entry := range items {
		entry.outcome = results[index]
	}
	return nil
}

func bodyOf(items []*item) []byte {
	parts := make([]string, 0, len(items))
	for _, entry := range items {
		parts = append(parts, string(entry.encoded))
	}
	return []byte(`{"traces":[` + strings.Join(parts, ",") + "]}")
}

// parts names what a trace is made of, as LangWatch lists it. A user event is a span there, its id
// made from the trace and the event.
func (entry *item) parts() []string {
	var out []string
	for _, one := range listOf(entry.body["spans"]) {
		out = append(out, "span:"+textOf(objectOf(one)["span_id"]))
	}
	for _, one := range listOf(entry.body["evaluations"]) {
		out = append(out, "evaluation:"+textOf(objectOf(one)["evaluation_id"]))
	}
	for _, one := range listOf(entry.body["events"]) {
		sum := sha256.Sum256([]byte(entry.traceID + ":" + textOf(objectOf(one)["event_id"])))
		out = append(out, "span:"+hex.EncodeToString(sum[:])[:16])
	}
	return out
}

// markExisting gives an outcome to the traces the project already holds in full.
func (s sender) markExisting(ctx context.Context, items []*item) error {
	return s.parallel(len(items), func(index int) error {
		there, err := s.find(ctx, items[index].traceID)
		if err == nil && there.isWhole(items[index], s.project) {
			items[index].outcome = result{Status: statusAlreadyThere}
		}
		return err
	})
}

func prepare(document object, plain bool) (*item, error) {
	trace, err := convert(document, plain)
	if err != nil {
		return &item{document: document, converted: trace}, err
	}
	encoded, err := json.Marshal(trace.body)
	return &item{document: document, converted: trace, encoded: encoded}, err
}
