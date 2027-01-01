package docsscan

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

const (
	// UnknownAPIPath is a documented path missing from OpenAPI.
	UnknownAPIPath Kind = "unknown-api-path"
	// StaleAPIPathException is an exception the docs no longer need.
	StaleAPIPathException Kind = "stale-api-path-exception"
)

// APIPathRef is a path written on a hand-written docs page.
type APIPathRef struct {
	File string
	Line int
	Path string
	Host string
}

// APIPaths holds the documented paths and the OpenAPI paths they reference.
type APIPaths struct {
	Document string
	Paths    []string
	Refs     []APIPathRef
}

const anglePlaceholder = `<[\w-]+(?:[ \t]+[\w-]+)*>`
const templatePlaceholder = `\$\{[\w.-]+\}`

// apiPathMention captures the authority, when present, and the path. Bracketed
// placeholders are consumed as a unit.
var apiPathMention = regexp.MustCompile(
	"(?:__)?(?:(?:(?i:https?|wss?):)?//(" + anglePlaceholder + "|[^/?#\\s\"'<>\x60]+)|" +
		`\$[A-Za-z_]\w*|` + templatePlaceholder + `)?` +
		`(/api/(?:` + templatePlaceholder + "|" + anglePlaceholder + `|\{[\w-]+\}|\[[\w-]+\]|[\w./~%:$*-]` +
		`)+)(?:[?#][^\s"'\x60)|\]]*)?`,
)

var apiPathContinuation = regexp.MustCompile(`[\w./%-]$`)
var apiPageFrontmatter = regexp.MustCompile(`(?m)\A---[ \t]*\r?\n((?:[^\n]*\n)*?)---[ \t]*\r?$`)
var openAPIFrontmatterKey = regexp.MustCompile(`(?m)^(?:openapi|"openapi"|'openapi')[ \t]*:`)

// FindAPIPaths reads path mentions in Markdown, including code examples.
func FindAPIPaths(file, page string) []APIPathRef {
	if frontmatter := apiPageFrontmatter.FindStringSubmatch(page); len(frontmatter) > 1 && openAPIFrontmatterKey.MatchString(frontmatter[1]) {
		return nil
	}

	var refs []APIPathRef
	for line, text := range strings.Split(page, "\n") {
		for _, match := range apiPathMention.FindAllStringSubmatchIndex(text, -1) {
			path := extractAPIPath(text, match)
			if path != "" {
				ref := APIPathRef{File: file, Line: line + 1, Path: path}
				if match[2] >= 0 {
					ref.Host = apiPathHost(text[match[2]:match[3]])
				}
				refs = append(refs, ref)
			}
		}
	}
	return refs
}

func extractAPIPath(line string, match []int) string {
	if apiPathContinuation.MatchString(line[:match[0]]) {
		return ""
	}
	path := line[match[4]:match[5]]
	if !strings.HasSuffix(path, "/...") {
		path = strings.TrimRight(path, ".:")
	}
	path = strings.TrimSuffix(path, "**")
	if strings.HasPrefix(line[match[0]:], "__") {
		path = strings.TrimSuffix(path, "__")
	}
	path = strings.TrimSuffix(path, "/")
	if path == "/api" {
		return ""
	}
	return path
}

func apiPathHost(authority string) string {
	origin, err := url.Parse("http://" + authority)
	if err != nil {
		return ""
	}
	return strings.TrimSuffix(strings.ToLower(origin.Hostname()), ".")
}

var pathParameter = regexp.MustCompile(`^(?:\{[\w-]+\}|[:$][\w-]+|\[[\w-]+\]|` + anglePlaceholder + "|" + templatePlaceholder + `)$`)
var openAPIParameter = regexp.MustCompile(`^\{[\w-]+\}$`)
var versionNamespace = regexp.MustCompile(`^/api/(?:v[0-9]*/?)?$`)

func apiPathShape(path string, parameter *regexp.Regexp) []string {
	segments := strings.Split(path, "/")
	for i, segment := range segments {
		if parameter.MatchString(segment) {
			segments[i] = "{}"
		}
	}
	return segments
}

func matchesAPIPath(documented, published []string) bool {
	if len(documented) != len(published) {
		return false
	}
	for i, segment := range published {
		if segment != documented[i] && (segment != "{}" || documented[i] == "") {
			return false
		}
	}
	return true
}

type publishedAPIPaths map[string][]string

func (paths publishedAPIPaths) matches(path string, shape []string) bool {
	if prefix, family := apiPathFamily(path); family {
		return paths.hasFamily(prefix)
	}
	for _, candidate := range paths {
		if matchesAPIPath(shape, candidate) {
			return true
		}
	}
	return false
}

func apiPathFamily(path string) (string, bool) {
	if strings.HasSuffix(path, "/...") {
		return strings.TrimSuffix(path, "..."), true
	}
	return strings.CutSuffix(path, "*")
}

