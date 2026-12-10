package disposabledomains_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/disposabledomains"
)

const (
	pinned       = "9cf2bee345b0276e1b65cee7484beb51e5c715b1"
	mergedPinned = "49bf6169f5696adff804cd7a3684cc160b2939aa"
)

// fakeUpstream serves each list's branch head and the list at that sha only; no domain has mail.
func fakeUpstream(t *testing.T) disposabledomains.Upstream {
	t.Helper()
	return fakeUpstreamWith(t, "", nil)
}

// fakeUpstreamWith adds extra lines to the larger list and answers mail lookups from mail:
// a listed domain gets its servers, an error value fails its lookup, any other has no mail.
func fakeUpstreamWith(t *testing.T, extra string, mail map[string]any) disposabledomains.Upstream {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/disposable-email-domains/disposable-email-domains/commits/main":
			fmt.Fprintln(w, pinned)
		case "/disposable-email-domains/disposable-email-domains/" + pinned + "/disposable_email_blocklist.conf":
			fmt.Fprint(w, "shared.example\n"+strings.Repeat("x.example\n", 3)+generated("d", disposabledomains.MinimumDomains))
		case "/repos/disposable/disposable-email-domains/commits/master":
			fmt.Fprintln(w, mergedPinned)
		case "/disposable/disposable-email-domains/" + mergedPinned + "/domains.txt":
			fmt.Fprint(w, "Shared.example\nthepiratebay.cloud\n99.com\n"+extra+generated("m", disposabledomains.MinimumMergedDomains))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	lookup := func(_ context.Context, domain string) ([]string, error) {
		switch answer := mail[domain].(type) {
		case []string:
			return answer, nil
		case error:
			return nil, answer
		}
		return nil, disposabledomains.ErrNoMail
	}
	return disposabledomains.Upstream{API: server.URL, Raw: server.URL, Client: server.Client(), MailServers: lookup}
}

func generated(prefix string, count int) string {
	var lines strings.Builder
	for i := range count {
		fmt.Fprintf(&lines, "%s%d.example\n", prefix, i)
	}
	return lines.String()
}

func repoRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(rulesPath(root), 0o750); err != nil {
		t.Fatal(err)
	}
	return root
}

func rulesPath(root string, file ...string) string {
	return filepath.Join(append([]string{root, "modules", "organization", "process", "src", "rules"}, file...)...)
}

func run(t *testing.T, root string, args ...string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	if code := fakeUpstream(t).Run(append([]string{"-root", root}, args...), &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
}

func TestRunRecordsTheCommitEachListWasReadAt(t *testing.T) {
	root := repoRoot(t)
	run(t, root)
	source, err := os.ReadFile(rulesPath(root, "disposable-email-domains.source.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, commit := range []string{pinned, mergedPinned} {
		if !strings.Contains(string(source), `"commit": "`+commit+`"`) {
			t.Fatalf("source does not name commit %s: %s", commit, source)
		}
	}
}

func TestRunWritesTheUnionOfBothListsWithoutPermanentProviders(t *testing.T) {
	root := repoRoot(t)
	run(t, root)
	raw, err := os.ReadFile(rulesPath(root, "disposable-email-domains.generated.json"))
	if err != nil {
		t.Fatal(err)
	}
	var domains []string
	if err := json.Unmarshal(raw, &domains); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"d0.example", "m0.example", "thepiratebay.cloud", "shared.example"} {
		if !slices.Contains(domains, want) {
			t.Fatalf("merged list misses %s", want)
		}
	}
	if slices.Contains(domains, "99.com") {
		t.Fatal("a permanent provider reached the merged list")
	}
	want := 1 + 1 + disposabledomains.MinimumDomains + 1 + disposabledomains.MinimumMergedDomains
	if len(domains) != want || !slices.IsSorted(domains) {
		t.Fatalf("got %d domains (sorted %v), want %d deduplicated and sorted", len(domains), slices.IsSorted(domains), want)
	}
}

func TestRunRefusesACommitThatIsNotAFullSha(t *testing.T) {
	for _, flag := range []string{"-commit", "-merged-commit"} {
		var stdout, stderr bytes.Buffer
		code := fakeUpstream(t).Run([]string{"-root", repoRoot(t), flag, "main"}, &stdout, &stderr)
		if code != 2 {
			t.Fatalf("%s: exit %d, want 2", flag, code)
		}
	}
}

func TestRunWritesNothingWhenTheMergedListCannotBeRead(t *testing.T) {
	root := repoRoot(t)
	var stdout, stderr bytes.Buffer
	missing := strings.Repeat("0", 40)
	if code := fakeUpstream(t).Run([]string{"-root", root, "-merged-commit", missing}, &stdout, &stderr); code != 2 {
		t.Fatalf("exit %d, want 2", code)
	}
	if _, err := os.Stat(rulesPath(root, "disposable-email-domains.generated.json")); !os.IsNotExist(err) {
		t.Fatalf("a list was written after a failed read: %v", err)
	}
}

func readJSON(t *testing.T, root, file string, into any) {
	t.Helper()
	raw, err := os.ReadFile(rulesPath(root, file))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatal(err)
	}
}

func runWith(t *testing.T, upstream disposabledomains.Upstream, root string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	if code := upstream.Run([]string{"-root", root}, &stdout, &stderr); code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
}

