package providers

import (
	"context"
	"fmt"
	"net/http"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// requestError is how a model API refuses a request without an error code.
var requestError = ownAnswer{status: 400, contentType: "application/json",
	body: `{"error":{"message":"refused","type":"invalid_request_error","param":"messages","code":null}}`}

// @scenario "When no route answers the error of the route that exists is returned"
// @scenario "Retry-After comes from the route whose error is returned"
func TestAzureOwnAddress_ReturnsTheErrorOfTheRouteThatExists(t *testing.T) {
	for _, c := range []struct {
		name           string
		deployment, v1 ownAnswer
		want           int
		retryAfter     string
	}{
		{"429 beside 401", refusal(401, "", "99"), refusal(429, "", "7"), 429, "7"},
		{"429 beside 403", refusal(403, "", "99"), refusal(429, "", "7"), 429, "7"},
		{"503 beside 404", refusal(503, "", "7"), refusal(404, "", "99"), 503, "7"},
		{"503 beside 400", refusal(400, "", "99"), refusal(503, "", "7"), 503, "7"},
		{"500 beside 401", refusal(500, "", ""), refusal(401, "", ""), 500, ""},
		{"model error beside 401", refusal(400, "context_length_exceeded", ""), refusal(401, "", ""), 400, ""},
		{"model error beside 405", refusal(405, "", ""), refusal(400, "content_filter", ""), 400, ""},
		{"no such deployment beside 401", refusal(404, "DeploymentNotFound", ""), refusal(401, "", ""), 404, ""},
		{"401 beside 404", refusal(404, "404", ""), refusal(401, "", ""), 401, ""},
		{"401 beside 403", refusal(403, "", ""), refusal(401, "", ""), 401, ""},
		{"401 beside a bare 400", refusal(400, "400", ""), refusal(401, "", ""), 401, ""},
		{"403 beside a bare 400", refusal(400, "", ""), refusal(403, "", ""), 403, ""},
		{"404 beside a bare 400", refusal(400, "", ""), refusal(404, "", ""), 404, ""},
		{"500 beside a bare 400", refusal(400, "", ""), refusal(500, "", ""), 500, ""},
		{"404 beside a 400 page", ownAnswer{status: 400, contentType: "text/html", body: "<html>Bad Request</html>"}, refusal(404, "", ""), 404, ""},
		{"a bare 400 on both", refusal(400, "", ""), refusal(400, "", ""), 400, ""},
		{"a bare 400 of v1 beside 404", refusal(404, "", ""), refusal(400, "", ""), 400, ""},
		{"a bare 400 of v1 beside 401", refusal(401, "", ""), refusal(400, "", ""), 400, ""},
		{"a request error beside 401", requestError, refusal(401, "", ""), 400, ""},
		{"a request error beside 404", requestError, refusal(404, "", ""), 400, ""},
		{"a request error beside 500", requestError, refusal(500, "", ""), 400, ""},
	} {
		for _, streamed := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s streamed=%v", c.name, streamed), func(t *testing.T) {
				address, paths := answeringAddress(t, map[string]ownAnswer{"/deployments/": c.deployment, "/openai/v1/": c.v1})
				got, retryAfter := dispatchOwn(azureRouter(t), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), ownAddressCred(address, nil), streamed)
				switch got {
				case azureNoDeployment:
					got = http.StatusNotFound
				case azureBare400:
					got = http.StatusBadRequest
				}
				assert.Equal(t, c.want, got)
				assert.Equal(t, c.retryAfter, retryAfter)
				assert.Len(t, paths(), 2)
			})
		}
	}
}

// @scenario "A rate limit or a timeout is not tried elsewhere"
func TestAzureOwnAddress_ALimitOrATimeoutStaysOnItsRoute(t *testing.T) {
	for _, status := range []int{http.StatusTooManyRequests, http.StatusRequestTimeout, http.StatusGatewayTimeout} {
		address := newOwnAddress(t, "/openai/v1/")
		address.unserved = status
		assert.Equal(t, status, dispatchOwnChat(t, azureRouter(t), ownAddressCred(address.srv.URL, nil)).StatusCode)
		assert.Len(t, address.paths(), 1, status)
	}

	timedOut, status := bfschemas.RequestTimedOut, http.StatusGatewayTimeout
	noAnswer := &bfschemas.BifrostError{StatusCode: &status, Error: &bfschemas.ErrorField{Type: &timedOut, Message: "no answer in time"}}
	tried := 0
	_, err := tryAzureRoutes(azureRouteOrder{memory: newAzureRouteMemory(), routes: []azureRoute{azureOnDeployment, azureOnV1}},
		func(azureRoute) (struct{}, *bfschemas.BifrostError) {
			tried++
			return struct{}{}, noAnswer
		}, func(_ struct{}, err *bfschemas.BifrostError) int { return azureStatus(err) })
	assert.Same(t, noAnswer, err)
	assert.Equal(t, 1, tried)
}

// @scenario "JSON after a byte order mark is an answer"
func TestAzureOwnAddress_ByteOrderMark(t *testing.T) {
	for kind, c := range map[domain.RequestType]struct{ body, answer string }{
		domain.RequestTypeChat:      {ownAddressChatBody, azureLunaChatAnswer},
		domain.RequestTypeResponses: {`{"model":"gpt-6-luna","input":"Is the sky blue?"}`, azureLunaResponsesAnswer},
	} {
		address, paths := answeringAddress(t, map[string]ownAnswer{"/": {status: 200, contentType: "application/json", body: byteOrderMark + c.answer}})
		resp, err := azureRouter(t).Dispatch(context.Background(), azureLunaRequest(kind, c.body), ownAddressCred(address, nil))
		require.NoError(t, err, kind)
		assert.Equal(t, http.StatusOK, resp.StatusCode)
		assert.JSONEq(t, c.answer, string(resp.Body))
		assert.Positive(t, resp.Usage.TotalTokens, "the call is counted")
		assert.Len(t, paths(), 1)
	}
}

// @scenario "A chat answer to a Responses call is never passed on as it is"
func TestAzureOwnAddress_ResponsesNeverAnswersInChat(t *testing.T) {
	dispatch := func(answer string) (*domain.Response, error) {
		address, _ := answeringAddress(t, map[string]ownAnswer{
			"/deployments/": {status: 200, contentType: "application/json", body: answer}, "/openai/v1/": refusal(404, "404", ""),
		})
		req := azureLunaRequest(domain.RequestTypeResponses, `{"model":"gpt-6-luna","input":"Is the sky blue?"}`)
		return azureRouter(t).Dispatch(context.Background(), req, ownAddressCred(address, nil))
	}

	resp, err := dispatch(byteOrderMark + azureLunaChatAnswer)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "response", gjson.GetBytes(resp.Body, "object").String())
	assert.Equal(t, "yes", gjson.GetBytes(resp.Body, "output.0.content.0.text").String())
	assert.Equal(t, 13, resp.Usage.TotalTokens, "the call is counted")

	resp, err = dispatch(`{"object":"chat.completion","choices":"yes"}`)
	require.Error(t, err)
	assert.Nil(t, resp)
}
