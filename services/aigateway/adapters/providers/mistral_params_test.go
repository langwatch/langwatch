package providers

import (
	"context"
	"errors"
	"io"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

// mistralUpstream answers every call with one body, and sends calls with a
// stock Mistral credential or one behind a base URL.
type mistralUpstream struct {
	*recordedUpstream
	router *BifrostRouter
}

func newMistralUpstream(t *testing.T, answer string) mistralUpstream {
	t.Helper()
	upstream := newRecordedUpstream(t, http.StatusOK, answer)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}, MistralBackendURL: upstream.server.URL,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	return mistralUpstream{upstream, router}
}

func (u mistralUpstream) cred(baseURL bool) domain.Credential {
	if baseURL {
		return mistralCredAt(u.server.URL)
	}
	return domain.Credential{ID: "mistral", ProviderID: domain.ProviderMistral, APIKey: "k"}
}

func mistralRequest(kind domain.RequestType, body string) *domain.Request {
	const model = "mistral-5-nano"
	return &domain.Request{
		Type: kind, Model: model, Body: []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderMistral, ModelID: model},
	}
}

// @scenario "A seed reaches Mistral under its own name"
func TestMistral_SeedIsSentAsRandomSeed(t *testing.T) {
	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		for fields, want := range map[string]string{
			`"seed":7`:    "7",
			`"seed":0`:    "0",
			`"seed":null`: "",
		} {
			body, err := sentToMistral(t, mistralSend{
				kind: domain.RequestTypeChat, model: "mistral-5-nano", baseURL: baseURL, stream: stream,
				fields: fields + `,"messages":[{"role":"user","content":"hi"}]`,
			})
			require.NoError(t, err)
			assert.False(t, gjson.Get(body, "seed").Exists(), body)
			assert.Equal(t, want, gjson.Get(body, "random_seed").Raw, body)
		}
	})
	t.Run("the exact body behind a base URL", func(t *testing.T) {
		body, err := sentToMistral(t, mistralSend{
			kind: domain.RequestTypeChat, model: "mistral-5-nano", baseURL: true,
			fields: `"messages":[{"role":"user","content":"hi"}],"seed":7,"user":"u-1","logit_bias":{"9":1},"temperature":0`,
		})
		require.NoError(t, err)
		want := `{"model":"mistral-5-nano","stream":false,"messages":[{"role":"user","content":"hi"}],"temperature":0,"random_seed":7}`
		if body != want {
			t.Errorf("sent %s, want %s", body, want)
		}
	})
}

// @scenario "Parameters Mistral refuses are dropped and named"
func TestMistral_RefusedParametersAreDroppedAndNamed(t *testing.T) {
	const chat = `"messages":[{"role":"user","content":"hi"}],"user":"u-1","logit_bias":{"9":1}`
	cases := []struct {
		name   string
		kind   domain.RequestType
		fields string
		want   []string
	}{
		{"chat", domain.RequestTypeChat, chat, []string{"logit_bias", "user"}},
		{"responses", domain.RequestTypeResponses, `"input":"hi","user":"u-1"`, []string{"user"}},
		{"messages", domain.RequestTypeMessages, `"max_tokens":10,"messages":[{"role":"user","content":"hi"}],"metadata":{"user_id":"u-1"}`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				upstream := newMistralUpstream(t, chatWhole(chatText1, "stop"))
				ctx := pipeline.NewMetaContext(context.Background())
				if stream {
					// The stub answers whole, so only what was sent and reported counts.
					_, _ = upstream.router.DispatchStream(ctx, mistralRequest(tc.kind, `{"stream":true,`+tc.fields+`}`), upstream.cred(baseURL))
				} else {
					resp, err := upstream.router.Dispatch(ctx, mistralRequest(tc.kind, `{`+tc.fields+`}`), upstream.cred(baseURL))
					require.NoError(t, err)
					if tc.kind == domain.RequestTypeChat {
						assert.JSONEq(t, `["logit_bias","user"]`, gjson.GetBytes(resp.Body, "extra_fields.params_dropped").Raw)
					}
				}
				_, body, _, hits := upstream.snapshot()
				require.Positive(t, hits)
				for _, name := range []string{"user", "logit_bias", "metadata"} {
					assert.False(t, gjson.Get(body, name).Exists(), body)
				}
				assert.Equal(t, tc.want, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped)
			})
		})
	}
}

