package providers

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/ssrf"
	"github.com/langwatch/langwatch/services/aigateway/adapters/egress"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

type endpointResolver func(context.Context, string) ([]net.IP, error)

type customerEndpointPolicy struct {
	egress       egress.Policy
	requireHTTPS bool
	resolve      endpointResolver
	// allowLoopbackPrivateEndpoints lets a private endpoint binding carry a
	// loopback address. Test-only: it lets a local TLS server stand in for a
	// PrivateLink endpoint. Production never sets it.
	allowLoopbackPrivateEndpoints bool
	// bindings are the calling organization's private endpoint bindings
	// (ADR-203). A host bound here is checked against its binding and never
	// resolved. validateCredentialEndpoints sets them per credential.
	bindings []domain.PrivateEndpoint
}

type endpointResolutionError struct{ cause error }

func (e *endpointResolutionError) Error() string {
	return "customer endpoint host could not be resolved"
}

func (e *endpointResolutionError) Unwrap() error { return e.cause }

func newCustomerEndpointPolicy(blockLocal, requireHTTPS bool, allowedHosts []string) customerEndpointPolicy {
	return customerEndpointPolicy{
		egress:       egress.NewPolicy(blockLocal, allowedHosts),
		requireHTTPS: requireHTTPS,
		resolve:      defaultEndpointResolver,
	}
}

// operatorEgress is the policy for a host the operator set or AWS owns: it may
// be private whatever BLOCK_LOCAL_HTTP_CALLS says, and the outbound proxy holds.
func (p customerEndpointPolicy) operatorEgress() egress.Policy {
	policy := p.egress
	policy.BlockLocal = false
	return policy
}

// withLookup resolves through lookup for the endpoint check and the egress
// dialer alike (tests).
func (p customerEndpointPolicy) withLookup(lookup ssrf.Lookup) customerEndpointPolicy {
	p.egress = p.egress.WithLookup(lookup)
	p.resolve = func(ctx context.Context, host string) ([]net.IP, error) {
		addrs, err := lookup(ctx, host)
		ips := make([]net.IP, 0, len(addrs))
		for _, addr := range addrs {
			ips = append(ips, net.IP(addr.AsSlice()))
		}
		return ips, err
	}
	return p
}

func defaultEndpointResolver(ctx context.Context, host string) ([]net.IP, error) {
	return net.DefaultResolver.LookupIP(ctx, "ip", host)
}

// validateCustomerEndpoint checks a customer-configured URL. A host bound in
// policy.bindings is checked against its binding and never resolved
// (ADR-203); every other host gets the SSRF rules.
func validateCustomerEndpoint(ctx context.Context, rawURL string, policy customerEndpointPolicy) error {
	u, scheme, host, err := parseCustomerEndpoint(rawURL)
	if err != nil {
		return err
	}
	if ep, bound := domain.PrivateEndpointFor(policy.bindings, host); bound {
		return checkBoundEndpoint(u, ep, policy.allowLoopbackPrivateEndpoints)
	}

	if policy.requireHTTPS && scheme != "https" {
		return fmt.Errorf("customer endpoint must use https")
	}
	if parsed := net.ParseIP(host); parsed != nil {
		return policy.egress.AddressError(parsed, host)
	}
	if !policy.egress.Proxied(host, endpointPort(u, scheme)) {
		return checkResolvedEndpoint(ctx, host, policy)
	}
	ctx, cancel := context.WithTimeout(ctx, egress.ProxiedLookupTimeout)
	defer cancel()
	if err := checkResolvedEndpoint(ctx, host, policy); !isUnresolvedEndpoint(err) {
		return err
	}
	return nil
}

// isUnresolvedEndpoint reports a host no address was found for here, which the
// outbound proxy may still resolve.
func isUnresolvedEndpoint(err error) bool {
	var unresolved *endpointResolutionError
	return errors.As(err, &unresolved) || egress.RefusalReason(err) == "unresolvable_host"
}

func endpointPort(u *url.URL, scheme string) string {
	if port := u.Port(); port != "" {
		return port
	}
	return map[string]string{"http": "80", "https": "443"}[scheme]
}

// parseCustomerEndpoint checks the parts of a customer endpoint URL that
// hold whatever the host resolves to, and returns its lowercased scheme and
// normalized host.
func parseCustomerEndpoint(rawURL string) (*url.URL, string, string, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, "", "", fmt.Errorf("customer endpoint is not a valid URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, "", "", fmt.Errorf("customer endpoint must use http or https")
	}
	if u.Opaque != "" {
		return nil, "", "", fmt.Errorf("customer endpoint must use an absolute hierarchical URL")
	}
	if u.User != nil {
		return nil, "", "", fmt.Errorf("customer endpoint must not contain URL credentials")
	}
	host := egress.NormalizeHost(u.Hostname())
	if host == "" {
		return nil, "", "", fmt.Errorf("customer endpoint has no host")
	}
	if err := egress.RefusedName(host); err != nil {
		return nil, "", "", err
	}
	return u, scheme, host, nil
}

