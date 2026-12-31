package docsscan

import (
	"fmt"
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

// APIPathRef is a path written on a hand-written API reference page.
type APIPathRef struct {
	File string
	Line int
	Path string
}

// APIPaths holds the documented paths and the OpenAPI paths they reference.
type APIPaths struct {
	Document string
	Paths    []string
	Refs     []APIPathRef
}

// apiPathMention captures the path after an optional HTTP origin or shell
// variable. Bracketed placeholders are consumed as a unit.
var apiPathMention = regexp.MustCompile(
	"(?:__)?(?:(?i:https?)://[^/?#\\s\"'<>\x60]+|\\$[A-Za-z_]\\w*)?" +
		`(/api/(?:[\w./~%:$*-]|\{[\w-]+\}|\[[\w-]+\]|<[\w-]+>)+)(?:[?#][^\s"'\x60)|\]]*)?`,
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
				refs = append(refs, APIPathRef{File: file, Line: line + 1, Path: path})
			}
		}
	}
	return refs
}

func extractAPIPath(line string, match []int) string {
	if apiPathContinuation.MatchString(line[:match[0]]) {
		return ""
	}

	path := strings.TrimRight(line[match[2]:match[3]], ".:")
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

var pathParameter = regexp.MustCompile(`^(?:\$?\{[\w-]+\}|[:$][\w-]+|<[\w-]+>|\[[\w-]+\])$`)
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

type apiPathException struct {
	path      string
	canonical string
}

func apiPathExceptions() []apiPathException {
	exceptions := []apiPathException{
		{path: "/api/thread/{id}"},             // Deprecated thread read, hidden by the route's OpenAPI metadata.
		{path: "/api/scim/v2"},                 // Identity providers use this base URL. OpenAPI lists its children.
		{path: "/api/gateway/v1/openapi.json"}, // Serves the OpenAPI document itself.
	}

	// These unversioned aliases share their published versioned endpoint.
	for _, path := range []string{
		"/api/api-keys", "/api/api-keys/{id}", "/api/graphs", "/api/grants", "/api/monitors",
		"/api/slack-connections", "/api/trigger/slack", "/api/triggers", "/api/triggers/{id}",
		"/api/triggers/{id}/disable", "/api/triggers/{id}/enable", "/api/triggers/{id}/fires",
		"/api/triggers/{id}/test-fire",
	} {
		exceptions = append(exceptions, apiPathException{
			path: path, canonical: "/api/v1" + strings.TrimPrefix(path, "/api"),
		})
	}
	return exceptions
}

type publishedAPIPaths map[string][]string

func (paths publishedAPIPaths) matches(path string, shape []string) bool {
	if prefix, family := strings.CutSuffix(path, "*"); family {
		return paths.hasFamily(prefix)
	}
	for _, candidate := range paths {
		if matchesAPIPath(shape, candidate) {
			return true
		}
	}
	return false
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

type apiPathCheck struct {
	document   string
	paths      publishedAPIPaths
	exceptions []apiPathException
	used       map[string]bool
}

func checkAPIPaths(input APIPaths) []Finding {
	check := apiPathCheck{
		document:   input.Document,
		paths:      make(publishedAPIPaths, len(input.Paths)),
		exceptions: apiPathExceptions(),
		used:       make(map[string]bool),
	}
	for _, path := range input.Paths {
		path = strings.TrimSuffix(path, "/")
		check.paths[path] = apiPathShape(path, openAPIParameter)
	}
	var findings []Finding
	for _, ref := range input.Refs {
		if fix := check.missingPathFix(ref.Path); fix != "" {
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

func (check apiPathCheck) missingPathFix(path string) string {
	shape := apiPathShape(path, pathParameter)
	if exception, ok := check.useException(path, shape); ok {
		if exception.canonical == "" || check.paths.hasShape(exception.canonical) {
			return ""
		}
		return fmt.Sprintf("Publish the canonical endpoint %s or update the docs.", exception.canonical)
	}
	if check.paths.matches(path, shape) {
		return ""
	}
	return "Use a path published in OpenAPI."
}

func (check apiPathCheck) useException(path string, shape []string) (apiPathException, bool) {
	if !strings.Contains(path, "*") {
		for _, exception := range check.exceptions {
			if matchesAPIPath(shape, apiPathShape(exception.path, openAPIParameter)) {
				check.used[exception.path] = true
				return exception, true
			}
		}
	}
	return apiPathException{}, false
}

func (check apiPathCheck) staleExceptions() []Finding {
	var findings []Finding
	for _, exception := range check.exceptions {
		reason := "is no longer referenced by the API docs"
		if check.paths.hasShape(exception.path) {
			reason = "is now published"
		} else if check.used[exception.path] {
			continue
		}
		findings = append(findings, Finding{
			Kind:    StaleAPIPathException,
			Where:   check.document,
			Problem: fmt.Sprintf("The exception for %s %s.", exception.path, reason),
			Fix:     "Remove the exception from pkg/docsscan/api-paths.go.",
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