func (paths publishedAPIPaths) hasFamily(prefix string) bool {
	if versionNamespace.MatchString(prefix) {
		return false
	}
	for path := range paths {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}

func (paths publishedAPIPaths) hasShape(path string) bool {
	shape := apiPathShape(path, openAPIParameter)
	for _, candidate := range paths {
		if slices.Equal(shape, candidate) {
			return true
		}
	}
	return false
}

func (paths publishedAPIPaths) hasCanonical(path string) bool {
	if prefix, family := apiPathFamily(path); family {
		return paths.hasFamily(prefix)
	}
	return paths.hasShape(path)
}

type apiPathCheck struct {
	document    string
	paths       publishedAPIPaths
	exceptions  []apiPathException
	used        map[apiPathException]bool
	vendorHosts map[string]bool
}

func checkAPIPaths(input APIPaths) []Finding {
	check := apiPathCheck{
		document:   input.Document,
		paths:      make(publishedAPIPaths, len(input.Paths)),
		exceptions: apiPathExceptions(),
		used:       make(map[apiPathException]bool),
		// Only known vendor origins qualify. Self-hosted installs can use any domain.
		vendorHosts: map[string]bool{
			"developers.openai.com": false, // Vendor documentation URLs.
			"openrouter.ai":         false, // Vendor inference URLs.
		},
	}
	for _, path := range input.Paths {
		path = strings.TrimSuffix(path, "/")
		check.paths[path] = apiPathShape(path, openAPIParameter)
	}
	var findings []Finding
	for _, ref := range input.Refs {
		if _, vendor := check.vendorHosts[ref.Host]; vendor {
			check.vendorHosts[ref.Host] = true
			continue
		}
		if fix := check.missingPathFix(ref); fix != "" {
			findings = append(findings, Finding{
				Kind:    UnknownAPIPath,
				Where:   fmt.Sprintf("%s:%d", ref.File, ref.Line),
				Problem: fmt.Sprintf("%s is missing from %s.", ref.Path, input.Document),
				Fix:     fix,
			})
		}
	}
	return append(findings, check.staleExceptions()...)
}

func (check apiPathCheck) missingPathFix(ref APIPathRef) string {
	shape := apiPathShape(ref.Path, pathParameter)
	if exception, ok := check.useException(ref, shape); ok {
		if exception.canonical == "" || check.paths.hasCanonical(exception.canonical) {
			return ""
		}
		return fmt.Sprintf("Publish the canonical endpoint %s or update the docs.", exception.canonical)
	}
	if check.paths.matches(ref.Path, shape) {
		return ""
	}
	return "Use a path published in OpenAPI."
}

func (check apiPathCheck) useException(ref APIPathRef, shape []string) (apiPathException, bool) {
	_, family := apiPathFamily(ref.Path)
	hasPattern := family || strings.Contains(ref.Path, "*")
	var matched apiPathException
	for _, exception := range check.exceptions {
		if exception.file != "" && exception.file != ref.File {
			continue
		}
		if ref.Path == exception.path {
			matched = exception
			break
		}
		if matched.path == "" && exception.file == "" && !hasPattern &&
			strings.Contains(exception.path, "{") &&
			matchesAPIPath(shape, apiPathShape(exception.path, openAPIParameter)) {
			matched = exception
		}
	}
	if matched.path == "" {
		return apiPathException{}, false
	}
	check.used[matched] = true
	return matched, true
}

func (check apiPathCheck) staleExceptions() []Finding {
	var findings []Finding
	for host, used := range check.vendorHosts {
		if !used {
			findings = append(findings, Finding{
				Kind:    StaleAPIPathException,
				Where:   check.document,
				Problem: fmt.Sprintf("The exception for host %s is no longer referenced by the docs.", host),
				Fix:     "Remove the host from pkg/docsscan/api-paths.go.",
			})
		}
	}
	for _, exception := range check.exceptions {
		reason := "is no longer referenced by the docs"
		published := check.paths.hasCanonical(exception.path)
		if exception.file != "" {
			published = check.paths.matches(exception.path, apiPathShape(exception.path, pathParameter))
		}
		if published {
			reason = "is now published"
		} else if check.used[exception] {
			continue
		}
		where := check.document
		if exception.file != "" {
			where = exception.file
		}
		findings = append(findings, Finding{
			Kind:    StaleAPIPathException,
			Where:   where,
			Problem: fmt.Sprintf("The exception for %s %s.", exception.path, reason),
			Fix:     "Remove the exception from pkg/docsscan/api-path-exceptions.go.",
		})
	}
	return findings
}

// CheckAPIPaths checks API path mentions against the published document.
func CheckAPIPaths(input APIPaths) []Finding {
	findings := checkAPIPaths(input)
	sortFindings(findings)
	return findings
}
