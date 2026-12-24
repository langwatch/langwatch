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

func TestLeaveOpenWhenAPaidProviderReceivesTheMailUnlessTheNameSaysThrowaway(t *testing.T) {
	cases := []struct {
		domain string
		mx     []string
		want   bool
	}{
		{"acme.com", []string{"acme-com.mail.protection.outlook.com."}, true},
		{"acme.io", []string{"ASPMX.L.GOOGLE.COM."}, true},
		{"acme.eu", []string{"mx.zoho.eu."}, true},
		{"acme.ca", []string{"mx.zohocloud.ca."}, true},
		{"mytemp-mail.com", []string{"mx.zoho.in."}, false},
		{"minutemail.co", []string{"aspmx.l.google.com."}, false},
		{"spambox.pl", []string{"mx.zoho.eu."}, false},
		{"mailinator.com", []string{"mail.mailinator.com."}, false},
		{"gmail.edu.pl", nil, false},
		{"no-mail.example", nil, false},
		{"lookalike.example", []string{"mx.google.com.evil.example."}, false},
		{"lookalike.example", []string{"mx.zoho.evil.example."}, false},
		{"lookalike.example", []string{"zoho.attacker.net."}, false},
		{"lookalike.example", []string{"mimecast.attacker.org."}, false},
		{"gmail.gr.example", []string{"gmail-gr-example.mail.protection.outlook.com."}, false},
		{"hotmail4.example", []string{"smtp.google.com."}, false},
		{"aspotgmail.example", []string{"eu1-smtp.messagingengine.com."}, false},
		{"hotmail.example.jp", []string{"apc.olc.protection.outlook.com."}, true},
		{"onesecmail.example", []string{"aspmx.l.google.com."}, false},
		{"guerrillamail.example", []string{"aspmx.l.google.com."}, false},
		{"outlolk.example", []string{"outlolk-example.mail.protection.outlook.com."}, false},
		{"ggmmaaiill.example.am", []string{"smtp.google.com."}, false},
		{"aoll.example", []string{"smtp.google.com."}, false},
		{"gmx-mail.example", []string{"smtp.google.com."}, false},
		{"hostmail.example", []string{"mail.protonmail.ch."}, false},
		{"icloud-mail.example", []string{"mx01.mail.icloud.com."}, false},
		{"proton-mail.example", []string{"mail.protonmail.ch."}, false},
		{"chatmailboxy.example", []string{"aspmx.l.google.com."}, true},
		{"hatmail.example", []string{"hatmail-example.mail.protection.outlook.com."}, false},
		{"hotmai.example", []string{"hotmai-example.mail.protection.outlook.com."}, false},
		{"outlo.example", []string{"aspmx.l.google.com."}, false},
		{"gmqil.example", []string{"gmqil-example.mail.protection.outlook.com."}, false},
		{"yagoo.example", []string{"smtp.google.com."}, false},
		{"email.example", []string{"aspmx.l.google.com."}, true},
		{"vmail.example", []string{"aspmx.l.google.com."}, true},
		{"kaolin.example", []string{"aspmx.l.google.com."}, true},
		{"aoll.example", []string{"mx-aol.mail.gm0.yahoodns.net."}, true},
		{"gmx-mail.example", []string{"mx00.gmx.net."}, true},
	}
	for _, c := range cases {
		if got := disposabledomains.LeaveOpen(c.domain, c.mx); got != c.want {
			t.Errorf("LeaveOpen(%q, %v) = %v, want %v", c.domain, c.mx, got, c.want)
		}
	}
}