// @scenario "Parameters Mistral refuses are refused in strict mode"
func TestMistral_StrictModeRefusesTheParameter(t *testing.T) {
	for kind, fields := range map[domain.RequestType]string{
		domain.RequestTypeChat:      `"messages":[{"role":"user","content":"hi"}],"user":"u-1"`,
		domain.RequestTypeResponses: `"input":"hi","user":"u-1"`,
		domain.RequestTypeMessages:  `"max_tokens":10,"messages":[{"role":"user","content":"hi"}],"user":"u-1"`,
	} {
		t.Run(string(kind), func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				body, err := sentToMistral(t, mistralSend{
					kind: kind, model: "mistral-5-nano", baseURL: baseURL, stream: stream,
					fields: `"drop_tuning_params":false,` + fields,
				})
				require.Error(t, err)
				assert.Empty(t, body)
				assert.Contains(t, err.Error()+refusalText(err), "refusing to drop 'user' for mistral")
				var shaped *domain.UpstreamError
				if errors.As(err, &shaped) {
					assert.Equal(t, http.StatusBadRequest, shaped.StatusCode)
				} else {
					require.ErrorIs(t, err, domain.ErrUnsupportedParameter)
				}
			})
		})
	}
}

// @scenario "A file streamed over a private endpoint reaches Mistral as a document"
func TestMistral_PrivateEndpointStreamsSendDocuments(t *testing.T) {
	const file = `"filename":"document.pdf","file_data":"` + pdfDataURL + `"`
	for kind, fields := range map[domain.RequestType]string{
		domain.RequestTypeChat:      `"messages":[{"role":"user","content":[{"type":"file","file":{` + file + `}}]}]`,
		domain.RequestTypeResponses: `"input":[{"role":"user","content":[{"type":"input_file",` + file + `}]}]`,
		domain.RequestTypeMessages:  `"max_tokens":10,"messages":[{"role":"user","content":[{"type":"document","title":"document.pdf","source":{"type":"base64","media_type":"application/pdf","data":"JVBERi0xLjQK"}}]}]`,
	} {
		t.Run(string(kind), func(t *testing.T) {
			pe := newPrivateEndpointServer(t)
			var sent string
			pe.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				pe.mu.Lock()
				sent = string(body)
				pe.requests = append(pe.requests, seenRequest{sni: r.TLS.ServerName, host: r.Host, path: r.URL.Path})
				pe.mu.Unlock()
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte(chatStreamed("stop", `{"role":"assistant","content":"hello "}`, `{"content":"there"}`)))
			})
			cred := customCred(pe.baseURL(), pe.binding())
			cred.ProviderID = domain.ProviderMistral
			req := mistralRequest(kind, `{"model":"mistral-5-nano","stream":true,`+fields+`}`)

			iter, err := newPinnedTestRouter(t, pe.caPEM).DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			defer func() { _ = iter.Close() }()
			var got []byte
			for iter.Next(context.Background()) {
				got = append(got, iter.Chunk()...)
			}
			require.NoError(t, iter.Err())

			require.Len(t, pe.seen(), 1)
			assert.Equal(t, boundHost, pe.seen()[0].sni)
			assert.JSONEq(t, `[{"role":"user","content":[`+mistralPDF+`]}]`, gjson.Get(sent, "messages").Raw)
			assert.True(t, gjson.Get(sent, "stream").Bool(), sent)
			assert.Contains(t, string(got), "hello ")
		})
	}
}
