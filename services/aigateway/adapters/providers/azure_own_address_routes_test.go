package providers

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/azure-own-addresses.feature

// @scenario "An own address that serves only the v1 route still answers"
func TestAzureOwnAddress_FallsBackToV1Once(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	router := azureRouter(t)
	cred := ownAddressCred(address.srv.URL, map[string]string{"extra_headers": `{"X-Team":"judges"}`})

	resp := dispatchOwnChat(t, router, cred)

	assert.Equal(t, http.StatusOK, resp.StatusCode)
	calls := address.taken()
	require.Len(t, calls, 2)
	assert.Equal(t, "/openai/v1/chat/completions", calls[1].uri)
	assert.Equal(t, []string{"az-own-key"}, calls[1].header.Values("api-key"))
	assert.Equal(t, "judges", calls[1].header.Get("X-Team"))
	assert.Equal(t, "luna judge", gjson.GetBytes(calls[1].body, "model").String())

	assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)
	assert.Equal(t, []string{"/openai/v1/chat/completions"}, address.paths())
}

// @scenario "A kept route that stops answering is looked for again"
func TestAzureOwnAddress_ForgetsARouteThatAnswers404(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	router := azureRouter(t)
	cred := ownAddressCred(address.srv.URL, nil)
	dispatchOwnChat(t, router, cred)

	address.serve("/deployments/")
	assert.Equal(t, http.StatusNotFound, dispatchOwnChat(t, router, cred).StatusCode)
	assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)

	memory := newAzureRouteMemory()
	memory.keep("a", azureOnV1)
	memory.now = func() time.Time { return time.Now().Add(azureRouteTTL + time.Minute) }
	_, kept := memory.get("a")
	assert.False(t, kept, "a route is kept for an hour")
}

// @scenario "An address that serves only the v1 route may refuse the other one in any way"
func TestAzureOwnAddress_V1OnlyAddressAnswersWhateverItRefusesWith(t *testing.T) {
	streamed := strings.Replace(ownAddressChatBody, "{", `{"stream":true,`, 1)
	for _, unserved := range []int{302, 400, 401, 403, 404, 405, 500, 501} {
		for _, gateway := range []string{"", "true"} {
			for _, base := range []string{"", "/aoai", "/team/openai"} {
				t.Run(fmt.Sprintf("%d switch=%s base=%s", unserved, gateway, base), func(t *testing.T) {
					address := newOwnAddress(t, base+"/openai/v1/chat/completions")
					address.unserved = unserved
					cred := ownAddressCred(address.srv.URL+base, map[string]string{"use_azure_gateway": gateway})
					router := azureRouter(t)

					resp := dispatchOwnChat(t, router, cred)
					assert.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))
					calls := address.taken()
					require.Len(t, calls, 2)
					assert.Equal(t, base+"/openai/v1/chat/completions", calls[1].uri)
					assert.Equal(t, []string{"az-own-key"}, calls[1].header.Values("api-key"))
					dispatchOwnChat(t, router, cred)
					assert.Equal(t, []string{base + "/openai/v1/chat/completions"}, address.paths(), "the route that answered is kept")

					stream, err := azureRouter(t).DispatchStream(context.Background(), azureLunaRequest(domain.RequestTypeChat, streamed), cred)
					assert.Contains(t, drainOwnStream(t, stream, err), "yes")
				})
			}
		}
	}
}

// @scenario "An address that serves only the deployment route may refuse the Responses one with a 403"
func TestAzureOwnAddress_DeploymentOnlyAddressThatAnswers403(t *testing.T) {
	bodies := map[domain.RequestType]string{
		domain.RequestTypeResponses: `{"model":"gpt-6-luna","input":"Is the sky blue?"}`,
		domain.RequestTypeMessages:  `{"model":"gpt-6-luna","max_tokens":50,"messages":[{"role":"user","content":"Is the sky blue?"}]}`,
	}
	for kind, body := range bodies {
		for _, unserved := range []int{403, 405} {
			address := newOwnAddress(t, "/deployments/")
			address.unserved = unserved

			resp, err := azureRouter(t).Dispatch(context.Background(), azureLunaRequest(kind, body), ownAddressCred(address.srv.URL, nil))

			require.NoError(t, err, "%s %d", kind, unserved)
			assert.Equal(t, http.StatusOK, resp.StatusCode, "%s %d", kind, unserved)
		}
	}
}

