// Package disposabledomains builds the checked-in list of disposable email
// domains the organization module's sign-up policy refuses, and the record of
// the upstream commit it was read at, so a refresh can be reproduced.
package disposabledomains

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/net/publicsuffix"
)

// MinimumDomains guards a refresh: a list that shrinks this far is more likely
// a broken download than an upstream clean-up.
const MinimumDomains = 5_000

// MinimumMergedDomains is the same guard for the larger merged list.
const MinimumMergedDomains = 50_000

// PermanentDomains are real mail providers a merged list still carries after the curated
// list dropped them as false positives. They never reach the vendored copy.
var PermanentDomains = []string{"21cn.com", "99.com", "hola.org", "sify.com"}

// realMailHost matches a mail server at a large hosted provider or a company's mail filter: most
// domains whose mail lands there are real organisations'. Some of these providers have free or
// trial plans, so a name that says throwaway or copies a mail brand is decided first.
var realMailHost = regexp.MustCompile(`(^|\.)(google\.com|googlemail\.com|outlook\.com|hotmail\.com|mx\.microsoft|zoho\.(com|eu|in|jp|sa|com\.au|com\.cn)|zohocloud\.ca|zohomail\.com|zohocorp\.com|mimecast\.(com|co\.za)|mimecast-offshore\.com|pphosted\.com|ppe-hosted\.com|barracudanetworks\.com|messagelabs\.com|iphmx\.com|emailsrvr\.com|messagingengine\.com|protonmail\.ch|mail\.icloud\.com|larksuite\.com|yahoodns\.net)\.?$`)

// saysThrowaway keeps a domain listed whatever its mail server: throwaway services use paid hosts too.
var saysThrowaway = regexp.MustCompile(`spam|trash|temp|fake|junk|minute|yop|burner|throwaway|disposable|anonymous|secmail|mailinator|guerrilla`)

// brandMatch is how a name label copies a brand, once normaliseLabel has run over both.
type brandMatch int

const (
	containsBrand  brandMatch = iota // the brand anywhere in a label
	brandOrTypo                      // that, or a whole label one edit away (long names only)
	leadsWithBrand                   // a label that starts with the brand (short names)
	brandOrSwap                      // the brand anywhere, or one changed letter after the first
)

// mailBrand is a free-mail brand a name can copy, and the servers of the brand's own mail: nil
// when the brand's paid custom domains share those servers, so they prove nothing.
type mailBrand struct {
	name  string
	match brandMatch
	own   *regexp.Regexp
}

// mailBrands: a name that copies one is open only when the brand's own servers receive its mail.
var mailBrands = []mailBrand{
	{"gmail", brandOrSwap, regexp.MustCompile(`(^|\.)gmail-smtp-in\.l\.google\.com\.?$`)},
	{"goglemail", containsBrand, regexp.MustCompile(`(^|\.)gmail-smtp-in\.l\.google\.com\.?$`)},
	{"hotmail", brandOrTypo, regexp.MustCompile(`\.olc\.protection\.outlook\.com\.?$`)},
	{"outlok", brandOrTypo, regexp.MustCompile(`\.olc\.protection\.outlook\.com\.?$`)},
	{"yaho", brandOrSwap, regexp.MustCompile(`(^|\.)yahoodns\.net\.?$`)},
	{"aol", leadsWithBrand, regexp.MustCompile(`(^|\.)yahoodns\.net\.?$`)},
	{"gmx", leadsWithBrand, regexp.MustCompile(`(^|\.)gmx\.(net|com)\.?$`)},
	{"icloud", containsBrand, nil},
	{"proton", containsBrand, nil},
}

var labelNoise = regexp.MustCompile(`[-0-9]`)

// normaliseLabel drops hyphens and digits and collapses doubled letters: ggmmaaiill reads gmail.
func normaliseLabel(label string) string {
	var out []byte
	for _, letter := range []byte(labelNoise.ReplaceAllString(label, "")) {
		if len(out) == 0 || out[len(out)-1] != letter {
			out = append(out, letter)
		}
	}
	return string(out)
}

// oneEditApart reports whether a and b differ by at most one inserted, deleted or changed letter.
func oneEditApart(a, b string) bool {
	if len(a) > len(b) {
		a, b = b, a
	}
	if len(b)-len(a) > 1 {
		return false
	}
	at := 0
	for at < len(a) && a[at] == b[at] {
		at++
	}
	if at == len(a) {
		return true
	}
	if len(a) == len(b) {
		return a[at+1:] == b[at+1:]
	}
	return a[at:] == b[at+1:]
}

// oneLetterSwapped reports whether a and b share their first letter and length and differ in one
// letter: gmqil copies gmail, while email and vmail, which start differently, do not.
func oneLetterSwapped(a, b string) bool {
	if len(a) != len(b) || len(a) == 0 || a[0] != b[0] {
		return false
	}
	changed := 0
	for at := range len(a) {
		if a[at] != b[at] {
			changed++
		}
	}
	return changed == 1
}

