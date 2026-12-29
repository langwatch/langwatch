package docsscan

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

// The docs links written in product source (the app, emails, the CLI, API
// answers), held against the pages and redirects in docs.json without a
// network call. Spec: specs/ci/docs-app-links-check.feature.

const (
	// DeadAppLink is a docs link in product source that no page and no
	// redirect answers.
	DeadAppLink Kind = "dead-app-link"
	// DeadAppAnchor is a docs link whose page exists but has no heading with
	// the link's #anchor.
	DeadAppAnchor Kind = "dead-app-anchor"
)

// AppLink is one docs link in product source, as a site path with any
// #anchor ("/platform/scim#tokens"); "" is the docs home.
type AppLink struct {
	File   string
	Line   int
	Target string
}

// linkTail is the path, query and #fragment after the docs base. A fragment
// ends at anything that cannot be in an id written in source: a space, a
// quote, a bracket, a backslash or a template.
const linkTail = `((?:/[A-Za-z0-9_.~%-]*)*(?:\?[A-Za-z0-9_=&.%-]*)?(?:#[^\s"'` + "`" + `()<>\[\]\\${}*|]*)?)`

// docsAddress is a full docs address. docs.langwatch.ai answers with a 301 to
// langwatch.ai/docs, so both spell the same site.
var docsAddress = regexp.MustCompile(`(?:https?://)?(?:langwatch\.ai/docs|docs\.langwatch\.ai)` + linkTail)

// docsPathForms are the ways source hands a bare docs path to a helper that
// joins it to the docs base, or keeps it for one. Each has one capture group
// holding the path.
var docsPathForms = []*regexp.Regexp{
	regexp.MustCompile(`\b(?:docsPath|[A-Za-z]+DocPath|docHref)\s*[:=]\s*\{?\s*["'` + "`" + `]([^"'` + "`" + `$]+)["'` + "`" + `]`),
	regexp.MustCompile(`\bdocsUrl\(\s*["'` + "`" + `](/[^"'` + "`" + `$]*)["'` + "`" + `]`),
	regexp.MustCompile(`\$\{docsBaseUrl\(\)\}` + linkTail),
	// docs: { internal: "/integration/…" }, the onboarding registries' form.
	regexp.MustCompile(`\bdocs\s*:\s*\{[^}]*?\binternal\s*:\s*["'](/[^"']+)["']`),
	// const UPGRADE_DOCS_PATH = "/self-hosting/upgrade", a path kept for a helper.
	regexp.MustCompile(`\b\w*(?:DOCS_PATH|DocsPath)\s*(?::\s*\w+\s*)?=\s*["'` + "`" + `](/[^"'` + "`" + `$]+)["'` + "`" + `]`),
}

// docsPathGuards are a text each docsPathForms entry needs, in the same
// order: a cheap test before a pattern that is slow on a whole file.
var docsPathGuards = [][]string{
	{"docsPath", "DocPath", "docHref"}, {"docsUrl("}, {"docsBaseUrl()"}, {"internal"},
	{"DOCS_PATH", "DocsPath"},
}

func containsAny(text string, parts []string) bool {
	for _, part := range parts {
		if strings.Contains(text, part) {
			return true
		}
	}
	return false
}

// namesTheDocs reports whether text holds a full docs address at all.
func namesTheDocs(text string) bool {
	return strings.Contains(text, "langwatch.ai/docs") || strings.Contains(text, "docs.langwatch.ai")
}

// docsPathMap is a set of docs paths joined to a docs base where it is used:
// a Go *DocsPath map (services/aigateway/domain/remediation.go) or a
// *_DOCS object (modules/ops/contract/src/features/checkup/checkup.ts).
var (
	docsPathMap   = regexp.MustCompile(`(?:DocsPath\s*=\s*map\[string\]string|\b[A-Z][A-Z0-9_]*_DOCS\s*=)\s*\{([^}]*)\}`)
	docsPathValue = regexp.MustCompile(`:\s*"(/[^"]+)"`)
)

// trimTarget drops the punctuation a sentence puts after a link.
func trimTarget(target string) string {
	return strings.TrimRight(target, ".,;:!?")
}

// FindAppLinks lists the docs links in one source file. A link whose path
// goes on with a template value (`/docs/${slug}`) is left out: its path is
// not known until it runs.
func FindAppLinks(file, text string) []AppLink {
	// Every form names the docs; most files and lines do not, and the patterns are slow.
	if !strings.Contains(strings.ToLower(text), "doc") {
		return nil
	}
	var links []AppLink
	for index, line := range strings.Split(text, "\n") {
		if !strings.Contains(strings.ToLower(line), "doc") {
			continue
		}
		for _, target := range addressTargets(line) {
			links = append(links, AppLink{File: file, Line: index + 1, Target: target})
		}
	}
	return append(links, helperLinks(file, text)...)
}

