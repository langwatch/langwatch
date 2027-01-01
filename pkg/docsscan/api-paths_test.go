package docsscan_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

const apiOverview = "docs/api-reference/traces/overview.mdx"
const apiDocument = "docs/api-reference/openapiLangWatch.json"

func unknownAPIPaths(page string, paths ...string) []docsscan.Finding {
	findings := docsscan.CheckAPIPaths(docsscan.APIPaths{
		Document: apiDocument,
		Paths:    paths,
		Refs:     docsscan.FindAPIPaths(apiOverview, page),
	})
	return slices.DeleteFunc(findings, func(finding docsscan.Finding) bool {
		return finding.Kind != docsscan.UnknownAPIPath
	})
}

// @scenario "A path missing from OpenAPI is reported at its source"
func TestAPIPathsWrongTraceShare(t *testing.T) {
	findings := unknownAPIPaths("## Sharing\n| POST | `/api/v1/trace/{id}/share` |",
		"/api/trace/{id}/share")
	if len(findings) != 1 {
		t.Fatalf("findings = %+v, want one missing path", findings)
	}
	finding := findings[0]
	if finding.Where != apiOverview+":2" || !strings.Contains(finding.Problem, "/api/v1/trace/{id}/share") ||
		!strings.Contains(finding.Problem, apiDocument) {
		t.Errorf("finding = %+v, want file, line, wrong path and OpenAPI document", finding)
	}
}

// @scenario "API references are read from Markdown and code examples"
func TestAPIPathsExtractMentions(t *testing.T) {
	page := "| Path | `/api/v1/traces/{id}` |\n" +
		"Use **/api/v1/traces/search** or __/api/v1/traces/search__.\n" +
		"See [/api/v1/roles/admin](/api-reference/traces/overview).\n" +
		"See [Errors](/ai-gateway/api/errors) or /api.\n" +
		"```sh\n" +
		"curl https://app.langwatch.ai/api/v1/traces/search/?limit=5#page\n" +
		"curl https://langwatch.acme.internal/api/v1/traces/:id\n" +
		"curl http://localhost:3000/api/v1/traces/<id>\n" +
		"curl \"$BASE/api/v1/traces/[id]\"\n" +
		"curl \"${BASE}/api/v1/traces/${id}\"\n" +
		"curl http://[::1]:3000/api/v1/traces/$ID\n" +
		"```\n"
	want := []string{
		"1:/api/v1/traces/{id}", "2:/api/v1/traces/search", "2:/api/v1/traces/search",
		"3:/api/v1/roles/admin", "6:/api/v1/traces/search", "7:/api/v1/traces/:id",
		"8:/api/v1/traces/<id>", "9:/api/v1/traces/[id]", "10:/api/v1/traces/${id}",
		"11:/api/v1/traces/$ID",
	}
	var got []string
	for _, ref := range docsscan.FindAPIPaths(apiOverview, page) {
		got = append(got, fmt.Sprintf("%d:%s", ref.Line, ref.Path))
	}
	if !slices.Equal(got, want) {
		t.Errorf("mentions = %q, want %q", got, want)
	}
	if findings := unknownAPIPaths(page, "/api/v1/traces/{traceId}", "/api/v1/traces/search", "/api/v1/roles/{roleId}"); len(findings) != 0 {
		t.Errorf("valid mentions produced %+v", findings)
	}
}

// @scenario "Parameters match by position and paths keep their segment counts"
func TestAPIPathsMatchSegments(t *testing.T) {
	page := "/api/v1/organization/members/user_abc123/access\n" +
		"/api/v1/roles/{role}/permissions\n" +
		"/api/v1/roles/admin\n" +
		"/api/v1/roles/admin/extra\n" +
		"/api/v1/roles/admin//\n" +
		"/api/v1/roles/{other}\n" +
		"/api/v1/{resource}/admin\n"
	findings := unknownAPIPaths(page, "/api/v1/organization/members/{userId}/access",
		"/api/v1/roles/{id}", "/api/v1/roles/{id}/permissions")
	var locations []string
	for _, finding := range findings {
		locations = append(locations, finding.Where)
	}
	want := []string{apiOverview + ":4", apiOverview + ":5", apiOverview + ":7"}
	if !slices.Equal(locations, want) {
		t.Errorf("findings = %+v, want only the wrong segment counts and placeholder", findings)
	}
}

