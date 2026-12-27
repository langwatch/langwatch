package esimport

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"
)

// failing is a trace LangWatch could not take in any try. It stays in the checkpoint until a later
// try succeeds: such a trace is not refused, and may be fine once an outage is over.
type failing struct {
	TraceID   string `json:"trace_id"`
	StartedAt int64  `json:"started_at"`
	Reason    string `json:"reason"`
}

// mostFailing is how many traces in a row may fail before the install is taken to be down. Up to
// that many are sent again at the end, and the import goes on.
const mostFailing = 5

// watch stops the import when more traces failed in a row than that, over requests and pages.
func (i *importer) watch(sent []*item) error {
	for _, entry := range sent {
		switch entry.outcome.Status {
		case statusImported:
			i.inARow = nil
		case statusFailed:
			i.inARow = append(i.inARow, entry.traceID)
		}
		if len(i.inARow) > mostFailing {
			return fmt.Errorf(
				"%d traces in a row were not stored, %s to %s: %s. Run this again when LangWatch stores traces, it goes on with these",
				len(i.inARow), i.inARow[0], entry.traceID, entry.outcome.Error,
			)
		}
	}
	return nil
}

// sendFailing sends the traces that failed before once more, those of earlier runs too.
func (i *importer) sendFailing(ctx context.Context) error {
	for waiting := range slices.Chunk(slices.Clone(i.checkpoint.Failing), i.source.full) {
		if err := i.resend(ctx, waiting); err != nil {
			return err
		}
	}
	return i.leftBehind()
}

func (i *importer) resend(ctx context.Context, waiting []failing) error {
	items, err := i.again(ctx, waiting)
	if err != nil {
		return err
	}
	// However many of them fail again, the others leave the list and the next part is sent.
	if err := i.deliver(ctx, items, true); err != nil {
		return err
	}
	i.checkpoint.Failing = i.checkpoint.Failing[len(waiting):]
	for _, entry := range items {
		if err := i.tally(entry); err != nil {
			return err
		}
	}
	if err := i.save(); err != nil {
		return err
	}
	return i.pace.sent(ctx, items)
}

var (
	errGone       = errors.New("elasticsearch does not have the trace any more")
	errUnreadable = errors.New("elasticsearch could not load the document")
)

// again reads the documents of traces once more. One that Elasticsearch cannot give has its
// outcome already, and only a search that fails stops the import.
func (i *importer) again(ctx context.Context, waiting []failing) ([]*item, error) {
	out := make([]*item, 0, len(waiting))
	for _, trace := range waiting {
		found, err := i.source.document(ctx, sourceTrace{id: trace.TraceID, startedAt: trace.StartedAt})
		switch {
		case errors.Is(err, errGone) || errors.Is(err, errUnreadable):
			out = append(out, &item{
				converted: converted{traceID: trace.TraceID, startedAt: trace.StartedAt},
				outcome:   result{Status: statusRejected, Error: err.Error()},
			})
		case err != nil:
			return nil, fmt.Errorf("reading the trace %s again: %w", trace.TraceID, err)
		default:
			out = append(out, itemOf(found))
		}
	}
	return out, nil
}

// leftBehind is the error of an import that ends while LangWatch still lacks traces.
func (i *importer) leftBehind() error {
	left := i.checkpoint.Failing
	if len(left) == 0 {
		return nil
	}
	return fmt.Errorf(
		"%d traces are not in LangWatch, which failed to store them each time, %s to %s: %s. Run this again, without -check, to send them once more: their ids are under \"failing\" in %s",
		len(left), left[0].TraceID, left[len(left)-1].TraceID, left[0].Reason, i.options.Checkpoint,
	)
}

// hitOf picks the document of one trace out of a page.
func hitOf(hits []hit, id string) (hit, bool) {
	at := slices.IndexFunc(hits, func(found hit) bool { return found.trace().id == id })
	if at < 0 {
		return hit{}, false
	}
	return hits[at], true
}

// document loads one trace by its place in the scan.
func (e *elastic) document(ctx context.Context, trace sourceTrace) (hit, error) {
	at := time.UnixMilli(trace.startedAt)
	for place := (position{from: at, to: at}); ; {
		read, err := e.next(ctx, place)
		if err != nil {
			return hit{}, err
		}
		if found, ok := hitOf(read.hits, trace.id); ok {
			return found, nil
		}
		if slices.Contains(read.unreadable, trace.id) {
			return hit{}, errUnreadable
		}
		if len(read.after) == 0 {
			return hit{}, errGone
		}
		place.after = read.after
	}
}