func addressTargets(line string) []string {
	var targets []string
	for _, match := range docsAddress.FindAllStringSubmatchIndex(line, -1) {
		target := trimTarget(line[match[2]:match[3]])
		if !continuesPath(line[match[1]:]) {
			targets = append(targets, target)
		} else if path, _, cut := strings.Cut(target, "?"); cut {
			// A template value in the query leaves the path known.
			targets = append(targets, path)
		}
	}
	return targets
}

// helperLinks reads the whole text, so an argument written on the next line
// (docHref={\n "/x"\n}) is read too, and reports the line the path is on.
func helperLinks(file, text string) []AppLink {
	var links []AppLink
	for index, form := range docsPathForms {
		if !containsAny(text, docsPathGuards[index]) {
			continue
		}
		for _, match := range form.FindAllStringSubmatchIndex(text, -1) {
			path := text[match[2]:match[3]]
			// A full address handed to the helper is read as an address above.
			if strings.Contains(path, "://") || continuesPath(text[match[3]:]) {
				continue
			}
			links = append(links, AppLink{File: file, Line: lineOf(text, match[2]), Target: rooted(trimTarget(path))})
		}
	}
	return append(links, mapLinks(file, text)...)
}

func mapLinks(file, text string) []AppLink {
	if !containsAny(text, []string{"DocsPath", "_DOCS"}) {
		return nil
	}
	var links []AppLink
	for _, block := range docsPathMap.FindAllStringSubmatchIndex(text, -1) {
		body := text[block[2]:block[3]]
		for _, value := range docsPathValue.FindAllStringSubmatchIndex(body, -1) {
			links = append(links, AppLink{File: file, Line: lineOf(text, block[2]+value[2]), Target: body[value[2]:value[3]]})
		}
	}
	return links
}

func lineOf(text string, offset int) int {
	return strings.Count(text[:offset], "\n") + 1
}

// docsConstant is a name given a docs address: const, let or var, in
// TypeScript or Go, typed or not.
var docsConstant = regexp.MustCompile(`\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?=\s*["'` + "`" + `]((?:https?://)?(?:langwatch\.ai/docs|docs\.langwatch\.ai)[^"'` + "`" + `$]*)["'` + "`" + `]`)

// DocsConstants lists the names a file gives docs addresses, with each one's
// site path.
func DocsConstants(text string) map[string]string {
	constants := map[string]string{}
	if !namesTheDocs(text) {
		return constants
	}
	for _, match := range docsConstant.FindAllStringSubmatch(text, -1) {
		if address := docsAddress.FindStringSubmatch(match[2]); address != nil {
			constants[match[1]] = address[1]
		}
	}
	return constants
}

// mentionsAny is the cheap test before the patterns, which are slow on a
// whole file: most files name no docs constant at all.
func mentionsAny(text string, names map[string]string) bool {
	for name := range names {
		if strings.Contains(text, name) {
			return true
		}
	}
	return false
}

// constantUse is a docs constant with a path or #fragment joined to it:
// `${NAME}/x`, `${NAME}#y` or NAME + "/x".
var constantUse = []*regexp.Regexp{
	regexp.MustCompile(`\$\{([A-Za-z_]\w*)\}` + linkTail),
	regexp.MustCompile(`\b([A-Za-z_]\w*)\s*\+\s*["'` + "`" + `]` + linkTail + `["'` + "`" + `]`),
}

// ConstantLinks lists the links made by joining a path to a docs constant.
// A name the file defines is its own; otherwise known holds the names
// defined once in the product. The constant alone is read where it is set.
func ConstantLinks(file, text string, known map[string]string) []AppLink {
	local := DocsConstants(text)
	if len(local) == 0 && !mentionsAny(text, known) {
		return nil
	}
	var links []AppLink
	for _, form := range constantUse {
		for _, match := range form.FindAllStringSubmatchIndex(text, -1) {
			if target, ok := constantTarget(text, match, []map[string]string{local, known}); ok {
				links = append(links, AppLink{File: file, Line: lineOf(text, match[4]), Target: target})
			}
		}
	}
	return links
}

