package docsscan_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// site is a docs site with one page under a section index, one page with
// headings, a redirect and a wildcard redirect.
func site(links ...docsscan.AppLink) docsscan.Inputs {
	return docsscan.Inputs{
		NavPages:     []string{"introduction", "agent-testing/scenarios", "platform/index", "platform/scim"},
		ContentPages: []string{"introduction", "agent-testing/scenarios", "platform/index", "platform/scim"},
		Redirects: []docsscan.Redirect{
			{Source: "/scenarios/overview", Destination: "/agent-testing/scenarios"},
			{Source: "/old-platform/:path*", Destination: "/platform/:path*"},
			{Source: "/langevals/:path*", Destination: "https://github.com/langwatch/langevals"},
			{Source: "/guides/:path*", Destination: "/introduction"},
			{Source: "/guides/scim", Destination: "/platform/scim"},
			{Source: "/moved/:slug/run", Destination: "/agent-testing/:slug#running-a-suite"},
			{Source: "/old-scim/:slug", Destination: "/platform/:slug#tokens"},
			{Source: "/old-scim-gone/:slug", Destination: "/platform/:slug#gone"},
		},
		PageAnchors: map[string][]string{
			"agent-testing/scenarios": {"input-mapping", "running-a-suite"},
			"platform/scim":           {"tokens"},
		},
		AppLinks: links,
	}
}

func link(target string) docsscan.AppLink {
	return docsscan.AppLink{File: "modules/x/browser/src/ui/x.tsx", Line: 7, Target: target}
}

// @scenario "A link to a page that does not exist is reported"
func TestAppLinkToAMissingPageIsReported(t *testing.T) {
	findings := only(t, site(link("/features/scenarios")), docsscan.DeadAppLink)

	if findings[0].Where != "modules/x/browser/src/ui/x.tsx:7" {
		t.Errorf("reported %q, want the file and line of the link", findings[0].Where)
	}
	if !strings.Contains(findings[0].Problem, "/features/scenarios") {
		t.Errorf("problem %q does not name the dead path", findings[0].Problem)
	}
}

// @scenario "A link to a heading the page does not have is reported"
func TestAppLinkToAMissingHeadingIsReported(t *testing.T) {
	findings := only(t, site(
		link("/agent-testing/scenarios#input-mapping"),
		link("/agent-testing/scenarios#gone-heading"),
	), docsscan.DeadAppAnchor)

	if !strings.Contains(findings[0].Problem, "#gone-heading") {
		t.Errorf("problem %q does not name the dead heading", findings[0].Problem)
	}
}

// @scenario "A link that a redirect answers is accepted"
func TestAppLinkThroughARedirectIsAccepted(t *testing.T) {
	only(t, site(
		link("/scenarios/overview"),
		link("/scenarios/overview#running-a-suite"),
		link("/old-platform/scim"),
		link("/old-platform"),
		link("/langevals/anything"),
		link("/langevals"),
		link("/guides/scim#tokens"),
		link("/moved/scenarios/run"),
		// The destination's own #anchor wins over the link's.
		link("/old-scim/scim#gone"),
		link("/platform/%73cim"),
		link("/agent-testing/scenarios#input%2Dmapping"),
	))
}

func TestAppLinkFragmentsAreReadWhole(t *testing.T) {
	only(t, site(
		link("/agent-testing/scenarios#input-mapping.anchor"),
		link("/agent-testing/scenarios#input-mapping%20x"),
		link("/old-scim-gone/scim"),
		link("/platform#tokens"),
		link("/platform/%zz"),
	), docsscan.DeadAppAnchor, docsscan.DeadAppAnchor, docsscan.DeadAppAnchor, docsscan.DeadAppAnchor, docsscan.DeadAppLink)
}

func TestFindAppLinksReadsFragmentsAndArgumentsWhole(t *testing.T) {
	source := strings.Join([]string{
		`const a = "https://langwatch.ai/docs/platform/scim#bad.anchor";`,
		`<FieldInfoTooltip`,
		`  docHref={`,
		`    "/missing"`,
		`  }`,
		`/>`,
	}, "\n")
	links := docsscan.FindAppLinks("x.tsx", source)
	got := []string{}
	for _, found := range links {
		got = append(got, found.Target)
	}
	if !slices.Equal(got, []string{"/platform/scim#bad.anchor", "/missing"}) {
		t.Fatalf("FindAppLinks() = %q, want the whole fragment and the argument on its own line", got)
	}
	if links[1].Line != 4 {
		t.Errorf("argument reported on line %d, want 4, where the path is written", links[1].Line)
	}
}

