// Package esimport brings the traces a LangWatch of version 1 or 2 kept in Elasticsearch into a
// self-hosted version 3, through its import door (ADR-289). Elasticsearch is only read.
package esimport

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strings"
	"time"
	"unicode"
)

type importer struct {
	options    Options
	settings   settings
	source     *elastic
	sender     sender
	checkpoint *Checkpoint
	summary    *Summary
	log        io.Writer
	now        func() time.Time
	started    time.Time
	pace       *pace
	// inARow are the traces that failed since the last one that was stored.
	inARow []string
	// named counts the reasons a dry run has printed, their numbers left out.
	named map[string]int
}

// stopped is an import someone ended before it was done.
type stopped struct{ again string }

func (s stopped) Error() string    { return "stopped" + s.again }
func (s stopped) Is(is error) bool { return is == context.Canceled }

// Run carries out one import, a dry run or a count check.
func Run(ctx context.Context, options Options, log io.Writer) (*Summary, error) {
	summary, err := run(ctx, options, log)
	if ctx.Err() == nil || !errors.Is(err, context.Canceled) {
		return summary, err
	}
	if options.DryRun || options.CheckOnly {
		return summary, stopped{}
	}
	return summary, stopped{again: ": run the same command again, it goes on from here"}
}

func run(ctx context.Context, options Options, log io.Writer) (*Summary, error) {
	importer, err := open(ctx, options, log)
	if err != nil {
		return nil, err
	}
	if err := importer.outside(ctx); err != nil {
		return importer.summary, err
	}
	if options.CheckOnly {
		return importer.summary, errors.Join(importer.check(ctx), importer.leftBehind())
	}
	if err := importer.preflight(ctx); err != nil {
		return importer.summary, err
	}
	err = importer.scan(ctx)
	if err == nil {
		err = importer.sendFailing(ctx)
	}
	importer.finish()
	if options.DryRun || options.Limit > 0 || !importer.checkpoint.Done {
		return importer.summary, err
	}
	return importer.summary, errors.Join(err, importer.check(ctx))
}

func open(ctx context.Context, options Options, log io.Writer) (*importer, error) {
	target := newLangWatch(options)
	target.notice = &notice{log: log}
	limits, err := target.settings(ctx)
	if err != nil {
		return nil, err
	}
	project := options.ElasticProject
	if project == "" {
		project = limits.ProjectID
	}
	if options.Checkpoint == "" {
		options.Checkpoint = "esimport-" + project + ".json"
	}
	fresh := Checkpoint{
		Elastic: addressOf(options.ElasticURL), LangWatch: addressOf(options.LangWatchURL),
		Project: limits.ProjectID, ElasticProject: project, Index: options.Index, From: options.From, To: options.To,
		Months: map[string]*month{},
	}
	checkpoint := &fresh
	if !options.DryRun {
		if checkpoint, err = openCheckpoint(options.Checkpoint, fresh, options.given); err != nil {
			return nil, err
		}
	}
	source := newElastic(options, project)
	source.notice = target.notice
	out := &importer{
		options: options, settings: limits, source: source, checkpoint: checkpoint,
		sender: sender{
			langwatch: target, project: limits.ProjectID, batch: min(options.Batch, limits.MaxTraces),
			maxBytes: limits.MaxBodyBytes - limits.MaxBodyBytes/20, concurrency: options.Concurrency,
		},
		summary: &Summary{
			Project: limits.ProjectID, DryRun: options.DryRun, Checkpoint: options.Checkpoint, checkpoint: checkpoint,
		},
		log: log, now: time.Now, started: time.Now(), named: map[string]int{},
	}
	out.pace = &pace{importer: out}
	return out, nil
}

// preflight refuses before anything is sent when a trace would be refused or deleted at once.
func (i *importer) preflight(ctx context.Context) error {
	if i.checkpoint.Done {
		return nil
	}
	if err := i.sender.mayRead(ctx, i.now()); err != nil {
		return err
	}
	from := i.checkpoint.startsAt()
	count, oldest, err := i.source.overview(ctx, from, i.checkpoint.To)
	if err != nil {
		return err
	}
	if count == 0 && len(i.checkpoint.After) == 0 {
		return fmt.Errorf(
			"no traces of project %s in %s: name the project id Elasticsearch knows with -es-project, or the index with -index",
			i.checkpoint.ElasticProject, i.options.Index,
		)
	}
	i.summary.SourceTraces, i.summary.Oldest = count, oldest
	_, _ = fmt.Fprintf(i.log, "%d traces to import, the oldest started on %s\n", count, oldest.Format(time.DateOnly))
	if count == 0 {
		return nil
	}
	return i.settings.fits(oldest, i.now())
}