// @scenario "A family prefix must name published endpoints"
func TestAPIPathsFamilyPrefix(t *testing.T) {
	page := "`/api/v1/prompts/tags*`\n**/api/v1/prompts/tags***\n/api/v1/prompts/removed*\n/api/*\n/api/v1/*"
	findings := unknownAPIPaths(page, "/api/v1/prompts/tags/{tag}")
	var locations []string
	for _, finding := range findings {
		locations = append(locations, finding.Where)
	}
	want := []string{apiOverview + ":3", apiOverview + ":4", apiOverview + ":5"}
	if !slices.Equal(locations, want) {
		t.Errorf("findings = %+v, want the missing family and overly broad prefixes", findings)
	}
}

// @scenario "Only an OpenAPI frontmatter key marks a page as generated"
func TestAPIPathsGeneratedPages(t *testing.T) {
	generated := "---\r\ntitle: Reference\r\nopenapi: \"GET /api/unknown\"\r\n---\r\n/api/also-unknown"
	if refs := docsscan.FindAPIPaths(apiOverview, generated); len(refs) != 0 {
		t.Errorf("generated page produced %+v", refs)
	}
	handWritten := "---\ntitle: Introduction\n---\nThe pages are generated.\nopenapi: /api/unknown"
	if refs := docsscan.FindAPIPaths(apiOverview, handWritten); len(refs) != 1 || refs[0].Line != 5 {
		t.Errorf("hand-written page produced %+v, want one reference on line 5", refs)
	}
	emptyFrontmatter := "---\r\n---\r\nopenapi: /api/unknown\r\n---\r\n"
	if refs := docsscan.FindAPIPaths(apiOverview, emptyFrontmatter); len(refs) != 1 || refs[0].Line != 3 {
		t.Errorf("page with empty frontmatter produced %+v, want one reference on line 3", refs)
	}
}

// @scenario "Only the listed hidden paths and aliases are allowed"
func TestAPIPathsAllowlist(t *testing.T) {
	page := "/api/thread/{id}\n/api/triggers/<id>/fires\n/api/thread/{id}/share\n/api/triggers/{id}/logs\n/api/thread/*"
	findings := unknownAPIPaths(page, "/api/v1/triggers/{triggerId}/fires", "/api/v1/triggers/{id}/logs")
	var locations []string
	for _, finding := range findings {
		locations = append(locations, finding.Where)
	}
	want := []string{apiOverview + ":3", apiOverview + ":4", apiOverview + ":5"}
	if !slices.Equal(locations, want) {
		t.Errorf("findings = %+v, want unknown paths on lines 3 through 5", findings)
	}
}

// @scenario "An alias requires its versioned endpoint"
func TestAPIPathsAliasRequiresCanonicalEndpoint(t *testing.T) {
	findings := unknownAPIPaths("/api/triggers/{id}/fires", "/api/v1/triggers/{triggerId}/{action}")
	if len(findings) != 1 || !strings.Contains(findings[0].Fix, "/api/v1/triggers/{id}/fires") {
		t.Errorf("findings = %+v, want the missing canonical endpoint named", findings)
	}
}

// @scenario "Unused and published exceptions are reported"
func TestAPIPathsStaleExceptions(t *testing.T) {
	findings := docsscan.CheckAPIPaths(docsscan.APIPaths{
		Document: apiDocument,
		Paths:    []string{"/api/thread/{threadId}"},
		Refs:     docsscan.FindAPIPaths(apiOverview, "/api/thread/{id}"),
	})
	assertStaleException(t, findings, "/api/thread/{id} is now published")
	assertStaleException(t, findings, "/api/scim/v2 is no longer referenced")
}

func assertStaleException(t *testing.T, findings []docsscan.Finding, reason string) {
	t.Helper()
	if !slices.ContainsFunc(findings, func(finding docsscan.Finding) bool {
		return finding.Kind == docsscan.StaleAPIPathException && strings.Contains(finding.Problem, reason)
	}) {
		t.Errorf("findings = %+v, want stale exception for %s", findings, reason)
	}
}

