package disposabledomains

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
)

// ErrNoMail is a lookup's answer for a domain that has no mail servers.
var ErrNoMail = errors.New("no mail servers")

// MailServers returns a domain's mail servers, ErrNoMail when it has none, or another error when
// the lookup could not answer.
type MailServers func(ctx context.Context, domain string) ([]string, error)

const lookupWorkers = 128

var publicResolvers = []string{"1.1.1.1:53", "8.8.8.8:53", "9.9.9.9:53", "1.0.0.1:53", "8.8.4.4:53"}

// PublicMailServers asks public resolvers in turn, so one slow resolver cannot stall a refresh.
func PublicMailServers(ctx context.Context, domain string) ([]string, error) {
	var lastErr error
	for attempt := range 3 {
		address := publicResolvers[(len(domain)+attempt)%len(publicResolvers)]
		hosts, err := mailServersAt(ctx, address, domain)
		if err == nil || errors.Is(err, ErrNoMail) {
			return hosts, err
		}
		lastErr = err
	}
	return nil, lastErr
}

// mailServersAt asks one resolver; a domain that does not exist has no mail.
func mailServersAt(ctx context.Context, address, domain string) ([]string, error) {
	resolver := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, network, address)
	}}
	lookupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	records, err := resolver.LookupMX(lookupCtx, domain+".")
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
		return nil, ErrNoMail
	}
	if err != nil {
		return nil, err
	}
	hosts := make([]string, 0, len(records))
	for _, record := range records {
		hosts = append(hosts, record.Host)
	}
	if len(hosts) == 0 {
		return nil, ErrNoMail
	}
	return hosts, nil
}

// decision is one domain's answer: left open or not, and whether its lookup failed.
type decision struct {
	domain string
	open   bool
	looked bool
	failed bool
}

// lookups is what a refresh's mail lookups decided: the domains left open, sorted, how many
// lookups ran (a name that says throwaway needs none) and how many of them failed.
type lookups struct {
	open   []string
	looked int
	failed int
}

// decide applies LeaveOpen to a fresh lookup; a failed lookup keeps the last refresh's decision.
func decide(lookup MailServers, domain string, previous []string) decision {
	if SaysThrowaway(domain) {
		return decision{domain: domain}
	}
	mx, err := lookup(context.Background(), domain)
	if err != nil && !errors.Is(err, ErrNoMail) {
		// A brand copy is open only on the brand's own servers, which a failed lookup cannot show.
		_, open := slices.BinarySearch(previous, domain)
		return decision{domain: domain, open: open && !CopiesMailBrand(domain), looked: true, failed: true}
	}
	return decision{domain: domain, open: LeaveOpen(domain, mx), looked: true}
}

// leftOpen decides each candidate (an entry the curated list does not carry) in parallel and
// returns what the lookups decided.
func leftOpen(lookup MailServers, candidates, previous []string) lookups {
	jobs := make(chan string)
	answers := make(chan decision)
	var workers sync.WaitGroup
	for range lookupWorkers {
		workers.Go(func() {
			for domain := range jobs {
				answers <- decide(lookup, domain, previous)
			}
		})
	}
	go func() {
		for _, domain := range candidates {
			jobs <- domain
		}
		close(jobs)
		workers.Wait()
		close(answers)
	}()
	return tally(answers)
}

// tally collects the answers.
func tally(answers <-chan decision) lookups {
	var result lookups
	for answer := range answers {
		if answer.open {
			result.open = append(result.open, answer.domain)
		}
		if answer.looked {
			result.looked++
		}
		if answer.failed {
			result.failed++
		}
	}
	slices.Sort(result.open)
	return result
}

// previousLeftOpen reads the last refresh's record; none yet, or unreadable, means nothing was left open.
func previousLeftOpen(path string) []string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var record Record
	if json.Unmarshal(raw, &record) != nil {
		return nil
	}
	slices.Sort(record.LeftOpen)
	return record.LeftOpen
}

func without(domains, drop []string) []string {
	return slices.DeleteFunc(slices.Clone(domains), func(domain string) bool {
		_, found := slices.BinarySearch(drop, domain)
		return found
	})
}

// withoutListedParent keeps listed any open domain whose parent stays listed: sign-up refuses
// it through that parent anyway, so leaving it out would only make the record wrong.
func withoutListedParent(open, merged []string) []string {
	for {
		listed := without(merged, open)
		kept := slices.DeleteFunc(slices.Clone(open), func(domain string) bool {
			return hasParentIn(domain, listed)
		})
		if len(kept) == len(open) {
			return kept
		}
		open = kept
	}
}

func hasParentIn(domain string, sorted []string) bool {
	labels := strings.Split(domain, ".")
	for start := 1; start < len(labels)-1; start++ {
		if _, found := slices.BinarySearch(sorted, strings.Join(labels[start:], ".")); found {
			return true
		}
	}
	return false
}