// constantTarget is the site path one constantUse match names, looking the
// constant up in each of scopes in turn: the file's own, then the product's.
func constantTarget(text string, match []int, scopes []map[string]string) (string, bool) {
	name := text[match[2]:match[3]]
	var base string
	found := false
	for _, scope := range scopes {
		if base, found = scope[name]; found {
			break
		}
	}
	tail := trimTarget(text[match[4]:match[5]])
	if !found || tail == "" || continuesPath(text[match[5]:]) {
		return "", false
	}
	return base + tail, true
}

// continuesPath reports whether the text after a matched address carries on
// the path in a form the pattern does not read: a template value, or more
// letters, as in langwatch.ai/docs-helper.
func continuesPath(rest string) bool {
	return strings.HasPrefix(rest, "$") || strings.HasPrefix(rest, "{") ||
		(rest != "" && (isSlugRune(rune(rest[0]))))
}

func isSlugRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_'
}

func rooted(path string) string {
	if strings.HasPrefix(path, "/") {
		return path
	}
	return "/" + path
}

// siteFiles are what the docs build publishes beside the pages.
var siteFiles = map[string]bool{
	"llms.txt": true, "llms-full.txt": true, "sitemap.xml": true, "robots.txt": true,
	"mcp": true, "agents.txt": true, "search-index.json": true, "index.md": true, "skill.md": true,
}

// pageExports are the plain-text twins every page is also published as.
var pageExports = []string{".md", ".claude", ".agent"}

// site is the docs site reduced to what a link resolves against.
type site struct {
	pages     map[string]bool
	assets    map[string]bool
	anchors   map[string]map[string]bool
	redirects []Redirect
}

func newSite(in Inputs) site {
	s := site{
		pages: map[string]bool{}, assets: setOf(in.SiteAssets),
		anchors: map[string]map[string]bool{}, redirects: in.Redirects,
	}
	for _, page := range in.ContentPages {
		s.pages[page] = true
		// A section's index page is also served at the section's own path.
		if section, ok := strings.CutSuffix(page, "/index"); ok {
			s.pages[section] = true
			s.anchors[section] = setOf(in.PageAnchors[page])
		}
		s.anchors[page] = setOf(in.PageAnchors[page])
	}
	return s
}

// landing is where a docs path opens. checked is false where no anchor is
// held: off-site, a site file or a Markdown export. A folder opens its first
// page in reading order. fragment is the destination's own #anchor, which
// the site uses in place of the link's (apps/docs/src/site/checks/resolve.ts).
type landing struct {
	slug        string
	fragment    string
	hasFragment bool
	checked     bool
	folder      bool
}

// resolve returns where a site path lands, following one redirect, as
// apps/docs/src/features/navigation/compile/redirects.ts answers. ok is false
// when nothing answers the path, a malformed escape included.
func (s site) resolve(path string) (landing, bool) {
	decoded, err := url.PathUnescape(path)
	if err != nil {
		return landing{}, false
	}
	slug := strings.Trim(decoded, "/")
	if slug == "" || siteFiles[slug] || s.assets[slug] || strings.HasPrefix(slug, "llms-full/") {
		return landing{slug: slug}, true
	}
	for _, export := range pageExports {
		if page, cut := strings.CutSuffix(slug, export); cut {
			found, ok := s.resolve(page)
			return landing{slug: found.slug}, ok
		}
	}
	if s.pages[slug] {
		return landing{slug: slug, checked: true}, true
	}
	if destination, matched := s.redirect("/" + slug); matched {
		return s.land(destination)
	}
	return landing{slug: slug, folder: true}, s.isFolder(slug)
}

func (s site) land(destination string) (landing, bool) {
	if isExternal(destination) {
		return landing{slug: destination}, true
	}
	path, fragment, hasFragment := strings.Cut(destination, "#")
	path, _, _ = strings.Cut(path, "?")
	slug := strings.Trim(path, "/")
	to := landing{slug: slug, fragment: fragment, hasFragment: hasFragment}
	if s.pages[slug] {
		to.checked = true
		return to, true
	}
	to.folder = true
	return to, s.isFolder(slug)
}

func (s site) isFolder(slug string) bool {
	for page := range s.pages {
		if strings.HasPrefix(page, slug+"/") {
			return true
		}
	}
	return false
}

// redirect returns where a redirect sends path, as the site matches them
// (apps/docs/src/features/navigation/model/redirect-match.ts): an exact
// source wins, otherwise the first `:name` or `:name*` source that matches.
func (s site) redirect(path string) (string, bool) {
	for _, redirect := range s.redirects {
		if strings.TrimSuffix(redirect.Source, "/") == path {
			return redirect.Destination, true
		}
	}
	for _, redirect := range s.redirects {
		if !strings.Contains(redirect.Source, ":") {
			continue
		}
		if destination, matched := matchPattern(redirect, path); matched {
			return destination, true
		}
	}
	return "", false
}