func TestRunLeavesOutALargerListDomainWhoseMailAPaidProviderReceives(t *testing.T) {
	root := repoRoot(t)
	google := []string{"aspmx.l.google.com."}
	runWith(t, fakeUpstreamWith(t, "gym.example\nmytemp-gym.example\nschool.edu.pl\nown-mail.example\n", map[string]any{
		"gym.example":        []string{"gym-example.mail.protection.outlook.com."},
		"mytemp-gym.example": google,
		"shared.example":     google,
		"own-mail.example":   []string{"mx.own-mail.example."},
	}), root)
	var domains []string
	readJSON(t, root, "disposable-email-domains.generated.json", &domains)
	if slices.Contains(domains, "gym.example") {
		t.Fatal("gym.example is still listed")
	}
	for _, kept := range []string{"mytemp-gym.example", "shared.example", "own-mail.example", "school.edu.pl", "thepiratebay.cloud"} {
		if !slices.Contains(domains, kept) {
			t.Fatalf("%s was left out", kept)
		}
	}
	var record disposabledomains.Record
	readJSON(t, root, "disposable-email-domains.source.json", &record)
	if !slices.Equal(record.LeftOpen, []string{"gym.example"}) || record.Domains != len(domains) {
		t.Fatalf("record leaves open %v for %d domains, want gym.example for %d", record.LeftOpen, record.Domains, len(domains))
	}
}

func TestRunKeepsTheLastDecisionOnlyWhenALookupFails(t *testing.T) {
	root := repoRoot(t)
	previous := disposabledomains.Record{LeftOpen: []string{"flaky.example", "sold.example"}}
	rendered, err := disposabledomains.RenderJSON(previous)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rulesPath(root, "disposable-email-domains.source.json"), rendered, 0o600); err != nil {
		t.Fatal(err)
	}
	timeout := errors.New("i/o timeout")
	runWith(t, fakeUpstreamWith(t, "flaky.example\nsold.example\nnew-flaky.example\n", map[string]any{
		"flaky.example":     timeout,
		"new-flaky.example": timeout,
		"sold.example":      []string{"mx.throwaway-host.example."},
	}), root)
	var domains []string
	readJSON(t, root, "disposable-email-domains.generated.json", &domains)
	if slices.Contains(domains, "flaky.example") {
		t.Fatal("a failed lookup undid the last decision to leave flaky.example open")
	}
	for _, kept := range []string{"sold.example", "new-flaky.example"} {
		if !slices.Contains(domains, kept) {
			t.Fatalf("%s was left out", kept)
		}
	}
}

func TestRunWritesNothingWhenTooManyMailLookupsFail(t *testing.T) {
	root := repoRoot(t)
	failing := fakeUpstream(t)
	failing.MailServers = func(context.Context, string) ([]string, error) { return nil, errors.New("i/o timeout") }
	var stdout, stderr bytes.Buffer
	if code := failing.Run([]string{"-root", root}, &stdout, &stderr); code != 2 {
		t.Fatalf("exit %d, want 2", code)
	}
	for _, file := range []string{"disposable-email-domains.generated.json", "disposable-email-domains.source.json"} {
		if _, err := os.Stat(rulesPath(root, file)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s was written", file)
		}
	}
}

// A name that copies a mail brand is open only on that brand's own servers, which a failed
// lookup cannot confirm, so the last decision does not carry it.
func TestRunKeepsListedABrandCopyWhoseLookupFails(t *testing.T) {
	root := repoRoot(t)
	paid := []string{"aspmx.l.google.com."}
	upstream := fakeUpstreamWith(t, "hotmail-copy.example\nacme.example\n", map[string]any{
		"hotmail-copy.example": []string{"apc.olc.protection.outlook.com."},
		"acme.example":         paid,
	})
	runWith(t, upstream, root)
	upstream = fakeUpstreamWith(t, "hotmail-copy.example\nacme.example\n", map[string]any{
		"hotmail-copy.example": errors.New("i/o timeout"),
		"acme.example":         errors.New("i/o timeout"),
	})
	runWith(t, upstream, root)
	var record disposabledomains.Record
	readJSON(t, root, "disposable-email-domains.source.json", &record)
	if !slices.Equal(record.LeftOpen, []string{"acme.example"}) {
		t.Fatalf("left open %v, want only acme.example", record.LeftOpen)
	}
}

func TestRunCountsOnlyPerformedLookupsTowardsTheFailureLimit(t *testing.T) {
	root := repoRoot(t)
	upstream := fakeUpstreamWith(t, generated("temp", disposabledomains.MinimumMergedDomains), nil)
	// A fifth of the performed lookups fail; the skipped throwaway names would hide it as a tenth.
	failing := map[string]bool{}
	for i := range disposabledomains.MinimumMergedDomains / 5 {
		failing[fmt.Sprintf("m%d.example", i)] = true
	}
	upstream.MailServers = func(_ context.Context, domain string) ([]string, error) {
		if failing[domain] {
			return nil, errors.New("i/o timeout")
		}
		return nil, disposabledomains.ErrNoMail
	}
	var stdout, stderr bytes.Buffer
	if code := upstream.Run([]string{"-root", root}, &stdout, &stderr); code != 2 {
		t.Fatalf("exit %d, want 2: %s", code, stderr.String())
	}
}

func TestRunKeepsListedADomainWhoseParentStaysListed(t *testing.T) {
	root := repoRoot(t)
	paid := []string{"aspmx.l.google.com."}
	runWith(t, fakeUpstreamWith(t, "alumni.thepiratebay.cloud\nschool.example\nalumni.school.example\n", map[string]any{
		"alumni.thepiratebay.cloud": paid,
		"school.example":            paid,
		"alumni.school.example":     paid,
	}), root)
	var record disposabledomains.Record
	readJSON(t, root, "disposable-email-domains.source.json", &record)
	if !slices.Equal(record.LeftOpen, []string{"alumni.school.example", "school.example"}) {
		t.Fatalf("left open %v, want only the school and its alumni domain", record.LeftOpen)
	}
}
