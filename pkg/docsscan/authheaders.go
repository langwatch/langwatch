package docsscan

import (
	"fmt"
	"regexp"
	"strings"
)

// BareAuthorizationKey is an Authorization header set to a key with no scheme.
// The collector reads only `Bearer`, `Basic` or `X-Auth-Token` and answers 401
// to it, so the example exports nothing.
const BareAuthorizationKey Kind = "bare-authorization-key"

// HeaderRef is one line that sets an Authorization header to a bare key.
type HeaderRef struct {
	File string
	Line int
}

// authorizationValue is an Authorization header assignment in YAML, JSON, code
// or an `OTEL_EXPORTER_OTLP_HEADERS` value, or a call such as
// `.addHeader("Authorization", value)`, capturing what it is set to.
var authorizationValue = regexp.MustCompile("(?i)(?:^|[^\\w-])authorization(?:[\"'`]?\\s*[:=]|[\"']\\s*(,))\\s*[\"'`]?(\\S+)")

// authorizationScheme is a value that already names its scheme.
var authorizationScheme = regexp.MustCompile(`(?i)^(bearer|basic)\b`)

// keyLike is a value that names a key: a variable, a placeholder or a literal.
var keyLike = regexp.MustCompile(`(?i)key|token|[si]k-lw-`)

// headerName is a quoted header name such as "X-Api-Key" that a list goes on
// with, as in ["Authorization", "X-Api-Key"]; a value a call closes is kept.
var headerName = regexp.MustCompile(`^[A-Za-z]+(?:-[A-Za-z]+)+["'][\],]`)

// FindBareAuthorizationKeys returns every line of contents that sets an
// Authorization header to a key without a scheme.
func FindBareAuthorizationKeys(file, contents string) []HeaderRef {
	var refs []HeaderRef
	for i, line := range strings.Split(contents, "\n") {
		for _, match := range authorizationValue.FindAllStringSubmatch(line, -1) {
			isCall, value := match[1] != "", match[2]
			if authorizationScheme.MatchString(value) || (isCall && headerName.MatchString(value)) ||
				!keyLike.MatchString(value) {
				continue
			}
			refs = append(refs, HeaderRef{File: file, Line: i + 1})
			break
		}
	}
	return refs
}

func checkAuthorizationHeaders(in Inputs) []Finding {
	findings := make([]Finding, 0, len(in.BareAuthorizationKeys))
	for _, ref := range in.BareAuthorizationKeys {
		findings = append(findings, Finding{
			Kind:    BareAuthorizationKey,
			Where:   fmt.Sprintf("%s:%d", ref.File, ref.Line),
			Problem: "the Authorization header sends the key with no scheme, and LangWatch answers 401",
			Fix:     "write the header as `Authorization: Bearer <key>`",
		})
	}
	return findings
}