// @scenario "Multiword placeholders and interpolated segments preserve the full path"
func TestAPIPathsPlaceholderSegments(t *testing.T) {
	page := "https://<your LangWatch host>/api/auth/sso/callback/<connection id>\n" +
		"/api/auth/sso/callback/<connection id>/extra\n" +
		"${BASE}/api/v1/traces/${process.env.TRACE_ID}/metadata\n" +
		"/api/v1/traces/${ID}/removed\n" +
		"/api/v1/traces/${ID}/${FIELD}\n"
	findings := unknownAPIPaths(page, "/api/v1/traces/{id}/metadata")
	want := []string{
		"/api/auth/sso/callback/<connection id>/extra",
		"/api/v1/traces/${ID}/removed",
		"/api/v1/traces/${ID}/${FIELD}",
	}
	assertUnknownPaths(t, findings, want)
}

// @scenario "Only known third-party URL hosts are skipped"
func TestAPIPathsThirdPartyHosts(t *testing.T) {
	page := "https://developers.openai.com/api/reference/resource\n" +
		"//OpenRouter.ai.:443/api/v1/chat/completions\n" +
		"https://gateway.langwatch.ai/api/missing-gateway\n" +
		"https://openrouter.ai@app.langwatch.ai/api/missing-app\n" +
		"https://openrouter.ai.example.org/api/missing-self-hosted\n" +
		"http://localhost:5560/api/missing-localhost\n" +
		"${LANGWATCH_URL}/api/missing-variable\n" +
		"/api/missing-relative\n"
	assertUnknownPaths(t, unknownAPIPaths(page), []string{
		"/api/missing-gateway", "/api/missing-app", "/api/missing-self-hosted",
		"/api/missing-localhost", "/api/missing-variable", "/api/missing-relative",
	})

	findings := docsscan.CheckAPIPaths(docsscan.APIPaths{Document: apiDocument})
	assertStaleException(t, findings, "host openrouter.ai is no longer referenced")
}

// @scenario "Explicit exceptions keep unknown siblings and aliases visible"
func TestAPIPathsVerifiedExceptions(t *testing.T) {
	page := "/api/model-providers/organization\n" +
		"/api/governance/registry/agents\n" +
		"/api/governance/registry/unknown\n" +
		"/api/internal/gateway/*\n" +
		"/api/internal/gateway/unknown\n" +
		"/api/v1/governance/registry/...\n" +
		"/api/v1/governance/missing/...\n" +
		"/api/v1/...\n"
	findings := unknownAPIPaths(page, "/api/v1/model-providers/organization", "/api/v1/governance/registry/agents")
	assertUnknownPaths(t, findings, []string{
		"/api/governance/registry/unknown", "/api/internal/gateway/unknown",
		"/api/v1/governance/missing/...", "/api/v1/...",
	})
}

// @scenario "A file-scoped exception applies only to its exact mention"
func TestAPIPathsFileScopedException(t *testing.T) {
	const securityPage = "docs/self-hosting/security.mdx"
	const blockedPrefix = "/api/cron"
	input := docsscan.APIPaths{
		Document: apiDocument,
		Refs: append(
			docsscan.FindAPIPaths(securityPage, blockedPrefix+"\n/api/cron/missing"),
			docsscan.FindAPIPaths(apiOverview, blockedPrefix)...,
		),
	}

	var locations []string
	for _, finding := range docsscan.CheckAPIPaths(input) {
		if finding.Kind == docsscan.UnknownAPIPath {
			locations = append(locations, finding.Where)
		}
		if finding.Kind == docsscan.StaleAPIPathException && strings.Contains(finding.Problem, blockedPrefix) {
			t.Errorf("referenced exception reported as stale: %+v", finding)
		}
	}
	if want := []string{apiOverview + ":1", securityPage + ":2"}; !slices.Equal(locations, want) {
		t.Errorf("unknown paths reported at %q, want %q", locations, want)
	}

	input.Refs = docsscan.FindAPIPaths(apiOverview, blockedPrefix)
	assertStaleException(t, docsscan.CheckAPIPaths(input), blockedPrefix+" is no longer referenced")
	input.Refs = docsscan.FindAPIPaths(securityPage, blockedPrefix)
	input.Paths = []string{blockedPrefix}
	assertStaleException(t, docsscan.CheckAPIPaths(input), blockedPrefix+" is now published")
}

func assertUnknownPaths(t *testing.T, findings []docsscan.Finding, want []string) {
	t.Helper()
	if len(findings) != len(want) {
		t.Fatalf("findings = %+v, want unknown paths %q", findings, want)
	}
	for i, finding := range findings {
		if !strings.HasPrefix(finding.Problem, want[i]+" is missing") {
			t.Errorf("finding = %+v, want unknown path %q", finding, want[i])
		}
	}
}