// matchPattern fills a pattern redirect's destination for path. A `:name*`
// takes the rest of the path, none included; a `:name` takes one segment.
func matchPattern(redirect Redirect, path string) (string, bool) {
	wanted := strings.FieldsFunc(redirect.Source, isSlash)
	actual := strings.FieldsFunc(path, isSlash)
	values := map[string]string{}
	for index, part := range wanted {
		if name, rest := strings.CutSuffix(strings.TrimPrefix(part, ":"), "*"); rest && strings.HasPrefix(part, ":") {
			values[name] = strings.Join(actual[min(index, len(actual)):], "/")
			return fillPattern(redirect.Destination, values), true
		}
		if index >= len(actual) || (!strings.HasPrefix(part, ":") && part != actual[index]) {
			return "", false
		}
		if strings.HasPrefix(part, ":") {
			values[part[1:]] = actual[index]
		}
	}
	return fillPattern(redirect.Destination, values), len(wanted) == len(actual)
}

func isSlash(r rune) bool { return r == '/' }

var patternParameter = regexp.MustCompile(`:(\w+)\*?`)

func fillPattern(destination string, values map[string]string) string {
	return patternParameter.ReplaceAllStringFunc(destination, func(whole string) string {
		name := strings.TrimSuffix(strings.TrimPrefix(whole, ":"), "*")
		if value, ok := values[name]; ok {
			return value
		}
		return whole
	})
}

func checkAppLinks(in Inputs) []Finding {
	if len(in.AppLinks) == 0 {
		return nil
	}
	docs := newSite(in)
	var findings []Finding
	for _, link := range in.AppLinks {
		if finding, dead := docs.check(link); dead {
			findings = append(findings, finding)
		}
	}
	return findings
}

func (s site) check(link AppLink) (Finding, bool) {
	where := fmt.Sprintf("%s:%d", link.File, link.Line)
	path, anchor, _ := strings.Cut(link.Target, "#")
	path, _, _ = strings.Cut(path, "?")
	to, ok := s.resolve(path)
	if !ok {
		return Finding{
			Kind:    DeadAppLink,
			Where:   where,
			Problem: fmt.Sprintf("links to the docs path %q, which no page and no redirect in docs.json answers", rooted(path)),
			Fix:     "point it at the page that explains the thing beside it, or add a redirect to docs.json if the page moved",
		}, true
	}
	if to.hasFragment {
		anchor = to.fragment
	}
	if decoded, err := url.PathUnescape(anchor); err == nil {
		anchor = decoded
	}
	return s.checkAnchor(link, to, anchor)
}

func (s site) checkAnchor(link AppLink, to landing, anchor string) (Finding, bool) {
	if anchor == "" || (!to.checked && !to.folder) || s.anchors[to.slug][anchor] {
		return Finding{}, false
	}
	fix := "use the anchor of a heading the page has, or drop the #anchor"
	if to.folder {
		fix = "link the page itself: a folder opens its first page, so its headings are not fixed"
	}
	return Finding{
		Kind:    DeadAppAnchor,
		Where:   fmt.Sprintf("%s:%d", link.File, link.Line),
		Problem: fmt.Sprintf("links to %q, but docs/%s has no heading with the anchor #%s", link.Target, to.slug, anchor),
		Fix:     fix,
	}, true
}

var (
	stepTag      = regexp.MustCompile(`<Step\b([^>]*)>`)
	stepTitle    = regexp.MustCompile(`\btitle=(?:"([^"]+)"|'([^']+)')`)
	stepID       = regexp.MustCompile(`\bid=["']`)
	headingLine  = regexp.MustCompile(`^#{1,6}\s+(.+?)\s*#*\s*$`)
	explicitID   = regexp.MustCompile(`\bid=["']([A-Za-z0-9_-]+)["']`)
	markdownLink = regexp.MustCompile(`\[([^\]]*)\]\([^)]*\)`)
	jsxTag       = regexp.MustCompile(`<[^>]+>`)
)

// pageText is what HeadingAnchors reads from a page, outside fenced code.
type pageText struct {
	headings, steps, explicit []string
}

