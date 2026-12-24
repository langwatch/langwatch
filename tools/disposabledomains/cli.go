package disposabledomains

import (
	"context"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	rulesDir  = "modules/organization/process/src/rules"
	listOut   = "disposable-email-domains.generated.json"
	sourceOut = "disposable-email-domains.source.json"
)

// List is one upstream blocklist the vendored copy is the union of.
type List struct {
	Repository string
	Branch     string
	File       string
	// Minimum guards a refresh against a broken download of this list.
	Minimum int
}

// Lists are read in order and merged. The first is curated by hand; the second is far larger
// and catches throwaway services the first has not listed yet.
var Lists = []List{
	{
		Repository: "disposable-email-domains/disposable-email-domains",
		Branch:     "main",
		File:       "disposable_email_blocklist.conf",
		Minimum:    MinimumDomains,
	},
	{
		Repository: "disposable/disposable-email-domains",
		Branch:     "master",
		File:       "domains.txt",
		Minimum:    MinimumMergedDomains,
	},
}

var commitShape = regexp.MustCompile(`^[0-9a-f]{40}$`)

// Upstream is where the lists are read from; tests point it at a local server and fake MailServers.
type Upstream struct {
	API         string
	Raw         string
	Client      *http.Client
	MailServers MailServers
}

// GitHub is the real upstream.
var GitHub = Upstream{
	API:         "https://api.github.com",
	Raw:         "https://raw.githubusercontent.com",
	Client:      &http.Client{Timeout: 60 * time.Second},
	MailServers: PublicMailServers,
}

// Run refreshes the list from GitHub. It returns the process exit code: 0 when
// both files are written, 2 when a list could not be read or failed a guard.
func Run(args []string, stdout, stderr io.Writer) int {
	return GitHub.Run(args, stdout, stderr)
}

// Run is the CLI against this upstream.
func (upstream Upstream) Run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("disposabledomains", flag.ContinueOnError)
	flags.SetOutput(stderr)
	root := flags.String("root", ".", "repository root")
	commit := flags.String("commit", "", "commit of the first list to read; empty reads its branch head")
	mergedCommit := flags.String("merged-commit", "", "commit of the second list to read; empty reads its branch head")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	record, err := refresh(upstream, *root, []string{*commit, *mergedCommit})
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	for _, source := range record.Sources {
		fmt.Fprintf(stdout, "Read %d domains from %s@%s\n", source.Domains, source.Repository, source.Commit)
	}
	fmt.Fprintf(stdout, "Left open %d domains whose mail a large hosted provider receives\n", len(record.LeftOpen))
	fmt.Fprintf(stdout, "Wrote %d domains\n", record.Domains)
	return 0
}

func refresh(upstream Upstream, root string, commits []string) (Record, error) {
	var sources []Source
	var lists [][]string
	for index, list := range Lists {
		commit := ""
		if index < len(commits) {
			commit = commits[index]
		}
		domains, source, err := upstream.read(list, commit)
		if err != nil {
			return Record{}, err
		}
		sources = append(sources, source)
		lists = append(lists, domains)
	}
	merged, suffixes := DropPublicSuffixes(Merge(lists...))
	sourcePath := filepath.Join(root, rulesDir, sourceOut)
	curated := slices.Clone(lists[0])
	slices.Sort(curated)
	candidates := without(merged, curated)
	decided := leftOpen(upstream.MailServers, candidates, previousLeftOpen(sourcePath))
	// More than a tenth of the lookups that ran failed: too few answers to decide from.
	if decided.failed*10 > decided.looked {
		return Record{}, fmt.Errorf("%d of %d mail lookups failed; refusing to decide from so few answers", decided.failed, decided.looked)
	}
	open := withoutListedParent(decided.open, merged)
	domains := without(merged, open)
	record := Record{
		Sources:        sources,
		Excluded:       slices.Clone(PermanentDomains),
		PublicSuffixes: suffixes,
		LeftOpen:       open,
		Domains:        len(domains),
	}
	if err := writeJSON(filepath.Join(root, rulesDir, listOut), domains); err != nil {
		return Record{}, err
	}
	return record, writeJSON(sourcePath, record)
}

func (upstream Upstream) read(list List, commit string) ([]string, Source, error) {
	if commit == "" {
		resolved, err := upstream.headCommit(list)
		if err != nil {
			return nil, Source{}, err
		}
		commit = resolved
	}
	if !commitShape.MatchString(commit) {
		return nil, Source{}, fmt.Errorf("not a full commit sha for %s: %q", list.Repository, commit)
	}
	text, err := upstream.get(fmt.Sprintf("%s/%s/%s/%s", upstream.Raw, list.Repository, commit, list.File), "")
	if err != nil {
		return nil, Source{}, err
	}
	domains, err := ParseList(text, list.Minimum)
	if err != nil {
		return nil, Source{}, fmt.Errorf("%s: %w", list.Repository, err)
	}
	return domains, Source{Repository: list.Repository, File: list.File, Commit: commit, Domains: len(domains)}, nil
}

func (upstream Upstream) headCommit(list List) (string, error) {
	body, err := upstream.get(fmt.Sprintf("%s/repos/%s/commits/%s", upstream.API, list.Repository, list.Branch), "application/vnd.github.sha")
	return strings.TrimSpace(body), err
}

func (upstream Upstream) get(url, accept string) (string, error) {
	request, err := http.NewRequestWithContext(context.Background(), http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	if accept != "" {
		request.Header.Set("Accept", accept)
	}
	response, err := upstream.Client.Do(request)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("fetching %s answered %d", url, response.StatusCode)
	}
	body, err := io.ReadAll(response.Body)
	return string(body), err
}

func writeJSON(path string, value any) error {
	rendered, err := RenderJSON(value)
	if err != nil {
		return err
	}
	return os.WriteFile(path, rendered, 0o600)
}
