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
	Domains        int      `json:"domains"`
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
