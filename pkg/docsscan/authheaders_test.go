package docsscan_test

import (
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/docsscan"
)

// @scenario "An Authorization header that sends a bare key is reported"
func TestBareAuthorizationKeyIsReported(t *testing.T) {
	lines := []string{
		`        Authorization: ${LANGWATCH_API_KEY}`,
		`        Authorization: ${LANGWATCH_API_KEY} # +`,
		`  Authorization: "${LANGWATCH_API_KEY}"`,
		`  "Authorization": "${LANGWATCH_API_KEY}",`,
		`  Authorization: process.env.LANGWATCH_API_KEY,`,
		`export OTEL_EXPORTER_OTLP_HEADERS="Authorization=${LANGWATCH_API_KEY}"`,
		`  authorization: <your-langwatch-key>`,
		`  Authorization: sk-lw-1234567890`,
		`  Authorization: "your-langwatch-key"`,
		`  Authorization: ik-lw-1234567890`,
		`    "Authorization": os.environ["LANGWATCH_API_KEY"],`,
		`    .addHeader("Authorization", System.getenv("LANGWATCH_API_KEY"))`,
		`  headers.set('Authorization', apiKey);`,
		`    .addHeader("Authorization", "sk-lw-1234567890")`,
		`    .addHeader("Authorization", "your-langwatch-key")`,
	}
	for _, line := range lines {
		refs := docsscan.FindBareAuthorizationKeys("docs/page.mdx", "intro\n"+line+"\n")
		if len(refs) != 1 || refs[0].Line != 2 {
			t.Errorf("%q: found %v, want one bare key on line 2", line, refs)
			continue
		}
		findings := only(t, docsscan.Inputs{BareAuthorizationKeys: refs}, docsscan.BareAuthorizationKey)
		if findings[0].Where != "docs/page.mdx:2" || !strings.Contains(findings[0].Fix, "Bearer") {
			t.Errorf("%q: reported %+v, want docs/page.mdx:2 with a Bearer remedy", line, findings[0])
		}
	}
}

// @scenario "An Authorization header with a scheme, or a word that is no key, is left alone"
func TestAuthorizationWithSchemeIsLeftAlone(t *testing.T) {
	lines := []string{
		`        Authorization: Bearer ${LANGWATCH_API_KEY}`,
		`  - **Authorization header**: Ensure ` + "`Authorization: Bearer <your-langwatch-key>`" + ` is set.`,
		`  "Authorization": "bearer ${LANGWATCH_API_KEY}",`,
		`  Authorization: ` + "`Bearer ${process.env.LANGWATCH_API_KEY}`" + `,`,
		`export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20${LANGWATCH_API_KEY}"`,
		`  Authorization: "Basic " + btoa(projectId + ":" + apiKey),`,
		`    authorization: Authorization,`,
		`authorization, identifier, and existing SSO data migrate cleanly`,
		`  "X-Auth-Token": "${LANGWATCH_API_KEY}",`,
		`  Proxy-Authorization: ${PROXY_TOKEN}`,
		`    .addHeader("Authorization", "Bearer " + System.getenv("LANGWATCH_API_KEY"))`,
		`Authorization, token handling and retries are covered below.`,
		`allow_headers=["Authorization", "X-Api-Key"]`,
		`allow_headers=["Authorization", "X-Api-Key", "Content-Type"]`,
		"Check the key in `Authorization`, `X-Api-Key`, `X-Goog-Api-Key` or `Xi-Api-Key`.",
	}
	for _, line := range lines {
		if refs := docsscan.FindBareAuthorizationKeys("docs/page.mdx", line); len(refs) != 0 {
			t.Errorf("%q: found %v, want no finding", line, refs)
		}
	}
}