// outside counts the traces the range leaves out, those without a usable start time among them.
func (i *importer) outside(ctx context.Context) error {
	all, err := i.source.count(ctx, i.source.all())
	if err != nil {
		return err
	}
	inside, err := i.source.count(ctx, i.source.query(i.checkpoint.From, i.checkpoint.To))
	if err != nil {
		return err
	}
	if i.summary.Outside = all - inside; i.summary.Outside > 0 {
		_, _ = fmt.Fprintf(i.log, "%d more traces are outside the range or have no start time, they are left out\n", i.summary.Outside)
	}
	return nil
}

const day = 24 * time.Hour

// fits checks the oldest trace against the reach of the import and the retention of the project,
// with a week to spare for the import itself.
func (s settings) fits(oldest, now time.Time) error {
	age := int(math.Ceil(now.Sub(oldest).Hours() / 24))
	if age > s.MaxPastDays {
		return fmt.Errorf(
			"the oldest trace started %d days ago and an import reaches back %d days: start later with -from %s",
			age, s.MaxPastDays, now.Add(-time.Duration(s.MaxPastDays-7)*day).Format(time.DateOnly),
		)
	}
	if s.RetentionDays > 0 && age+7 > s.RetentionDays {
		weeks := (age + 7 + 6) / 7
		return fmt.Errorf(
			"the project keeps traces for %d days and the oldest trace to import started %d days ago, so LangWatch would delete it. Under Settings > Data Retention, set the retention of traces for this project to at least %d weeks (%d days), or start later with -from. Without a license the retention is 49 days and cannot be changed",
			s.RetentionDays, age, weeks, weeks*7,
		)
	}
	return nil
}

type fetched struct {
	page
	err error
}

