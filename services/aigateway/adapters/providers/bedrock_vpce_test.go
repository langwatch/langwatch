package providers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// given a managed-Bedrock credential carrying a runtime VPC endpoint
// when a chat request is dispatched through dispatchBedrockVPCE
// then the outbound request hits that endpoint (proving the BaseEndpoint
// override) and the response is an OpenAI-shaped completion with the canned
// text the test server returned.
/** @scenario "Chat request reaches and is signed for the customer endpoint" */
func TestBedrockVPCE_DispatchHitsEndpointAndShapesResponse(t *testing.T) {
	const cannedText = "the answer is 42"

	var captured struct {
		host string
		path string
		hit  bool
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured.hit = true
		captured.host = r.Host
		captured.path = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{
			"output": {"message": {"role": "assistant", "content": [{"text": "` + cannedText + `"}]}},
			"stopReason": "end_turn",
			"usage": {"inputTokens": 11, "outputTokens": 7, "totalTokens": 18}
		}`))
	}))
	defer srv.Close()

	router := &BifrostRouter{}
	cred := domain.Credential{
		ID:         "cred-1",
		ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"bedrock_runtime_endpoint": srv.URL,
			"access_key":               "AKIAEXAMPLE",
			"secret_key":               "secretexample",
			"region":                   "us-east-1",
		},
	}
	req := &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: "anthropic.claude-3-5-sonnet-20240620-v1:0",
		Body:  []byte(`{"messages":[{"role":"user","content":"what is the answer?"}]}`),
	}

	provider := mapProvider(cred)
	endpoint := bedrockRuntimeEndpoint(cred)
	if endpoint == "" {
		t.Fatal("bedrockRuntimeEndpoint returned empty for a cred carrying the endpoint")
	}

	resp, err := router.dispatchBedrockVPCE(context.Background(), req, provider, req.Model, cred, endpoint)
	if err != nil {
		t.Fatalf("dispatchBedrockVPCE returned error: %v", err)
	}

	if !captured.hit {
		t.Fatal("test server was never hit — BaseEndpoint override did not take effect")
	}
	if !strings.Contains(srv.URL, captured.host) {
		t.Fatalf("outbound Host %q does not match the VPC endpoint %q", captured.host, srv.URL)
	}
	if !strings.Contains(captured.path, "converse") {
		t.Fatalf("expected Converse path, got %q", captured.path)
	}

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected status 200, got %d", resp.StatusCode)
	}

	gotText := gjson.GetBytes(resp.Body, "choices.0.message.content").String()
	if gotText != cannedText {
		t.Fatalf("response content mismatch: got %q, want %q", gotText, cannedText)
	}
	if obj := gjson.GetBytes(resp.Body, "object").String(); obj != "chat.completion" {
		t.Fatalf("expected object=chat.completion, got %q", obj)
	}
	if fr := gjson.GetBytes(resp.Body, "choices.0.finish_reason").String(); fr != "stop" {
		t.Fatalf("expected finish_reason=stop, got %q", fr)
	}
	if role := gjson.GetBytes(resp.Body, "choices.0.message.role").String(); role != "assistant" {
		t.Fatalf("expected role=assistant, got %q", role)
	}

	if resp.Usage.PromptTokens != 11 || resp.Usage.CompletionTokens != 7 || resp.Usage.TotalTokens != 18 {
		t.Fatalf("usage mismatch: %+v", resp.Usage)
	}
}

// given a Bedrock credential without any runtime endpoint key
// when bedrockRuntimeEndpoint is read
// then it returns empty so dispatch stays on the bifrost path.
/** @scenario "A Bedrock credential without a runtime endpoint stays on the default path" */
func TestBedrockRuntimeEndpoint_AbsentReturnsEmpty(t *testing.T) {
	if got := bedrockRuntimeEndpoint(domain.Credential{}); got != "" {
		t.Fatalf("nil Extra should yield empty endpoint, got %q", got)
	}
	cred := domain.Credential{Extra: map[string]string{"region": "us-east-1"}}
	if got := bedrockRuntimeEndpoint(cred); got != "" {
		t.Fatalf("missing endpoint key should yield empty, got %q", got)
	}
}

// given the fallback endpoint key (aws_bedrock_runtime_endpoint)
// when bedrockRuntimeEndpoint is read
// then it returns the fallback value (the two nlpgo paths name it differently).
func TestBedrockRuntimeEndpoint_FallbackKey(t *testing.T) {
	cred := domain.Credential{Extra: map[string]string{
		"aws_bedrock_runtime_endpoint": "https://vpce-abc.bedrock-runtime.us-east-1.vpce.amazonaws.com",
	}}
	got := bedrockRuntimeEndpoint(cred)
	if got != "https://vpce-abc.bedrock-runtime.us-east-1.vpce.amazonaws.com" {
		t.Fatalf("fallback key not honored, got %q", got)
	}
}

// given various runtime endpoint strings
// when validateBedrockEndpoint inspects them
// then only http/https URLs whose host is within the AWS-controlled
// amazonaws.com domain are accepted, closing the SSRF surface while still
// allowing both the public endpoint and PrivateLink VPC endpoints (incl. the
// customer's plain-http :80 VPCE).
func TestValidateBedrockEndpoint(t *testing.T) {
	valid := []string{
		"https://bedrock-runtime.us-east-1.amazonaws.com",
		"http://vpce-0b96b0d0dd1bc0391-yyy7ck36.vpce-svc-02cf455d913d12412.us-east-1.vpce.amazonaws.com:80",
		"https://vpce-0b96b0d0dd1bc0391-yyy7ck36.vpce-svc-02cf455d913d12412.us-east-1.vpce.amazonaws.com", // https VPCE also fine
		"https://bedrock-runtime-fips.us-west-2.amazonaws.com",
	}
	for _, e := range valid {
		if err := validateBedrockEndpoint(e, customerEndpointPolicy{}); err != nil {
			t.Errorf("expected %q to be valid, got %v", e, err)
		}
	}

	invalid := []string{
		"", // empty
		"http://169.254.169.254/latest/meta-data",        // instance metadata
		"http://127.0.0.1:8080",                          // loopback
		"https://internal-service.local",                 // internal host
		"https://evil.com",                               // arbitrary external
		"https://bedrock-runtime.amazonaws.com.evil.com", // suffix-spoof
		"ftp://bedrock-runtime.us-east-1.amazonaws.com",  // bad scheme
		"bedrock-runtime.us-east-1.amazonaws.com",        // no scheme/host
		"http://bedrock-runtime.us-east-1.amazonaws.com", // plaintext public bedrock (must be https; http only for .vpce hosts)
	}
	for _, e := range invalid {
		if err := validateBedrockEndpoint(e, customerEndpointPolicy{}); err == nil {
			t.Errorf("expected %q to be rejected, got nil error", e)
		}
	}
}

// given credentials at the managed-Bedrock admission gate
// when bedrockVPCEEndpoint evaluates them
// then it returns the endpoint for a valid bedrock cred, "" to stay on bifrost
// for a non-bedrock or endpoint-less cred, and an error (fail closed) when an
// endpoint is present but untrusted.
func TestBedrockVPCEEndpoint_Gate(t *testing.T) {
	// non-bedrock provider → stay on bifrost
	if ep, err := bedrockVPCEEndpoint(domain.Credential{ProviderID: domain.ProviderOpenAI, Extra: map[string]string{"bedrock_runtime_endpoint": "https://bedrock-runtime.us-east-1.amazonaws.com"}}, customerEndpointPolicy{}); ep != "" || err != nil {
		t.Errorf("non-bedrock cred: got (%q, %v), want (\"\", nil)", ep, err)
	}
	// bedrock without endpoint → stay on bifrost
	if ep, err := bedrockVPCEEndpoint(domain.Credential{ProviderID: domain.ProviderBedrock}, customerEndpointPolicy{}); ep != "" || err != nil {
		t.Errorf("endpoint-less bedrock cred: got (%q, %v), want (\"\", nil)", ep, err)
	}
	// bedrock with valid endpoint → dispatch through it
	good := "http://vpce-abc.vpce-svc.us-east-1.vpce.amazonaws.com:80"
	if ep, err := bedrockVPCEEndpoint(domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"bedrock_runtime_endpoint": good}}, customerEndpointPolicy{}); ep != good || err != nil {
		t.Errorf("valid bedrock cred: got (%q, %v), want (%q, nil)", ep, err, good)
	}
	// bedrock with untrusted endpoint → fail closed
	if ep, err := bedrockVPCEEndpoint(domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"bedrock_runtime_endpoint": "http://169.254.169.254"}}, customerEndpointPolicy{}); err == nil || ep != "" {
		t.Errorf("untrusted endpoint: got (%q, %v), want (\"\", error)", ep, err)
	}
}

// given a hosted gateway (private addresses blocked, https required for
// customer endpoints) and a managed Bedrock credential naming a plain-http
// PrivateLink endpoint
// when the credential is checked before dispatch
// then it passes as a runtime endpoint and the same URL as base_url is refused.
/** @scenario "A hosted gateway admits a private runtime endpoint it refuses as a base URL" */
func TestBedrockVPCE_HostedGatewayAdmitsRuntimeEndpoint(t *testing.T) {
	hosted := newCustomerEndpointPolicy(true, true, nil)
	endpoint := "http://vpce-0abc-1234.vpce-svc-0def.eu-west-1.vpce.amazonaws.com"
	cred := domain.Credential{
		ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"access_key":               "temporary-key",
			"secret_key":               "temporary-secret",
			"session_token":            "temporary-token",
			"region":                   "eu-west-1",
			"bedrock_runtime_endpoint": endpoint,
		},
	}

	if err := validateCredentialEndpoints(context.Background(), cred, hosted); err != nil {
		t.Fatalf("runtime endpoint credential refused by the hosted check: %v", err)
	}
	if ep, err := bedrockVPCEEndpoint(cred, hosted); ep != endpoint || err != nil {
		t.Fatalf("runtime endpoint: got (%q, %v), want (%q, nil)", ep, err, endpoint)
	}

	asBaseURL := domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"base_url": endpoint}}
	err := validateCredentialEndpoints(context.Background(), asBaseURL, hosted)
	if err == nil || !strings.Contains(err.Error(), "must use https") {
		t.Fatalf("base_url: got %v, want the https refusal", err)
	}
}

// given a Bedrock credential with no runtime endpoint and plain
// bedrock:InvokeModel access keys
// when the Converse endpoint is resolved for an OpenAI model (the global.openai.*
// inference profiles, gpt-oss, or a deployment mapped onto one)
// then it resolves to the public regional runtime host, so the request never
// reaches the bedrock-mantle endpoint bifrost would pick (which needs a separate
// bedrock-mantle permission and answered 403 access_denied), while other Bedrock
// models stay on bifrost.
/** @scenario "OpenAI models on Bedrock are served through Converse with InvokeModel access" */
func TestBedrockConverseEndpoint_OpenAIModelsUseRegionalRuntime(t *testing.T) {
	cred := domain.Credential{
		ProviderID: domain.ProviderBedrock,
		Extra:      map[string]string{"access_key": "AKIAEXAMPLE", "secret_key": "secretexample", "region": "eu-central-1"},
	}
	const want = "https://bedrock-runtime.eu-central-1.amazonaws.com"
	for _, model := range []string{"global.openai.gpt-5.5", "global.openai.gpt-6-luna", "openai.gpt-oss-120b-1:0"} {
		if ep, err := bedrockConverseEndpoint(cred, model, customerEndpointPolicy{}); ep != want || err != nil {
			t.Errorf("%s: got (%q, %v), want (%q, nil)", model, ep, err, want)
		}
	}

	mapped := cred
	mapped.DeploymentMap = map[string]string{"helpdesk": "global.openai.gpt-5.5"}
	if ep, err := bedrockConverseEndpoint(mapped, "helpdesk", customerEndpointPolicy{}); ep != want || err != nil {
		t.Errorf("mapped deployment: got (%q, %v), want (%q, nil)", ep, err, want)
	}

	if ep, err := bedrockConverseEndpoint(cred, "eu.anthropic.claude-haiku-4-5-20251001-v1:0", customerEndpointPolicy{}); ep != "" || err != nil {
		t.Errorf("anthropic model: got (%q, %v), want (\"\", nil)", ep, err)
	}

	noRegion := domain.Credential{ProviderID: domain.ProviderBedrock}
	if ep, _ := bedrockConverseEndpoint(noRegion, "global.openai.gpt-5.5", customerEndpointPolicy{}); ep != "https://bedrock-runtime.us-east-1.amazonaws.com" {
		t.Errorf("region-less credential: got %q, want the us-east-1 runtime host", ep)
	}

	vpce := "http://vpce-abc.vpce-svc.eu-central-1.vpce.amazonaws.com:80"
	withVPCE := domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"bedrock_runtime_endpoint": vpce, "region": "eu-central-1"}}
	if ep, err := bedrockConverseEndpoint(withVPCE, "global.openai.gpt-5.5", customerEndpointPolicy{}); ep != vpce || err != nil {
		t.Errorf("vpce credential: got (%q, %v), want the VPC endpoint", ep, err)
	}

	hostile := domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"region": "evil.example/x"}}
	if ep, err := bedrockConverseEndpoint(hostile, "global.openai.gpt-5.5", customerEndpointPolicy{}); ep != "" || err == nil {
		t.Errorf("hostile region: got (%q, %v), want (\"\", error)", ep, err)
	}

	openai := domain.Credential{ProviderID: domain.ProviderOpenAI}
	if ep, err := bedrockConverseEndpoint(openai, "gpt-5.5", customerEndpointPolicy{}); ep != "" || err != nil {
		t.Errorf("non-bedrock credential: got (%q, %v), want (\"\", nil)", ep, err)
	}
}

// given a credential carrying the litellm aws_* key names (the shape the
// gatewayproxy /go/proxy route produces, as opposed to the canonical names
// the dispatcheradapter produces)
// when a chat request is dispatched through dispatchBedrockVPCE
// then the request still reaches the endpoint, proving the credential reader
// honors both key conventions so the VPCE path works on either nlpgo route.
func TestBedrockVPCE_DispatchHonorsAWSStyleCredentialKeys(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit = true
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{
			"output": {"message": {"role": "assistant", "content": [{"text": "ok"}]}},
			"stopReason": "end_turn",
			"usage": {"inputTokens": 1, "outputTokens": 1, "totalTokens": 2}
		}`))
	}))
	defer srv.Close()

	router := &BifrostRouter{}
	cred := domain.Credential{
		ID:         "cred-aws",
		ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"aws_bedrock_runtime_endpoint": srv.URL,
			"aws_access_key_id":            "AKIAEXAMPLE",
			"aws_secret_access_key":        "secretexample",
			"aws_region_name":              "us-east-1",
		},
	}
	req := &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: "anthropic.claude-3-5-sonnet-20240620-v1:0",
		Body:  []byte(`{"messages":[{"role":"user","content":"hi"}]}`),
	}

	endpoint := bedrockRuntimeEndpoint(cred)
	if endpoint == "" {
		t.Fatal("bedrockRuntimeEndpoint returned empty for the aws_* fallback key")
	}
	resp, err := router.dispatchBedrockVPCE(context.Background(), req, mapProvider(cred), req.Model, cred, endpoint)
	if err != nil {
		t.Fatalf("dispatchBedrockVPCE returned error: %v", err)
	}
	if !hit {
		t.Fatal("endpoint never hit — aws_* credential keys were not honored")
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected status 200, got %d", resp.StatusCode)
	}
}

