package esimport

import (
	"cmp"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"
)

// Options are one run's settings. Credentials come from the environment only.
type Options struct {
	ElasticURL      string
	ElasticKey      string
	ElasticInsecure bool
	Index           string
	ElasticProject  string
	LangWatchURL    string
	LangWatchKey    string
	From            time.Time
	To              time.Time
	given           bounds
	Batch           int
	Concurrency     int
	Ahead           int
	Limit           int
	Checkpoint      string
	SkipExisting    bool
	DryRun          bool
	CheckOnly       bool
	JSON            bool
	SettleFor       time.Duration
	backoff         time.Duration
}

// bounds says which ends of the range the command line named.
type bounds struct{ from, to bool }

// Surroundings are what the command line is read with.
type Surroundings struct {
	Getenv func(string) string
	Now    time.Time
	Stderr io.Writer
}

// ParseOptions reads the command line, and the two credentials from the environment.
func ParseOptions(args []string, with Surroundings) (Options, error) {
	getenv := with.Getenv
	out := Options{backoff: time.Second}
	var from, to string
	flags := flag.NewFlagSet("esimport", flag.ContinueOnError)
	flags.SetOutput(with.Stderr)
	// A default is printed by -h, and the URL may hold a password.
	flags.StringVar(&out.ElasticURL, "es-url", "", "Elasticsearch or OpenSearch URL, user:password in it if it needs one (default: ELASTICSEARCH_NODE_URL)")
	flags.BoolVar(&out.ElasticInsecure, "es-insecure", false, "accept an Elasticsearch certificate signed by an unknown authority")
	flags.StringVar(&out.Index, "index", "search-traces-*", "index, alias or pattern that holds the traces")
	flags.StringVar(&out.ElasticProject, "es-project", "", "project id in Elasticsearch (default: the project of the LangWatch key)")
	flags.StringVar(&out.LangWatchURL, "langwatch-url", "", "URL of the LangWatch install to import into (default: LANGWATCH_ENDPOINT)")
	flags.StringVar(&from, "from", "", "first day to import, as 2023-01-31 (default: the oldest trace)")
	flags.StringVar(&to, "to", "", "last day to import, as 2025-01-31 (default: now)")
	flags.IntVar(&out.Batch, "batch", 200, "traces in one request, at most 200")
	flags.IntVar(&out.Concurrency, "concurrency", 4, "requests at the same time")
	flags.IntVar(&out.Ahead, "ahead", 5000, "wait while more than this many traces were sent and may not be stored yet")
	flags.IntVar(&out.Limit, "limit", 0, "stop after this many traces (default: no limit)")
	flags.StringVar(&out.Checkpoint, "checkpoint", "", "file that remembers how far the import came (default: esimport-<project>.json)")
	flags.BoolVar(&out.SkipExisting, "skip-existing", false, "ask LangWatch for every trace first and leave out those it has: slower, for a lost checkpoint")
	flags.BoolVar(&out.DryRun, "dry-run", false, "read and convert the traces, send nothing")
	flags.BoolVar(&out.CheckOnly, "check", false, "only look for every trace of an earlier import in LangWatch")
	flags.BoolVar(&out.JSON, "json", false, "print the summary as JSON")
	flags.DurationVar(&out.SettleFor, "settle", 10*time.Minute, "how long to wait while no sent trace shows up in LangWatch, before the import stops or the final check calls it missing")
	if err := flags.Parse(args); err != nil {
		return out, err
	}
	out.ElasticURL = cmp.Or(out.ElasticURL, getenv("ELASTICSEARCH_NODE_URL"))
	out.LangWatchURL = cmp.Or(out.LangWatchURL, getenv("LANGWATCH_ENDPOINT"))
	out.ElasticKey, out.LangWatchKey = getenv("ELASTICSEARCH_API_KEY"), getenv("LANGWATCH_API_KEY")
	if flags.NArg() > 0 {
		return out, fmt.Errorf("unexpected argument %q", flags.Arg(0))
	}
	if err := out.readRange(from, to, with.Now); err != nil {
		return out, err
	}
	err := out.validate()
	return out, err
}

// earliestStart guards against corrupt times: LangWatch did not exist before it.
var earliestStart = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

func (o *Options) readRange(from, to string, now time.Time) error {
	o.From, o.To, o.given = earliestStart, now, bounds{from: from != "", to: to != ""}
	if from != "" {
		day, err := time.Parse(time.DateOnly, from)
		if err != nil {
			return fmt.Errorf("-from %q is not a day like 2023-01-31", from)
		}
		o.From = day
	}
	if to != "" {
		day, err := time.Parse(time.DateOnly, to)
		if err != nil {
			return fmt.Errorf("-to %q is not a day like 2025-01-31", to)
		}
		o.To = day.AddDate(0, 0, 1).Add(-time.Millisecond)
	}
	if !o.From.Before(o.To) {
		return errors.New("-from is after -to")
	}
	return nil
}

func (o *Options) validate() error {
	switch {
	case !isHTTP(o.ElasticURL):
		return errors.New("set -es-url to the Elasticsearch URL, starting with http:// or https://")
	case !isHTTP(o.LangWatchURL):
		return errors.New("set -langwatch-url to the URL of the LangWatch install, starting with http:// or https://")
	case o.LangWatchKey == "":
		return errors.New("set LANGWATCH_API_KEY to an API key of the project to import into")
	case o.Batch < 1 || o.Batch > 200:
		return errors.New("-batch takes 1 to 200 traces")
	case o.Concurrency < 1 || o.Ahead < 1 || o.Limit < 0:
		return errors.New("-concurrency and -ahead take at least 1, -limit at least 0")
	}
	o.ElasticURL, o.LangWatchURL = strings.TrimRight(o.ElasticURL, "/"), strings.TrimRight(o.LangWatchURL, "/")
	return nil
}

func isHTTP(raw string) bool {
	parsed, err := url.Parse(raw)
	return err == nil && (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Host != ""
}