// checkResolvedEndpoint resolves an unbound host and checks every address.
func checkResolvedEndpoint(ctx context.Context, host string, policy customerEndpointPolicy) error {
	addresses, err := policy.resolve(ctx, host)
	// With local calls blocked, a name that does not resolve reads as a private
	// one does; a transient lookup failure stays retryable.
	if policy.egress.BlockLocal && (len(addresses) == 0 && err == nil || ssrf.NameNotFound(err)) {
		return egress.Refuse("unresolvable_host")
	}
	if err != nil {
		return &endpointResolutionError{cause: err}
	}
	if len(addresses) == 0 {
		return fmt.Errorf("customer endpoint host has no address records")
	}
	for _, address := range addresses {
		if err := policy.egress.AddressError(address, host); err != nil {
			return err
		}
	}
	return nil
}

// awsRegion is an AWS region identifier (us-east-1, us-gov-east-1), the same
// pattern bifrost accepts as a model prefix. Bedrock hosts are built from the
// region, so this keeps every Bedrock connection on AWS's regional endpoints.
var awsRegion = regexp.MustCompile(`^[a-z]{2,3}(?:-[a-z]+)+-\d+$`)

func validateCredentialEndpoints(ctx context.Context, cred domain.Credential, policy customerEndpointPolicy) error {
	policy.bindings = cred.PrivateEndpoints.List()
	if baseURL := credBaseURL(cred); baseURL != "" {
		if err := validateCustomerEndpoint(ctx, baseURL, policy); err != nil {
			return fmt.Errorf("base_url rejected: %w", err)
		}
	}
	if cred.ProviderID == domain.ProviderBedrock {
		if region := credExtra(cred, "region", "aws_region_name"); region != "" && !awsRegion.MatchString(region) {
			return fmt.Errorf("bedrock region is not an AWS region identifier")
		}
	}
	if cred.ProviderID == domain.ProviderAzure {
		if endpoint := credExtra(cred, "endpoint", "api_base"); endpoint != "" {
			if err := validateCustomerEndpoint(ctx, endpoint, policy); err != nil {
				return fmt.Errorf("azure endpoint rejected: %w", err)
			}
		}
	}
	if ep, bound := boundEndpointForCredential(cred); bound && !privateEndpointProviderSupported(cred) {
		return fmt.Errorf("customer endpoint %s is bound to a private endpoint, which %s credentials cannot use yet",
			ep.Hostname, cred.ProviderID)
	}
	return nil
}

// credentialEndpointURLs lists the customer-configured URLs a credential
// reaches, the same ones validateCredentialEndpoints checks.
func credentialEndpointURLs(cred domain.Credential) []string {
	var urls []string
	if baseURL := credBaseURL(cred); baseURL != "" {
		urls = append(urls, baseURL)
	}
	if cred.ProviderID == domain.ProviderAzure {
		if endpoint := credExtra(cred, "endpoint", "api_base"); endpoint != "" {
			urls = append(urls, endpoint)
		}
	}
	return urls
}

// urlHost is the normalized host of a URL, or "" when it does not parse.
func urlHost(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return egress.NormalizeHost(u.Hostname())
}

// privateEndpointProviderSupported reports whether a bound credential's
// dispatch can be pinned to its binding. Only the Bifrost lanes reached
// through a per-endpoint provider can: the OpenAI-compatible lane (mapped to
// an OpenAI-type provider for the pinned call) and the URL-derived
// Anthropic, Gemini and OpenAI Responses providers. Azure and Bedrock cannot
// be derived per endpoint in Bifrost, and the direct HTTP lanes (the
// LangWatch provider, realtime mints, Azure audio) share one connection pool
// across tenants, so a bound credential on any of them is refused rather
// than sent through DNS.
func privateEndpointProviderSupported(cred domain.Credential) bool {
	switch cred.ProviderID {
	case domain.ProviderAzure, domain.ProviderBedrock, domain.ProviderLangWatch,
		domain.ProviderOpenAICodex, domain.ProviderVoyage:
		return false
	default:
		provider := mapProvider(cred)
		return provider == bfschemas.VLLM || isURLDerivedProvider(provider)
	}
}

func isRetryableEndpointResolutionError(err error) bool {
	var resolutionErr *endpointResolutionError
	if !errors.As(err, &resolutionErr) {
		return false
	}
	var dnsErr *net.DNSError
	if !errors.As(resolutionErr.cause, &dnsErr) {
		return true
	}
	return !dnsErr.IsNotFound
}