// TestMapBedrockToolChoice pins the OpenAI/bifrost tool_choice -> Bedrock
// Converse ToolChoice mapping. Pre-fix this branch did not exist and the
// VPCE intercept silently dropped tool_choice from the outbound request.
// Customer dogfood 2026-05-31: nlpgo's executor.go translates
// response_format -> tools + forced tool_choice for bedrock+anthropic
// structured outputs; without this mapper the model was free to ignore
// the synthetic lw_so_* tool and replied with text, which the engine's
// prose-fallback then dumped into the first declared output field.
func TestMapBedrockToolChoice(t *testing.T) {
	t.Run("nil input returns nil", func(t *testing.T) {
		if got := mapBedrockToolChoice(nil); got != nil {
			t.Fatalf("expected nil, got %#v", got)
		}
	})

	t.Run("string form: any => ToolChoiceMemberAny", func(t *testing.T) {
		s := "any"
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{ChatToolChoiceStr: &s})
		if _, ok := got.(*brtypes.ToolChoiceMemberAny); !ok {
			t.Fatalf("expected ToolChoiceMemberAny, got %T", got)
		}
	})

	t.Run("string form: required => ToolChoiceMemberAny", func(t *testing.T) {
		s := "required"
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{ChatToolChoiceStr: &s})
		if _, ok := got.(*brtypes.ToolChoiceMemberAny); !ok {
			t.Fatalf("expected ToolChoiceMemberAny, got %T", got)
		}
	})

	t.Run("string form: auto => ToolChoiceMemberAuto", func(t *testing.T) {
		s := "auto"
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{ChatToolChoiceStr: &s})
		if _, ok := got.(*brtypes.ToolChoiceMemberAuto); !ok {
			t.Fatalf("expected ToolChoiceMemberAuto, got %T", got)
		}
	})

	t.Run("string form: none => nil (omit tools instead)", func(t *testing.T) {
		s := "none"
		if got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{ChatToolChoiceStr: &s}); got != nil {
			t.Fatalf("expected nil for 'none', got %#v", got)
		}
	})

	t.Run("struct form: function with name => ToolChoiceMemberTool (the customer-fix case)", func(t *testing.T) {
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{
			ChatToolChoiceStruct: &bfschemas.ChatToolChoiceStruct{
				Type:     bfschemas.ChatToolChoiceTypeFunction,
				Function: &bfschemas.ChatToolChoiceFunction{Name: "lw_so_ClassifierRelevance"},
			},
		})
		tool, ok := got.(*brtypes.ToolChoiceMemberTool)
		if !ok {
			t.Fatalf("expected ToolChoiceMemberTool, got %T — without this branch the forced-tool pin is silently dropped on the VPCE intercept path", got)
		}
		if tool.Value.Name == nil || *tool.Value.Name != "lw_so_ClassifierRelevance" {
			t.Fatalf("expected tool name lw_so_ClassifierRelevance, got %v", tool.Value.Name)
		}
	})

	t.Run("struct form: function with empty name => nil", func(t *testing.T) {
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{
			ChatToolChoiceStruct: &bfschemas.ChatToolChoiceStruct{
				Type:     bfschemas.ChatToolChoiceTypeFunction,
				Function: &bfschemas.ChatToolChoiceFunction{Name: ""},
			},
		})
		if got != nil {
			t.Fatalf("expected nil for empty function name, got %#v", got)
		}
	})

	t.Run("struct form: any => ToolChoiceMemberAny", func(t *testing.T) {
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{
			ChatToolChoiceStruct: &bfschemas.ChatToolChoiceStruct{Type: bfschemas.ChatToolChoiceTypeAny},
		})
		if _, ok := got.(*brtypes.ToolChoiceMemberAny); !ok {
			t.Fatalf("expected ToolChoiceMemberAny, got %T", got)
		}
	})

	t.Run("struct form: auto => ToolChoiceMemberAuto", func(t *testing.T) {
		got := mapBedrockToolChoice(&bfschemas.ChatToolChoice{
			ChatToolChoiceStruct: &bfschemas.ChatToolChoiceStruct{Type: bfschemas.ChatToolChoiceTypeAuto},
		})
		if _, ok := got.(*brtypes.ToolChoiceMemberAuto); !ok {
			t.Fatalf("expected ToolChoiceMemberAuto, got %T", got)
		}
	})
}

