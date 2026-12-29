package esimport

import (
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
	Project            string    `json:"project"`
	DryRun             bool      `json:"dry_run"`
	SourceTraces       int       `json:"source_traces"`
	Oldest             time.Time `json:"oldest"`
	Outside            int       `json:"outside"`
	Read               int       `json:"read"`
	Bytes              int64     `json:"bytes"`
	Imported           int       `json:"imported"`
	Uncounted          int       `json:"uncounted"`
	AlreadyThere       int       `json:"already_there"`
	NotImported        int       `json:"not_imported"`
	Failing            int       `json:"failing"`
	SkippedEvaluations int       `json:"skipped_evaluations"`
	Seconds            float64   `json:"seconds"`
	PerSecond          float64   `json:"traces_per_second"`
	Checkpoint         string    `json:"checkpoint"`
	RejectedFile       string    `json:"rejected_file,omitempty"`
	// Finished says whether every trace of the range was sent: a check answers for no others.
	Finished    bool         `json:"finished"`
	Checked     bool         `json:"checked"`
	Missing     int          `json:"missing"`
	MissingFile string       `json:"missing_file,omitempty"`
	Months      []MonthCount `json:"months"`
	checkpoint  *Checkpoint
}

// MonthCount compares one calendar month, UTC. Found is known after a check only: how many of the
// expected traces LangWatch holds.
type MonthCount struct {
	Month       string `json:"month"`
	Expected    int    `json:"expected"`
	Found       int    `json:"found"`
	NotImported int    `json:"not_imported"`
}

func (m MonthCount) missing() int { return max(0, m.Expected-m.Found) }

// total fills the totals over every run of this import from the checkpoint. The months of a check
// stay as it found them.
func (s *Summary) total() {
	s.Imported, s.AlreadyThere, s.NotImported = 0, 0, s.checkpoint.Unreadable
	months := []MonthCount{}
	for _, key := range slices.Sorted(maps.Keys(s.checkpoint.Months)) {
		entry := s.checkpoint.Months[key]
		s.Imported += entry.Imported
		s.AlreadyThere += entry.AlreadyThere
		s.NotImported += entry.NotImported
		months = append(months, MonthCount{
			Month: key, Expected: entry.Imported + entry.AlreadyThere, NotImported: entry.NotImported,
		})
	}
	if !s.Checked {
		s.Months = months
	}
	s.Failing = len(s.checkpoint.Failing)
	s.Finished = s.checkpoint.Done && !s.DryRun
	s.Uncounted, s.SkippedEvaluations = s.checkpoint.Uncounted, s.checkpoint.SkippedEvaluations
}

// audited takes over the months as the check found them.
func (s *Summary) audited(months map[string]*MonthCount) {
	s.Checked, s.Months, s.Missing = true, nil, 0
	for _, key := range slices.Sorted(maps.Keys(months)) {
		s.Months = append(s.Months, *months[key])
		s.Missing += months[key].missing()
	}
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
	line("traces LangWatch had already, not sent again", s.AlreadyThere)
	line("traces not imported", s.NotImported)
	if !s.Finished && !s.DryRun {
		line("the import is not finished", "traces are left in Elasticsearch, run it again")
	}
	if s.Failing > 0 {
		line("traces LangWatch failed to store, run this again", s.Failing)
	}
	if s.Outside > 0 {
		line("traces outside the range or without a start time", s.Outside)
	}
	line("evaluations left out, they never finished", s.SkippedEvaluations)
	line("this run", fmt.Sprintf("%d traces, %.1f MB, in %.0f s: %.1f a second", s.Read, float64(s.Bytes)/1e6, s.Seconds, s.PerSecond))
	if s.RejectedFile != "" {
		line("reasons", s.RejectedFile)
	}
	if s.MissingFile != "" {
		line("missing traces", s.MissingFile)
	}
	if s.Checked {
		s.printMonths(table)
	}
	return table.Flush()
}

func (s *Summary) printMonths(table io.Writer) {
	_, _ = fmt.Fprintln(table, "\t\nmonth\timported\tin LangWatch\tmissing\tnot imported")
	for _, row := range s.Months {
		_, _ = fmt.Fprintf(table, "%s\t%d\t%d\t%d\t%d\n", row.Month, row.Expected, row.Found, row.missing(), row.NotImported)
	}
}
