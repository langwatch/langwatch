package esimport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"slices"
	"text/tabwriter"
	"time"
)

// Summary is what a run did, and what the final count found.
type Summary struct {
	Project            string       `json:"project"`
	DryRun             bool         `json:"dry_run"`
	SourceTraces       int          `json:"source_traces"`
	Oldest             time.Time    `json:"oldest"`
	Read               int          `json:"read"`
	Bytes              int64        `json:"bytes"`
	Imported           int          `json:"imported"`
	Uncounted          int          `json:"uncounted"`
	AlreadyThere       int          `json:"already_there"`
	NotImported        int          `json:"not_imported"`
	SkippedEvaluations int          `json:"skipped_evaluations"`
	Seconds            float64      `json:"seconds"`
	PerSecond          float64      `json:"traces_per_second"`
	Checkpoint         string       `json:"checkpoint"`
	RejectedFile       string       `json:"rejected_file,omitempty"`
	Checked            bool         `json:"checked"`
	Missing            int          `json:"missing"`
	Months             []MonthCount `json:"months"`
	checkpoint         *Checkpoint
}

// MonthCount compares one calendar month, UTC. Found also counts traces the project had already.
type MonthCount struct {
	Month       string `json:"month"`
	Expected    int    `json:"expected"`
	Found       int    `json:"found"`
	NotImported int    `json:"not_imported"`
}

func (m MonthCount) missing() int { return max(0, m.Expected-m.Found) }

// total fills the totals over every run of this import from the checkpoint.
func (s *Summary) total() {
	s.Imported, s.AlreadyThere, s.NotImported, s.Missing = 0, 0, s.checkpoint.Unreadable, 0
	found := map[string]int{}
	for _, counted := range s.Months {
		found[counted.Month] = counted.Found
	}
	s.Months = nil
	for _, key := range slices.Sorted(maps.Keys(s.checkpoint.Months)) {
		entry := s.checkpoint.Months[key]
		s.Imported += entry.Imported
		s.AlreadyThere += entry.AlreadyThere
		s.NotImported += entry.NotImported
		row := MonthCount{
			Month: key, Expected: entry.Imported + entry.AlreadyThere, Found: found[key], NotImported: entry.NotImported,
		}
		s.Months = append(s.Months, row)
		s.Missing += row.missing()
	}
	s.Uncounted, s.SkippedEvaluations = s.checkpoint.Uncounted, s.checkpoint.SkippedEvaluations
}

// check counts what LangWatch can read, month by month, until everything is there or the count
// has stood still for as long as -settle says.
func (i *importer) check(ctx context.Context) error {
	i.summary.Checked = true
	best, since := -1, i.now()
	for {
		found, err := i.countMonths(ctx)
		if err != nil {
			return err
		}
		if found > best {
			best, since = found, i.now()
		}
		if done, err := i.settled(since); done {
			return err
		}
		_, _ = fmt.Fprintf(i.log, "waiting for LangWatch to process %d traces\n", i.summary.Missing)
		if err := pause(ctx, 10*i.options.backoff); err != nil {
			return err
		}
	}
}

func (i *importer) settled(since time.Time) (bool, error) {
	if i.summary.Missing == 0 {
		return true, nil
	}
	if i.now().Sub(since) < i.options.SettleFor {
		return false, nil
	}
	return true, fmt.Errorf("LangWatch shows %d traces fewer than were imported: the table names the months. When the worker is still behind, run this again with -check", i.summary.Missing)
}

func (i *importer) countMonths(ctx context.Context) (int, error) {
	i.summary.total()
	total := 0
	for index := range i.summary.Months {
		row := &i.summary.Months[index]
		if row.Expected == 0 {
			continue
		}
		start, err := time.Parse("2006-01", row.Month)
		if err != nil {
			return 0, err
		}
		row.Found, err = i.sender.count(ctx, start, start.AddDate(0, 1, 0).Add(-time.Millisecond))
		if err != nil {
			return 0, err
		}
		total += min(row.Found, row.Expected)
	}
	i.summary.total()
	return total, nil
}

// Print writes the summary for a person, or as JSON.
func (s *Summary) Print(out io.Writer, asJSON bool) error {
	s.total()
	if asJSON {
		encoder := json.NewEncoder(out)
		encoder.SetIndent("", "  ")
		return encoder.Encode(s)
	}
	verb := "imported"
	if s.DryRun {
		verb = "would import"
	}
	table := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	line := func(label string, value any) { _, _ = fmt.Fprintf(table, "%s\t%v\n", label, value) }
	line("project", s.Project)
	line("traces "+verb, s.Imported)
	line("  of earlier months, not counted towards the plan", s.Uncounted)
	line("  of the current month, counted", s.Imported-s.Uncounted)
	line("traces LangWatch had already", s.AlreadyThere)
	line("traces not imported", s.NotImported)
	line("evaluations left out, they never finished", s.SkippedEvaluations)
	line("this run", fmt.Sprintf("%d traces, %.1f MB, in %.0f s: %.1f a second", s.Read, float64(s.Bytes)/1e6, s.Seconds, s.PerSecond))
	if s.RejectedFile != "" {
		line("reasons", s.RejectedFile)
	}
	if s.Checked {
		line("", "")
		_, _ = fmt.Fprintln(table, "month\timported\tin LangWatch\tmissing\tnot imported")
		for _, row := range s.Months {
			_, _ = fmt.Fprintf(table, "%s\t%d\t%d\t%d\t%d\n", row.Month, row.Expected, row.Found, row.missing(), row.NotImported)
		}
	}
	return table.Flush()
}
