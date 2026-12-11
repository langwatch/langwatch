package openapi

import (
	"encoding/json"
	"testing"
)

// A query answer's diagnostic code is a string type, so a code a later server release
// adds still decodes, and the rows beside it are kept.
func TestQueryAnswerDecodesADiagnosticCodeALaterReleaseAdds(t *testing.T) {
	body := []byte(`{"rows":[{"value":1}],"diagnostics":[{"code":"A_LATER_RELEASE_CODE","message":"Something new."}]}`)
	var response PostApiV1QueryResponse
	if err := json.Unmarshal(body, &response.JSON200); err != nil {
		t.Fatalf("decoding an answer with an unknown diagnostic code failed: %v", err)
	}
	diagnostics := *response.JSON200.Diagnostics
	if got := string(diagnostics[0].Code); got != "A_LATER_RELEASE_CODE" {
		t.Fatalf("code = %q, want A_LATER_RELEASE_CODE", got)
	}
	if rows := *response.JSON200.Rows; len(rows) != 1 {
		t.Fatalf("rows = %d, want 1", len(rows))
	}
}

// An unbounded read's UNBOUNDED_TIME_RANGE note decodes as the known code, with the view and
// time column the server names in its meta.
func TestQueryAnswerDecodesTheUnboundedTimeRangeDiagnostic(t *testing.T) {
	body := []byte(`{"rows":[{"n":3}],"diagnostics":[{"code":"UNBOUNDED_TIME_RANGE",` +
		`"message":"traces was read with no condition on OccurredAt.",` +
		`"meta":{"view":"traces","timeColumn":"OccurredAt"}}]}`)
	var response PostApiV1QueryResponse
	if err := json.Unmarshal(body, &response.JSON200); err != nil {
		t.Fatalf("decoding an answer with UNBOUNDED_TIME_RANGE failed: %v", err)
	}
	diagnostic := (*response.JSON200.Diagnostics)[0]
	if diagnostic.Code != UNBOUNDEDTIMERANGE || !diagnostic.Code.Valid() {
		t.Fatalf("code = %q, want the known UNBOUNDED_TIME_RANGE", diagnostic.Code)
	}
}