func TestAppLinkThroughARedirectToAMissingPageIsReported(t *testing.T) {
	only(t, site(link("/old-platform/gone"), link("/scenarios/overview#gone"), link("/gone.md"), link("/agent")),
		docsscan.DeadAppAnchor, docsscan.DeadAppLink, docsscan.DeadAppLink, docsscan.DeadAppLink)
}

func TestAppLinkForms(t *testing.T) {
	only(t, site(
		link(""),
		link("/"),
		link("/platform"),
		link("/platform/"),
		link("/platform/scim.md"),
		link("/scenarios/overview.md"),
		link("/agent-testing/"),
		link("/agent-testing/scenarios?ref=app#input-mapping"),
		link("/llms.txt"),
		link("/llms-full/platform.txt"),
		link("/mcp"),
	))
}

// @scenario "The forms a docs link is written in are all read"
func TestFindAppLinksReadsEveryForm(t *testing.T) {
	source := strings.Join([]string{
		`const a = "https://langwatch.ai/docs/features/scenarios";`,
		`const b = "https://docs.langwatch.ai/platform/scim#tokens";`,
		`documentationUri: "https://langwatch.ai/docs/scim",`,
		`see langwatch.ai/docs/introduction.`,
		`  docsPath: "/self-hosting/licensing",`,
		`<FieldInfoTooltip docHref="ai-gateway/budgets" />`,
		`  seatTypesDocPath: "/platform/rbac#organization-roles",`,
		`return docsUrl("/platform/data-retention");`,
		"const dynamic = `https://langwatch.ai/docs/${slug}`;",
		"const query = `https://langwatch.ai/docs/platform/scim?from=${place}`;",
		"const helper = app(\"/docs-helper/traces\"), other = \"https://langwatch.ai/docs-helper\";",
		`const home = "https://langwatch.ai/docs";`,
	}, "\n")

	got := []string{}
	for _, found := range docsscan.FindAppLinks("x.ts", source) {
		got = append(got, found.Target)
	}
	want := []string{
		"/features/scenarios",
		"/platform/scim#tokens",
		"/scim",
		"/introduction",
		"/platform/scim",
		"",
		// Then the paths handed to a docs helper, form by form.
		"/self-hosting/licensing",
		"/ai-gateway/budgets",
		"/platform/rbac#organization-roles",
		"/platform/data-retention",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("FindAppLinks() = %q, want %q", got, want)
	}
	if lines := docsscan.FindAppLinks("x.ts", source); lines[2].Line != 3 {
		t.Errorf("third link on line %d, want 3", lines[2].Line)
	}
}

func TestHeadingAnchorsFollowTheSiteSlugger(t *testing.T) {
	page := strings.Join([]string{
		"---",
		"title: Budgets",
		"---",
		"## Creating a budget",
		"### `on_breach`",
		"## Voice sessions with no usage report",
		"```bash",
		"# not a heading",
		"```",
		"## [Linked](https://x.y) **bold** heading",
		"## Repeat",
		"## Repeat",
		`<a id="custom-anchor"></a>`,
		"## Expiration: the stop nobody presses",
		"~~~bash",
		"# not a heading either",
		"```",
		"# still code: a shorter or other fence does not close it",
		"~~~",
		"````md",
		"```",
		"# inside a longer fence",
		"````",
		`<Step title="Create the app secret">`,
		`<Step title="Don't panic">`,
		`## Ελληνικά \_escaped\_ ‿joined`,
	}, "\n")

	got := docsscan.HeadingAnchors(page)
	want := []string{
		"creating-a-budget",
		"on_breach",
		"voice-sessions-with-no-usage-report",
		"linked-bold-heading",
		"repeat",
		"repeat-1",
		"expiration-the-stop-nobody-presses",
		"ελληνικά-_escaped_-‿joined",
		"create-the-app-secret",
		"dont-panic",
		"custom-anchor",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("HeadingAnchors() = %q, want %q", got, want)
	}
}

