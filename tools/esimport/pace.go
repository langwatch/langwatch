package esimport

import (
	"context"
	"fmt"
	"slices"
	"time"
)

// sentPage is what one page added to the install: the traces it took, and the days they are of.
type sentPage struct {
	ids  []string
	near period
}

// pace holds the import back while the install still has many traces to store. The import door
// answers once traces are queued, so a slow worker would otherwise fill the queue's memory.
type pace struct {
	*importer
	pages []sentPage
	ahead int
	since time.Time
}

// sent notes a page, then waits while more traces than -ahead may still be on their way.
func (p *pace) sent(ctx context.Context, items []*item) error {
	taken := withStatus(items, statusImported)
	if len(taken) == 0 {
		return nil
	}
	started := make([]int64, 0, len(taken))
	page := sentPage{ids: make([]string, 0, len(taken))}
	for _, entry := range taken {
		page.ids, started = append(page.ids, entry.traceID), append(started, entry.startedAt)
	}
	page.near = period{
		time.UnixMilli(slices.Min(started)).AddDate(0, 0, -7), time.UnixMilli(slices.Max(started)).AddDate(0, 0, 7),
	}
	p.pages, p.ahead = append(p.pages, page), p.ahead+len(page.ids)
	for p.ahead > p.options.Ahead {
		oldest := p.pages[0]
		if err := p.stored(ctx, oldest); err != nil {
			return err
		}
		p.pages, p.ahead = p.pages[1:], p.ahead-len(oldest.ids)
	}
	return nil
}

// stored waits until the install holds half of a page. Traces are stored about in the order they
// were sent, so the worker has come that far, and one it could not store holds nothing back.
func (p *pace) stored(ctx context.Context, page sentPage) error {
	p.since = p.now()
	before := -1
	for attempt := 0; ; attempt++ {
		found, err := p.found(ctx, page)
		if err != nil || 2*found >= len(page.ids) {
			return err
		}
		if found > before {
			before, p.since = found, p.now()
		}
		if p.now().Sub(p.since) >= p.options.SettleFor {
			return fmt.Errorf(
				"langwatch took the traces but stored none of them for %s: check that the worker runs, then run this again, it goes on where it stopped",
				p.options.SettleFor,
			)
		}
		p.sender.notice.waiting(attempt, fmt.Sprintf("waiting for the workers, %d traces are on their way", p.ahead))
		if err := pause(ctx, 2*p.options.backoff); err != nil {
			return err
		}
	}
}

func (p *pace) found(ctx context.Context, page sentPage) (int, error) {
	chunks := slices.Collect(slices.Chunk(page.ids, askSize))
	counts := make([]int, len(chunks))
	err := p.sender.parallel(len(chunks), func(index int) error {
		count, err := p.sender.count(ctx, chunks[index], page.near)
		counts[index] = count
		return err
	})
	total := 0
	for _, count := range counts {
		total += count
	}
	return total, err
}
