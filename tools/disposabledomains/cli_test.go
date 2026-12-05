package disposabledomains_test

import (
	"bytes"
	"encoding/json"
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

// fakeUpstream serves each list's branch head and the list at that sha only.
func fakeUpstream(t *testing.T) disposabledomains.Upstream {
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
			fmt.Fprint(w, "Shared.example\nthepiratebay.cloud\n99.com\n"+generated("m", disposabledomains.MinimumMergedDomains))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return disposabledomains.Upstream{API: server.URL, Raw: server.URL, Client: server.Client()}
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