// TestMapBedrockToolConfig_ForwardsForcedToolChoice pins the end-to-end
// behavior at the public mapper boundary: when a request comes in with
// tools + a forced tool_choice (the shape nlpgo's executor.go emits for
// bedrock+anthropic structured outputs), the ToolConfiguration must
// include BOTH the tools array AND the ToolChoice pin.
func TestMapBedrockToolConfig_ForwardsForcedToolChoice(t *testing.T) {
	params := &bfschemas.ChatParameters{
		Tools: []bfschemas.ChatTool{
			{
				Function: &bfschemas.ChatToolFunction{
					Name:        "lw_so_ClassifierRelevance",
					Description: strPtr("Return the response as a JSON object matching the declared output schema."),
				},
			},
		},
		ToolChoice: &bfschemas.ChatToolChoice{
			ChatToolChoiceStruct: &bfschemas.ChatToolChoiceStruct{
				Type:     bfschemas.ChatToolChoiceTypeFunction,
				Function: &bfschemas.ChatToolChoiceFunction{Name: "lw_so_ClassifierRelevance"},
			},
		},
	}
	cfg := mapBedrockToolConfig(params, converseCache{points: true})
	if cfg == nil {
		t.Fatal("expected non-nil ToolConfiguration")
	}
	if len(cfg.Tools) != 1 {
		t.Fatalf("expected 1 tool, got %d", len(cfg.Tools))
	}
	tool, ok := cfg.ToolChoice.(*brtypes.ToolChoiceMemberTool)
	if !ok {
		t.Fatalf("expected forced tool choice, got %T — pre-fix this was nil and the VPCE intercept dropped the pin", cfg.ToolChoice)
	}
	if tool.Value.Name == nil || *tool.Value.Name != "lw_so_ClassifierRelevance" {
		t.Fatalf("expected forced tool name lw_so_ClassifierRelevance, got %v", tool.Value.Name)
	}
}