func (brand mailBrand) copiedBy(label string) bool {
	switch brand.match {
	case leadsWithBrand:
		return strings.HasPrefix(label, brand.name)
	case brandOrTypo:
		return strings.Contains(label, brand.name) || oneEditApart(label, brand.name)
	case brandOrSwap:
		return strings.Contains(label, brand.name) || oneLetterSwapped(label, brand.name)
	default:
		return strings.Contains(label, brand.name)
	}
}

// copiedBrand returns the brand a domain's name copies, in any label but the last.
func copiedBrand(domain string) (mailBrand, bool) {
	labels := strings.Split(domain, ".")
	for _, label := range labels[:len(labels)-1] {
		normal := normaliseLabel(label)
		for _, brand := range mailBrands {
			if brand.copiedBy(normal) {
				return brand, true
			}
		}
	}
	return mailBrand{}, false
}

var domainShape = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$`)

// Source names one upstream list a generated copy was read from.
type Source struct {
	Repository string `json:"repository"`
	File       string `json:"file"`
	Commit     string `json:"commit"`
	Domains    int    `json:"domains"`
}

// Record is what a refresh read and kept out, so it can be reproduced.
type Record struct {
	Sources  []Source `json:"sources"`
	Excluded []string `json:"excluded"`
	// PublicSuffixes are upstream entries left out for being on the Public Suffix List.
	PublicSuffixes []string `json:"publicSuffixes"`
	// LeftOpen are entries only the larger list carries that LeaveOpen let out, at this refresh
	// or, when a lookup failed, at the last one.
	LeftOpen []string `json:"leftOpen"`
	Domains  int      `json:"domains"`
}

// LeaveOpen reports whether an entry only the larger list carries stays out of the vendored
// copy: when a large hosted provider receives its mail (mx). A name that says throwaway stays
// listed, and so does one that copies a mail brand unless that brand's own servers receive it.
func LeaveOpen(domain string, mx []string) bool {
	if saysThrowaway.MatchString(domain) {
		return false
	}
	hosts := make([]string, 0, len(mx))
	for _, host := range mx {
		hosts = append(hosts, strings.ToLower(host))
	}
	if brand, copied := copiedBrand(domain); copied {
		return brand.own != nil && slices.ContainsFunc(hosts, brand.own.MatchString)
	}
	return slices.ContainsFunc(hosts, realMailHost.MatchString)
}

// CopiesMailBrand reports whether a domain's name copies a free-mail brand, a near copy included.
func CopiesMailBrand(domain string) bool {
	_, copied := copiedBrand(domain)
	return copied
}

// SaysThrowaway reports whether a domain's name says it is throwaway, so its mail need not be asked.
func SaysThrowaway(domain string) bool {
	return saysThrowaway.MatchString(domain)
}

// Merge returns the union of parsed lists, sorted and deduplicated, without PermanentDomains.
func Merge(lists ...[]string) []string {
	seen := map[string]bool{}
	for _, permanent := range PermanentDomains {
		seen[permanent] = true
	}
	var merged []string
	for _, list := range lists {
		for _, domain := range list {
			if seen[domain] {
				continue
			}
			seen[domain] = true
			merged = append(merged, domain)
		}
	}
	slices.Sort(merged)
	return merged
}

// DropPublicSuffixes splits off the entries that are themselves on the Public Suffix List,
// such as pp.ua or ddns.net. The sign-up check also refuses every subdomain of a listed
// domain, so one of these would refuse every address anybody registered under it.
func DropPublicSuffixes(domains []string) (kept, dropped []string) {
	for _, domain := range domains {
		if suffix, _ := publicsuffix.PublicSuffix(domain); suffix == domain {
			dropped = append(dropped, domain)
			continue
		}
		kept = append(kept, domain)
	}
	return kept, dropped
}

// ParseList reads the upstream blocklist: one domain per line, `#` comments,
// any case. It returns the domains lowercased, deduplicated and sorted.
func ParseList(text string, minimum int) ([]string, error) {
	seen := map[string]bool{}
	var domains, malformed []string
	for _, line := range strings.Split(text, "\n") {
		domain := strings.ToLower(strings.TrimSpace(line))
		if domain == "" || strings.HasPrefix(domain, "#") || seen[domain] {
			continue
		}
		seen[domain] = true
		if !domainShape.MatchString(domain) {
			malformed = append(malformed, domain)
		}
		domains = append(domains, domain)
	}
	if len(malformed) > 0 {
		return nil, fmt.Errorf("malformed domains: %s", strings.Join(malformed, ", "))
	}
	if len(domains) < minimum {
		return nil, fmt.Errorf("only %d domains downloaded; refusing to write the list", len(domains))
	}
	slices.Sort(domains)
	return domains, nil
}

// RenderJSON writes a value as two-space indented JSON with a trailing newline; the
// package script then runs oxfmt, which puts short arrays on one line.
func RenderJSON(value any) ([]byte, error) {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