// HeadingAnchors lists the anchors a page gets on the docs site: headings
// slugged by rehype-slug (github-slugger), then titled steps slugged after
// them, then explicit id="…" values. Fenced code is skipped. The order is the
// site's own (apps/docs/src/features/content/compile/rehype-content.ts).
func HeadingAnchors(text string) []string {
	page := readPage(text)
	occupied := map[string]bool{}
	anchors := make([]string, 0, len(page.headings)+len(page.steps)+len(page.explicit))
	for _, heading := range page.headings {
		anchors = append(anchors, githubSlug(occupied, slugHeading(heading)))
	}
	// A step's id counts its title's uses, each heading id counted once.
	used := map[string]int{}
	for id := range occupied {
		used[id] = 1
	}
	for _, title := range page.steps {
		anchors = append(anchors, countedSlug(used, slugHeading(title)))
	}
	return append(anchors, page.explicit...)
}

func readPage(text string) pageText {
	var page pageText
	var fence string
	for _, line := range strings.Split(text, "\n") {
		if next, isFence := fenceAfter(fence, line); isFence {
			fence = next
			continue
		}
		if fence != "" {
			continue
		}
		for _, match := range explicitID.FindAllStringSubmatch(line, -1) {
			page.explicit = append(page.explicit, match[1])
		}
		if match := headingLine.FindStringSubmatch(line); match != nil {
			page.headings = append(page.headings, match[1])
		}
		page.steps = append(page.steps, stepTitles(line)...)
	}
	return page
}

// stepTitles lists the titles of the steps opened on a line. A step with its
// own id keeps that id, read with the other explicit ids, and takes no slug.
func stepTitles(line string) []string {
	var titles []string
	for _, tag := range stepTag.FindAllStringSubmatch(line, -1) {
		title := stepTitle.FindStringSubmatch(tag[1])
		if title != nil && !stepID.MatchString(tag[1]) {
			titles = append(titles, title[1]+title[2])
		}
	}
	return titles
}

var fenceLine = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")

// fenceAfter reads a fence line: outside code, ``` or ~~~ (three or more)
// opens a block; inside, only the same character at least as long closes it.
func fenceAfter(open, line string) (string, bool) {
	match := fenceLine.FindStringSubmatch(line)
	if match == nil {
		return open, false
	}
	if open == "" {
		return match[1], true
	}
	closes := match[1][0] == open[0] && len(match[1]) >= len(open) && strings.TrimSpace(match[2]) == ""
	if closes {
		return "", true
	}
	return open, false
}

// githubSlug is github-slugger's suffixing: a taken slug gets -1, -2 … until
// the candidate is free, so a heading written "A-1" is never shadowed.
func githubSlug(occupied map[string]bool, slug string) string {
	candidate := slug
	for count := 1; occupied[candidate]; count++ {
		candidate = fmt.Sprintf("%s-%d", slug, count)
	}
	occupied[candidate] = true
	return candidate
}

// countedSlug is the site's slugOf for steps: the nth use of a slug gets -n.
func countedSlug(used map[string]int, slug string) string {
	count := used[slug]
	used[slug] = count + 1
	if count == 0 {
		return slug
	}
	return fmt.Sprintf("%s-%d", slug, count)
}

// slugHeading reduces a heading's markdown to its text, then slugs it the way
// github-slugger does: lower case, punctuation dropped, spaces to hyphens.
func slugHeading(heading string) string {
	text := stripEmphasis(heading)
	var slug strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(text)) {
		switch {
		case r == ' ':
			slug.WriteRune('-')
		case r == '-' || unicode.In(r, unicode.L, unicode.N, unicode.M, unicode.Pc):
			slug.WriteRune(r)
		}
	}
	return slug.String()
}

// stripEmphasis leaves a heading's text as the site renders it: code spans
// keep every character, elsewhere * and a _ at a word's edge are emphasis
// and go, while an escaped \_ or a snake_case underscore stays.
func stripEmphasis(heading string) string {
	var out strings.Builder
	for index, part := range strings.Split(heading, "`") {
		if index%2 == 1 {
			out.WriteString(part)
			continue
		}
		out.WriteString(plainText(part))
	}
	return out.String()
}

// plainText is heading text outside code: a link keeps its words, a tag goes,
// and so does emphasis.
func plainText(part string) string {
	part = markdownLink.ReplaceAllString(part, "$1")
	runes := []rune(jsxTag.ReplaceAllString(part, ""))
	var out strings.Builder
	for i := 0; i < len(runes); i++ {
		switch {
		case runes[i] == '\\' && i+1 < len(runes):
			i++
			out.WriteRune(runes[i])
		case runes[i] == '*':
		case runes[i] == '_' && !intraword(runes, i):
		default:
			out.WriteRune(runes[i])
		}
	}
	return out.String()
}

func intraword(runes []rune, i int) bool {
	return i > 0 && i+1 < len(runes) && isSlugRune(runes[i-1]) && isSlugRune(runes[i+1])
}