// @scenario "When no route answers the error of the route that exists is returned"
func TestAzureOwnAddress_AWrongKeyIsNotHiddenByAMissingRoute(t *testing.T) {
	for _, c := range []struct {
		name, served, key string
		unserved, want    int
	}{
		{"a wrong key on v1", "/openai/v1/", "another-key", 403, http.StatusUnauthorized},
		{"a wrong key on the deployment", "/deployments/", "another-key", 404, http.StatusUnauthorized},
		{"a wrong key on the deployment beside a 403", "/deployments/", "another-key", 403, http.StatusUnauthorized},
		{"no route", "/nowhere/", "", 404, http.StatusNotFound},
		{"every path refused", "/nowhere/", "", 403, http.StatusForbidden},
	} {
		address := newOwnAddress(t, c.served)
		address.unserved, address.key = c.unserved, c.key
		router, cred := azureRouter(t), ownAddressCred(address.srv.URL, nil)
		for range 2 {
			assert.Equal(t, c.want, dispatchOwnChat(t, router, cred).StatusCode, c.name)
			assert.Len(t, address.paths(), 2, "%s: a route that did not answer is not kept", c.name)
		}
	}
}

func TestAzureErrorRank(t *testing.T) {
	order := []int{azureNotAPI, http.StatusForbidden, azureNotSent, http.StatusUnauthorized, http.StatusBadGateway, http.StatusBadRequest, http.StatusTooManyRequests, azureAnswered}
	for i := 1; i < len(order); i++ {
		assert.Greater(t, azureErrorRank(order[i]), azureErrorRank(order[i-1]))
	}
}

// @scenario "A rate limit or a timeout is not tried elsewhere"
func TestAzureOwnAddress_RateLimitStaysOnItsRoute(t *testing.T) {
	address := newOwnAddress(t, "/openai/v1/")
	address.unserved = http.StatusTooManyRequests

	assert.Equal(t, http.StatusTooManyRequests, dispatchOwnChat(t, azureRouter(t), ownAddressCred(address.srv.URL, nil)).StatusCode)
	assert.Len(t, address.paths(), 1)
}

// @scenario "Messages calls keep a route of their own"
func TestAzureOwnAddress_MessagesKeepTheirOwnRoute(t *testing.T) {
	const messages = `{"model":"gpt-6-luna","max_tokens":50,"messages":[{"role":"user","content":"Is the sky blue?"}]}`
	address := newOwnAddress(t, "/openai/v1/responses", "/deployments/")
	router, cred := azureRouter(t), ownAddressCred(address.srv.URL, nil)
	for range 2 {
		resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeMessages, messages), cred)
		require.NoError(t, err)
		assert.Equal(t, http.StatusOK, resp.StatusCode)
		assert.Equal(t, http.StatusOK, dispatchOwnChat(t, router, cred).StatusCode)
	}

	address = newOwnAddress(t, "/openai/v1/chat/completions")
	router, cred = azureRouter(t), ownAddressCred(address.srv.URL, nil)
	resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeMessages, messages), cred)
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Contains(t, string(resp.Body), "yes")
	calls := address.taken()
	require.Len(t, calls, 3)
	assert.Equal(t, "/openai/v1/chat/completions", calls[2].uri)
	assert.Equal(t, []string{"az-own-key"}, calls[2].header.Values("api-key"))
}

// @scenario "Many own addresses at once do not push each other out"
func TestAzureOwnAddress_ManyAddressesAtOnce(t *testing.T) {
	address := newOwnAddress(t, "/deployments/")
	router := azureRouter(t)
	var wg sync.WaitGroup
	var failed atomic.Int32
	for i := range 80 {
		wg.Go(func() {
			for range 5 {
				cred := ownAddressCred(fmt.Sprintf("%s/team%d", address.srv.URL, i), nil)
				resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeChat, ownAddressChatBody), cred)
				if err != nil || resp.StatusCode != http.StatusOK {
					failed.Add(1)
				}
			}
		})
	}
	wg.Wait()
	assert.Zero(t, failed.Load())
}

