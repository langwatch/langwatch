package esimport

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"slices"
	"time"
)

// askSize is how many traces one question to LangWatch names.
const askSize = 200

type period struct{ from, to time.Time }

// audit looks for every trace of the source in LangWatch, by its id.
type audit struct {
	*importer
	rejected map[string]bool
	// failing are the traces LangWatch never took: they are missing without a look.
	failing map[string]bool
	absent  []sourceTrace
	months  map[string]*MonthCount
	last    string
	// waited is how long the check has waited since a trace last showed up.
	waited time.Duration
}

// check walks the source once more, as far as the import came. The traces the import could not
// take are known, every other one must be there.
func (i *importer) check(ctx context.Context) error {
	if len(i.checkpoint.After) == 0 && !i.checkpoint.Done {
		return fmt.Errorf("the checkpoint %s holds no import to check", i.options.Checkpoint)
	}
	if err := os.Remove(i.missingFile()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	rejected, err := i.rejectedIDs()
	if err != nil {
		return err
	}
	a := audit{importer: i, rejected: rejected, failing: map[string]bool{}, months: map[string]*MonthCount{}}
	for _, trace := range i.checkpoint.Failing {
		a.failing[trace.TraceID] = true
	}
	if err := a.walk(ctx); err != nil {
		return err
	}
	i.summary.audited(a.months)
	return errors.Join(i.missing(), i.unfinished())
}

func (i *importer) missing() error {
	if i.summary.Missing > 0 {
		return fmt.Errorf("%d traces are not in LangWatch, their ids are in %s: when the worker is still behind, run this again with -check", i.summary.Missing, i.summary.MissingFile)
	}
	return nil
}

// unfinished refuses a check as the go-ahead to remove Elasticsearch while traces are only there.
func (i *importer) unfinished() error {
	if i.checkpoint.Done {
		return nil
	}
	return errors.New("the import is not finished: only the traces sent so far were checked, the others are in Elasticsearch alone. Run it again without -check")
}

func (a *audit) walk(ctx context.Context) error {
	at := position{from: a.checkpoint.From, to: a.checkpoint.To}
	for {
		listed, after, err := a.source.list(ctx, at)
		if err != nil {
			return err
		}
		listed, reached := a.imported(listed)
		if err := a.page(ctx, a.expected(listed)); err != nil {
			return err
		}
		if reached {
			return a.miss(a.absent)
		}
		at.after = after
	}
}

// imported cuts the list where the import has come to, and says whether that is reached.
func (a *audit) imported(listed []sourceTrace) ([]sourceTrace, bool) {
	if !a.checkpoint.Done {
		last := hit{Sort: a.checkpoint.After}.trace()
		if index := slices.Index(listed, last); index >= 0 {
			return listed[:index+1], true
		}
	}
	return listed, len(listed) == 0
}

// expected leaves out what the import could not take, and the second copy of a trace that is in
// two indexes.
func (a *audit) expected(listed []sourceTrace) []sourceTrace {
	var out []sourceTrace
	for _, trace := range listed {
		if trace.id == a.last {
			continue
		}
		a.last = trace.id
		row := a.month(trace)
		if a.rejected[trace.id] {
			row.NotImported++
			continue
		}
		row.Expected++
		row.Found++
		if a.failing[trace.id] {
			a.absent = append(a.absent, trace)
			continue
		}
		out = append(out, trace)
	}
	return out
}

func (a *audit) month(trace sourceTrace) *MonthCount {
	key := time.UnixMilli(trace.startedAt).UTC().Format("2006-01")
	if a.months[key] == nil {
		a.months[key] = &MonthCount{Month: key}
	}
	return a.months[key]
}

// page waits for its traces until they are all there, or none has shown up for as long as
// -settle says. What is short then is missing.
func (a *audit) page(ctx context.Context, traces []sourceTrace) error {
	pending, err := a.settle(ctx, slices.Collect(slices.Chunk(traces, askSize)))
	for _, chunk := range pending {
		if err == nil {
			err = a.isolate(ctx, chunk)
		}
	}
	return err
}

// settle answers the chunks that are still short when no more traces show up. The first time none
// does, it looks at the whole of time: a trace may start weeks from what the index says.
func (a *audit) settle(ctx context.Context, pending [][]sourceTrace) ([][]sourceTrace, error) {
	around, isWide := a.near, false
	for before := -1; ; {
		short, absent, err := a.ask(ctx, pending, around)
		if err != nil || absent == 0 || a.stands(absent, before) {
			return short, err
		}
		around = a.near
		if absent == before && !isWide {
			around, isWide = a.always, true
		}
		before, pending = absent, short
		if err := a.wait(ctx, absent); err != nil {
			return nil, err
		}
	}
}

// stands says whether nothing has shown up for as long as -settle says. The first question of a
// page never settles it.
func (a *audit) stands(absent, before int) bool {
	if absent < before {
		a.waited = 0
	}
	return before >= 0 && a.waited >= a.options.SettleFor
}

func (a *audit) wait(ctx context.Context, absent int) error {
	_, _ = fmt.Fprintf(a.log, "waiting for LangWatch to process %d traces\n", absent)
	from := a.now()
	err := pause(ctx, 10*a.options.backoff)
	a.waited += a.now().Sub(from)
	return err
}

// near is the time around a chunk: a trace starts with its earliest span, which may be days from
// what the index says.
func (a *audit) near(chunk []sourceTrace) period {
	return period{
		time.UnixMilli(chunk[0].startedAt).AddDate(0, 0, -7),
		time.UnixMilli(chunk[len(chunk)-1].startedAt).AddDate(0, 0, 7),
	}
}

func (a *audit) always([]sourceTrace) period {
	return period{time.UnixMilli(0), a.now().AddDate(0, 0, 1)}
}

// ask answers the chunks that are not all there, and how many traces they lack.
func (a *audit) ask(ctx context.Context, chunks [][]sourceTrace, around func([]sourceTrace) period) (short [][]sourceTrace, absent int, err error) {
	lacking := make([]int, len(chunks))
	err = a.sender.parallel(len(chunks), func(index int) error {
		chunk := chunks[index]
		ids := idsOf(chunk)
		count, err := a.sender.count(ctx, ids, around(chunk))
		lacking[index] = len(ids) - count
		return err
	})
	for index, chunk := range chunks {
		if lacking[index] > 0 {
			absent += lacking[index]
			short = append(short, chunk)
		}
	}
	return short, absent, err
}

// idsOf names each trace once: two indexes may hold it with different start times.
func idsOf(chunk []sourceTrace) []string {
	out := make([]string, 0, len(chunk))
	for _, trace := range chunk {
		out = append(out, trace.id)
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// isolate halves a chunk down to the traces that are missing, looking at the whole of time.
func (a *audit) isolate(ctx context.Context, chunk []sourceTrace) error {
	ids := idsOf(chunk)
	found, err := a.sender.count(ctx, ids, a.always(chunk))
	if err != nil || found >= len(ids) {
		return err
	}
	if found == 0 {
		return a.miss(chunk)
	}
	half := len(chunk) / 2
	if err := a.isolate(ctx, chunk[:half]); err != nil {
		return err
	}
	return a.isolate(ctx, chunk[half:])
}

func (i *importer) missingFile() string { return i.options.Checkpoint + ".missing.txt" }

func (a *audit) miss(chunk []sourceTrace) error {
	if len(chunk) == 0 {
		return nil
	}
	a.summary.MissingFile = a.missingFile()
	file, err := os.OpenFile(a.missingFile(), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	for _, trace := range chunk {
		a.month(trace).Found--
		_, printed := fmt.Fprintln(file, trace.id)
		err = errors.Join(err, printed)
	}
	return errors.Join(err, file.Close())
}

// rejectedIDs reads the traces every run of this import left behind.
func (i *importer) rejectedIDs() (map[string]bool, error) {
	out := map[string]bool{}
	file, err := os.Open(i.rejectedFile())
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	i.summary.RejectedFile = i.rejectedFile()
	lines := bufio.NewScanner(file)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		var line rejection
		if err := json.Unmarshal(lines.Bytes(), &line); err != nil {
			return nil, fmt.Errorf("%s: %w", i.rejectedFile(), err)
		}
		out[line.TraceID] = true
	}
	return out, lines.Err()
}
