package disposabledomains_test

import (
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/disposabledomains"
)

func TestParseListNormalisesDeduplicatesAndSorts(t *testing.T) {
	domains, err := disposabledomains.ParseList("# comment\nZeta.example\n\n alpha.example \nzeta.example\n", 1)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(domains, ","); got != "alpha.example,zeta.example" {
		t.Fatalf("got %s", got)
	}
}

func TestParseListRefusesAMalformedDomain(t *testing.T) {
	if _, err := disposabledomains.ParseList("ok.example\nnot a domain\n", 1); err == nil {
		t.Fatal("expected a malformed domain to be refused")
	}
}

func TestParseListRefusesAListThatShrankTooFar(t *testing.T) {
	if _, err := disposabledomains.ParseList("one.example\n", 2); err == nil {
		t.Fatal("expected a short list to be refused")
	}
}

func TestMergeUnitesDeduplicatesSortsAndDropsPermanentProviders(t *testing.T) {
	merged := disposabledomains.Merge(
		[]string{"b.example", "a.example"},
		[]string{"a.example", "c.example", "hola.org", "sify.com"},
	)
	if got := strings.Join(merged, ","); got != "a.example,b.example,c.example" {
		t.Fatalf("got %s", got)
	}
}

func TestDropPublicSuffixesKeepsThrowawayServicesAndDropsSharedSuffixes(t *testing.T) {
	kept, dropped := disposabledomains.DropPublicSuffixes(
		[]string{"ddns.net", "mailinator.com", "pp.ua", "someone.ddns.net", "temp-mail.cc"},
	)
	if got := strings.Join(kept, ","); got != "mailinator.com,someone.ddns.net,temp-mail.cc" {
		t.Fatalf("kept %s", got)
	}
	if got := strings.Join(dropped, ","); got != "ddns.net,pp.ua" {
		t.Fatalf("dropped %s", got)
	}
}

func TestRenderJSONMatchesTheCheckedInShape(t *testing.T) {
	rendered, err := disposabledomains.RenderJSON([]string{"a.example", "b.example"})
	if err != nil {
		t.Fatal(err)
	}
	if want := "[\n  \"a.example\",\n  \"b.example\"\n]\n"; string(rendered) != want {
		t.Fatalf("got %q", rendered)
	}
}