// scan walks the source page by page, reading the next page while one is being sent.
func (i *importer) scan(ctx context.Context) error {
	if i.checkpoint.Done {
		return nil
	}
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	for next := range i.read(ctx) {
		i.limit(&next.page)
		if err := i.handle(ctx, next); err != nil {
			return err
		}
		if i.limitReached() {
			return nil
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	i.checkpoint.Done = true
	return i.save()
}

// limit cuts a page where -limit ends the run, so that the next run starts right there.
func (i *importer) limit(next *page) {
	left := i.options.Limit - i.summary.Read
	if i.options.Limit > 0 && len(next.hits) > left {
		next.hits = next.hits[:left]
		next.after = next.hits[left-1].Sort
	}
}

func (i *importer) limitReached() bool {
	return i.options.Limit > 0 && i.summary.Read >= i.options.Limit
}

func (i *importer) read(ctx context.Context) <-chan fetched {
	out := make(chan fetched, 1)
	at := position{from: i.checkpoint.From, to: i.checkpoint.To, after: i.checkpoint.After}
	go func() {
		defer close(out)
		for {
			next, err := i.source.next(ctx, at)
			if err == nil && len(next.after) == 0 {
				return
			}
			at.after = next.after
			if !offer(ctx, out, fetched{next, err}) || err != nil {
				return
			}
		}
	}()
	return out
}

func offer(ctx context.Context, out chan<- fetched, next fetched) bool {
	select {
	case out <- next:
		return true
	case <-ctx.Done():
		return false
	}
}

// handle imports one page, notes what became of each trace, and moves the checkpoint past it.
func (i *importer) handle(ctx context.Context, read fetched) error {
	if read.err != nil {
		return read.err
	}
	items, last := i.items(read.page)
	documents := len(read.hits) + len(read.unreadable)
	// After a stop, the traces that were on their way may have arrived.
	doubtful := i.checkpoint.Sending
	i.checkpoint.Sending = max(doubtful, documents)
	if err := i.save(); err != nil {
		return err
	}
	if err := i.deliver(ctx, items, doubtful > 0 || i.options.SkipExisting); err != nil {
		return err
	}
	if err := i.watch(items); err != nil {
		return err
	}
	i.checkpoint.After, i.checkpoint.LastTraceID = read.after, last
	i.checkpoint.Sending = max(0, doubtful-documents)
	if err := i.note(items, read.unreadable); err != nil {
		return err
	}
	i.progress()
	if err := i.save(); err != nil {
		return err
	}
	return i.pace.sent(ctx, items)
}

// note tallies what became of a page.
func (i *importer) note(items []*item, unreadable []string) error {
	for _, entry := range items {
		i.summary.Read++
		i.summary.Bytes += int64(len(entry.encoded))
		if err := i.tally(entry); err != nil {
			return err
		}
	}
	for _, id := range unreadable {
		i.checkpoint.Unreadable++
		if err := i.reject(id, errUnreadable.Error()); err != nil {
			return err
		}
	}
	return nil
}

func (i *importer) deliver(ctx context.Context, items []*item, lookFirst bool) error {
	if i.options.DryRun {
		i.sender.fitting(withStatus(items, ""))
		return nil
	}
	ready := withStatus(items, "")
	if lookFirst {
		if err := i.sender.markExisting(ctx, ready); err != nil {
			return err
		}
		ready = withStatus(ready, "")
	}
	return i.sender.send(ctx, ready)
}

// items converts the documents of a page, leaving out the second copy of a trace that is in two
// indexes, and answers the last trace for the next page to compare with.
func (i *importer) items(read page) (out []*item, last string) {
	last = i.checkpoint.LastTraceID
	for _, found := range read.hits {
		entry := itemOf(found)
		if entry.traceID != "" && entry.traceID == last {
			continue
		}
		last = entry.traceID
		out = append(out, entry)
	}
	return out, last
}

// itemOf converts one document. One that cannot be converted has its outcome already.
func itemOf(found hit) *item {
	decoded, err := decodeJSON(found.Source)
	document := objectOf(decoded)
	if err != nil || document == nil {
		return &item{
			converted: converted{traceID: found.ID},
			outcome:   result{Status: statusRejected, Error: "the document is not readable"},
		}
	}
	entry, err := prepare(document, false)
	entry.source = found.trace()
	if entry.traceID == "" {
		entry.traceID = entry.source.id
	}
	if err != nil {
		entry.outcome = result{Status: statusRejected, Error: err.Error()}
	}
	return entry
}

// tally notes what became of a trace. One that failed is counted when a later try decides it.
func (i *importer) tally(entry *item) error {
	if entry.outcome.Status == statusFailed {
		i.checkpoint.Failing = append(i.checkpoint.Failing, failing{
			TraceID: entry.source.id, StartedAt: entry.source.startedAt, Reason: entry.outcome.Error,
		})
		return nil
	}
	i.checkpoint.SkippedEvaluations += entry.skippedEvaluations
	month := i.checkpoint.month(cmp.Or(entry.startedAt, entry.source.startedAt))
	switch entry.outcome.Status {
	case statusImported, "":
		month.Imported++
		if !i.counted(entry) {
			i.checkpoint.Uncounted++
		}
	case statusAlreadyThere:
		month.AlreadyThere++
	default:
		month.NotImported++
		return i.reject(entry.traceID, entry.outcome.Error)
	}
	return nil
}

// counted is the install's own answer, and in a dry run what it would be.
func (i *importer) counted(entry *item) bool {
	if !i.options.DryRun {
		return entry.outcome.Counted
	}
	now := i.now().UTC()
	return entry.startedAt >= time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC).UnixMilli()
}

// mostNamed is how many traces a dry run prints for one reason.
const mostNamed = 20

func withoutDigits(r rune) rune {
	if unicode.IsDigit(r) {
		return -1
	}
	return r
}

type rejection struct {
	TraceID string `json:"trace_id"`
	Reason  string `json:"reason"`
}

func (i *importer) rejectedFile() string { return i.options.Checkpoint + ".rejected.jsonl" }

// reject writes a trace that stays behind to the list beside the checkpoint.
func (i *importer) reject(traceID, reason string) error {
	if i.options.DryRun {
		kind := strings.Map(withoutDigits, reason)
		if i.named[kind]++; i.named[kind] <= mostNamed {
			_, _ = fmt.Fprintf(i.log, "would not be imported: %s: %s\n", traceID, reason)
		}
		return nil
	}
	i.summary.RejectedFile = i.rejectedFile()
	line, err := json.Marshal(rejection{TraceID: traceID, Reason: reason})
	if err != nil {
		return err
	}
	file, err := os.OpenFile(i.summary.RejectedFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(append(line, '\n'))
	return errors.Join(err, file.Close())
}

func (i *importer) save() error {
	if i.options.DryRun {
		return nil
	}
	return i.checkpoint.save(i.options.Checkpoint)
}

func (i *importer) progress() {
	i.finish()
	_, _ = fmt.Fprintf(i.log, "%s  %d of %d traces, %.0f a second, at %s\n",
		i.now().Format(time.TimeOnly), i.summary.Read, i.summary.SourceTraces, i.summary.PerSecond,
		i.checkpoint.startsAt().Format(time.DateOnly))
}

func (i *importer) finish() {
	i.summary.Seconds = i.now().Sub(i.started).Seconds()
	if i.summary.Seconds > 0 {
		i.summary.PerSecond = float64(i.summary.Read) / i.summary.Seconds
	}
}