// @scenario "A Bedrock credential reaches only AWS regional hosts"
func TestBedrockRegionMustBeAnAWSRegion(t *testing.T) {
	policy := newCustomerEndpointPolicy(true, true, nil)
	bedrock := func(region string) domain.Credential {
		return domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{
			"access_key": "k", "secret_key": "s", "region": region,
		}}
	}
	for _, region := range []string{"eu-west-1", "us-gov-east-1", "ap-southeast-2"} {
		if err := validateCredentialEndpoints(context.Background(), bedrock(region), policy); err != nil {
			t.Errorf("region %q refused: %v", region, err)
		}
	}
	for _, region := range []string{"evil.example/", "s3", "us-east-1.evil", "eu-west-1#", "US-EAST-1"} {
		if err := validateCredentialEndpoints(context.Background(), bedrock(region), policy); err == nil {
			t.Errorf("region %q builds a host outside AWS's regional endpoints and must be refused", region)
		}
	}
	aliased := domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"aws_region_name": "evil.example/"}}
	if err := validateCredentialEndpoints(context.Background(), aliased, policy); err == nil {
		t.Error("the aws_region_name spelling is held to the same rule")
	}
	router := &BifrostRouter{endpointPolicy: policy}
	req := &domain.Request{Type: domain.RequestTypeChat, Model: "anthropic.claude-3-5-sonnet-20240620-v1:0"}
	if _, err := router.Dispatch(context.Background(), req, bedrock("evil.example/")); !herr.IsCode(err, domain.ErrBadRequest) {
		t.Errorf("Dispatch: got %v, want a bad-request refusal before any connection", err)
	}
	if _, err := router.DispatchStream(context.Background(), req, bedrock("evil.example/")); !herr.IsCode(err, domain.ErrBadRequest) {
		t.Errorf("DispatchStream: got %v, want a bad-request refusal before any connection", err)
	}
}
