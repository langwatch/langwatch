package esimport

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"strings"
	"time"
)

// month is what the import did with the traces that started in one calendar month, UTC.
type month struct {
	Imported     int `json:"imported"`
	AlreadyThere int `json:"already_there"`
	NotImported  int `json:"not_imported"`
}

// Checkpoint is how far an import came. It is written after every page.
type Checkpoint struct {
	// Elastic and LangWatch are the addresses of the import, without credentials.
	Elastic        string          `json:"elasticsearch"`
	LangWatch      string          `json:"langwatch"`
	Project        string          `json:"project"`
	ElasticProject string          `json:"elastic_project"`
	Index          string          `json:"index"`
	From           time.Time       `json:"from"`
	To             time.Time       `json:"to"`
	After          json.RawMessage `json:"after,omitempty"`
	LastTraceID    string          `json:"last_trace_id,omitempty"`
	// Sending is how many documents past After were on their way: after a stop they may be there.
	Sending int `json:"sending,omitempty"`
	// Failing are the traces before After that LangWatch could not take yet.
	Failing            []failing         `json:"failing,omitempty"`
	Done               bool              `json:"done"`
	Months             map[string]*month `json:"months"`
	Uncounted          int               `json:"uncounted"`
	Unreadable         int               `json:"unreadable"`
	SkippedEvaluations int               `json:"skipped_evaluations"`
}

// openCheckpoint reads the file of an earlier run, or starts a new one when there is none.
func openCheckpoint(path string, fresh Checkpoint, given bounds) (*Checkpoint, error) {
	fresh.Months = map[string]*month{}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return &fresh, nil
	}
	if err != nil {
		return nil, err
	}
	stored := Checkpoint{Months: map[string]*month{}}
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, fmt.Errorf("the checkpoint %s is not readable: %w", path, err)
	}
	sameSource := stored.Elastic == fresh.Elastic && stored.LangWatch == fresh.LangWatch &&
		stored.Project == fresh.Project && stored.ElasticProject == fresh.ElasticProject &&
		stored.Index == fresh.Index
	sameRange := (!given.from || stored.From.Equal(fresh.From)) && (!given.to || stored.To.Equal(fresh.To))
	if !sameSource || !sameRange {
		return nil, fmt.Errorf(
			"the checkpoint %s is of another import (project %s, index %s of %s into %s, %s to %s): name another file with -checkpoint, and add -skip-existing when only an address has changed",
			path, stored.ElasticProject, stored.Index, stored.Elastic, stored.LangWatch,
			stored.From.Format(time.DateOnly), stored.To.Format(time.DateOnly),
		)
	}
	return &stored, nil
}

// addressOf is where a URL points, without the user and password it may hold.
func addressOf(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return strings.ToLower(parsed.Scheme+"://"+parsed.Host) + strings.TrimRight(parsed.EscapedPath(), "/")
}

// save replaces the file in one step, so a stop in the middle keeps the earlier one.
func (c *Checkpoint) save(path string) error {
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(path+".tmp", append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

func (c *Checkpoint) month(startedAt int64) *month {
	key := time.UnixMilli(startedAt).UTC().Format("2006-01")
	if c.Months[key] == nil {
		c.Months[key] = &month{}
	}
	return c.Months[key]
}

// startsAt is where the remaining traces begin.
func (c *Checkpoint) startsAt() time.Time {
	position, _ := decodeJSON(c.After)
	values := listOf(position)
	if len(values) == 0 {
		return c.From
	}
	at, ok := millisOf(values[0])
	if !ok {
		return c.From
	}
	return time.UnixMilli(at).UTC()
}