// @scenario "Two credentials on one address do not share a kept route"
func TestAzureOwnAddress_RouteIsKeptPerCredential(t *testing.T) {
	first := ownAddressCred("https://apim.example.net", nil)
	second := first
	second.APIKey = "another-key"
	assert.Equal(t, first.ID, second.ID, "inline credentials all carry one id")
	target := azureOwnTarget{base: "https://apim.example.net", wire: "luna"}
	assert.NotEqual(t, azureRouteKey(first, target, azureChatOp), azureRouteKey(second, target, azureChatOp))
	switched := target
	switched.bearer = true
	assert.NotEqual(t, azureRouteKey(first, target, azureChatOp), azureRouteKey(first, switched, azureChatOp), "nor do the two switch positions")
	other := target
	other.wire = "another"
	assert.NotEqual(t, azureRouteKey(first, target, azureChatOp), azureRouteKey(first, other, azureChatOp), "nor do two deployments")
}

// @scenario "Extra headers reach a plain resource and an own address"
func TestAzureOwnAddress_ExtraHeaders(t *testing.T) {
	address := newOwnAddress(t, "/openai/")
	router := azureRouter(t)
	extra := map[string]string{"extra_headers": `{"x-team":"judges","api-key":"az-own-key"}`}

	for _, suffix := range []string{"/openai/v1", "/openai"} {
		dispatchOwnChat(t, router, ownAddressCred(address.srv.URL+suffix, extra))
		calls := address.taken()
		require.Len(t, calls, 1)
		assert.Equal(t, []string{"judges"}, calls[0].header.Values("X-Team"), suffix)
		assert.Equal(t, []string{"az-own-key"}, calls[0].header.Values("api-key"), suffix)
	}

	extra["use_azure_gateway"] = "true"
	dispatchOwnChat(t, router, ownAddressCred(address.srv.URL+"/openai", extra))
	calls := address.taken()
	require.Len(t, calls, 1)
	assert.Equal(t, "Bearer az-own-key", calls[0].header.Get("Authorization"))
	assert.Equal(t, []string{"az-own-key"}, calls[0].header.Values("api-key"), "a saved api-key header is sent as saved")
}

// @scenario "Extra headers that would change the request itself are not sent"
func TestAzureOwnAddress_UnsafeExtraHeaders(t *testing.T) {
	cred := ownAddressCred("https://apim.example.net", map[string]string{
		"extra_headers": `{"Host":"other.example","content-length":"1","Transfer-Encoding":"chunked","X-Bad":"a\r\nb","X Bad":"a","X-Team":"judges"}`,
	})
	assert.Equal(t, http.Header{"X-Team": {"judges"}}, domain.AzureExtraHeaders(cred))

	cred.Extra["extra_headers"] = "not json"
	assert.Empty(t, domain.AzureExtraHeaders(cred))
	assert.Nil(t, azureV1Headers(cred))

	cred.ProviderID = domain.ProviderOpenAI
	cred.Extra["extra_headers"] = `{"X-Team":"judges"}`
	assert.Nil(t, domain.AzureExtraHeaders(cred), "only Azure rows carry extra headers here")
}

// @scenario "A Responses call looks for its route again when the kept one answers 404"
func TestAzureOwnAddress_ForgetsAResponsesRouteThatAnswers404(t *testing.T) {
	const body = `{"model":"gpt-6-luna","input":"Is the sky blue?"}`
	streamed := strings.Replace(body, "{", `{"stream":true,`, 1)
	dispatch := func(router *BifrostRouter, cred domain.Credential) int {
		resp, err := router.Dispatch(context.Background(), azureLunaRequest(domain.RequestTypeResponses, body), cred)
		if azureAnswerStatus(resp, err) == http.StatusNotFound {
			return http.StatusNotFound
		}
		require.NoError(t, err)
		return resp.StatusCode
	}
	for _, stream := range []bool{false, true} {
		address := newOwnAddress(t, "/deployments/")
		router := azureRouter(t)
		cred := ownAddressCred(address.srv.URL, nil)
		require.Equal(t, http.StatusOK, dispatch(router, cred))

		address.serve("/openai/v1/responses")
		if stream {
			_, err := router.DispatchStream(context.Background(), azureLunaRequest(domain.RequestTypeResponses, streamed), cred)
			require.Equal(t, http.StatusNotFound, azureAnswerStatus(nil, err), "%v", err)
		} else {
			require.Equal(t, http.StatusNotFound, dispatch(router, cred))
		}
		address.taken()

		assert.Equal(t, http.StatusOK, dispatch(router, cred), "stream=%v", stream)
		assert.Equal(t, []string{"/openai/v1/responses"}, address.paths(), "stream=%v", stream)
	}
}