// The site slugs headings first with github-slugger, then steps against them,
// and a step's own id replaces its title slug (rehype-content.ts).
func TestHeadingAnchorsAllocateLikeTheSite(t *testing.T) {
	tests := []struct {
		name string
		page []string
		want []string
	}{
		{"headings before steps", []string{"## A", `<Step title="A">`, "## A"}, []string{"a", "a-1", "a-1"}},
		{"a taken suffix is skipped", []string{"## A", "## A-1", "## A"}, []string{"a", "a-1", "a-2"}},
		{"a step with its own id takes no slug", []string{`<Step id="custom" title="Install">`, `<Step title="Install">`}, []string{"install", "custom"}},
		{"emphasis is not part of the text", []string{"## _Emphasized_ and *starred*", "## `keep_this` \\_escaped\\_ snake_case"}, []string{"emphasized-and-starred", "keep_this-_escaped_-snake_case"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := docsscan.HeadingAnchors(strings.Join(test.page, "\n"))
			if !slices.Equal(got, test.want) {
				t.Fatalf("HeadingAnchors() = %q, want %q", got, test.want)
			}
		})
	}
}

// @scenario "The forms a docs link is written in are all read"
func TestConstantLinksJoinAPathToADocsConstant(t *testing.T) {
	source := strings.Join([]string{
		`const DOCS = "https://langwatch.ai/docs";`,
		"docUrl: `${DOCS}/integration/cli`,",
		"href={`${BRAIDS_GUIDE_HREF}#signing`}",
		`return docsBase + "/ai-gateway/providers/openai"`,
		"const dynamic = `${DOCS}/missing/${slug}`;",
		"const alone = `${DOCS}`;",
		"const unknown = `${OTHER}/x`;",
	}, "\n")
	known := map[string]string{"BRAIDS_GUIDE_HREF": "/features/braids", "docsBase": ""}
	got := []string{}
	for _, found := range docsscan.ConstantLinks("x.ts", source, known) {
		got = append(got, fmt.Sprintf("%d %s", found.Line, found.Target))
	}
	want := []string{"2 /integration/cli", "3 /features/braids#signing", "4 /ai-gateway/providers/openai"}
	if !slices.Equal(got, want) {
		t.Fatalf("ConstantLinks() = %q, want %q", got, want)
	}
}

func TestFindAppLinksReadsObjectsMapsAndEndsLinksCleanly(t *testing.T) {
	source := strings.Join([]string{
		`docs: {`,
		`  internal: "/integration/python/integrations/open-ai-agents",`,
		`},`,
		`var providerDocsPath = map[string]string{`,
		`	"openai": "/ai-gateway/providers/openai",`,
		`}`,
		`"see https://langwatch.ai/docs/platform/scim#security\n",`,
		`Read https://langwatch.ai/docs/platform/scim#security, then go on.`,
		`const UPGRADE_DOCS_PATH = "/self-hosting/upgrade";`,
		`export const CHECKUP_DOCS = {`,
		`  upgrade: "/self-hosting/upgrade",`,
		`} as const;`,
	}, "\n")
	got := []string{}
	for _, found := range docsscan.FindAppLinks("x.ts", source) {
		got = append(got, fmt.Sprintf("%d %s", found.Line, found.Target))
	}
	want := []string{
		"7 /platform/scim#security", "8 /platform/scim#security",
		"2 /integration/python/integrations/open-ai-agents", "9 /self-hosting/upgrade",
		"5 /ai-gateway/providers/openai", "11 /self-hosting/upgrade",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("FindAppLinks() = %q, want %q", got, want)
	}
	if links := docsscan.ConstantLinks("x.ts", "[docs](${DOCS_BASE}/platform/scim)", map[string]string{"DOCS_BASE": ""}); len(links) != 1 || links[0].Target != "/platform/scim" {
		t.Errorf("ConstantLinks() = %v, want /platform/scim without the closing bracket", links)
	}
}

func TestPublishedFilesAndCodeInHeadingsResolve(t *testing.T) {
	in := site(link("/index.md"), link("/skill.md"), link("/logo/dark.svg"), link("/logo/missing.svg"))
	in.SiteAssets = []string{"logo/dark.svg"}
	only(t, in, docsscan.DeadAppLink)

	got := docsscan.HeadingAnchors("## `langwatch prompt create <name>`\n## Use <Badge>new</Badge> keys")
	if !slices.Equal(got, []string{"langwatch-prompt-create-name", "use-new-keys"}) {
		t.Errorf("HeadingAnchors() = %q, want a tag inside code kept as text", got)
	}
}
