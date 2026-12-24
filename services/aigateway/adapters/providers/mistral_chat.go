package providers

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/bytedance/sonic"
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Mistral's chat API reads OpenAI's messages, but refuses a request that holds
// a field or a part it does not know, and it has its own parts for documents
// and audio. The messages are rewritten to its schema on their way out.
// Schema: https://docs.mistral.ai/api/endpoint/chat

// mistralChat is one chat request on its way to Mistral.
type mistralChat struct {
	bfCtx  *bfschemas.BifrostContext
	bfReq  *bfschemas.BifrostChatRequest
	cred   domain.Credential
	stream bool
	// inbound is the caller's chat body, nil when the request was converted
	// from another API. It holds the parts Bifrost has no type for.
	inbound []byte
	// asked is the caller's body in its own API, which names what is dropped.
	asked []byte
}

// settle makes Bifrost send the request Mistral reads. A request that needs no
// change stays with Bifrost's own conversion.
func (c mistralChat) settle(ctx context.Context) error {
	if c.cred.ProviderID != domain.ProviderMistral {
		return nil
	}
	body, changed, err := c.body(ctx)
	if err != nil || !changed {
		return err
	}
	c.bfReq.RawRequestBody = body
	c.bfCtx.SetValue(bfschemas.BifrostContextKeyUseRawRequestBody, true)
	return nil
}

// settleStream is settle for a stream Bifrost sends, which reports its usage.
func (c mistralChat) settleStream(ctx context.Context) error {
	if c.bfReq.Params == nil {
		c.bfReq.Params = &bfschemas.ChatParameters{}
	}
	c.bfReq.Params.StreamOptions = &bfschemas.ChatStreamOptions{IncludeUsage: bfschemas.Ptr(true)}
	c.stream = true
	return c.settle(ctx)
}

// body is the request Mistral gets, and whether it differs from the one
// Bifrost would send.
func (c mistralChat) body(ctx context.Context) (body []byte, changed bool, err error) {
	wire, given, err := c.bodies(ctx)
	if err != nil {
		return nil, false, err
	}
	wire, renamed, err := c.withOwnParams(ctx, wire)
	if err != nil {
		return nil, false, err
	}
	// Bifrost's own conversion for a base URL is not the one made here.
	renamed = renamed || c.behindURL() && len(c.bfReq.RawRequestBody) == 0
	sent := gjson.GetBytes(wire, "messages")
	settled, err := mistralMessages(ctx, sent, gjson.GetBytes(given, "messages"))
	if err != nil {
		return nil, false, err
	}
	body, changed, err = c.withNamedTool(wire)
	if err == nil && settled != sent.Raw {
		changed = true
		body, err = sjson.SetRawBytes(body, "messages", []byte(settled))
	}
	if err != nil {
		return nil, false, mistralBadRequest(ctx, err.Error())
	}
	return body, changed || renamed, nil
}

func (c mistralChat) behindURL() bool { return credBaseURL(c.cred) != "" }

// bodies are the request Bifrost would send and the messages as they were
// given: the same bytes when the caller's body goes out as it came.
func (c mistralChat) bodies(ctx context.Context) (wire, given []byte, err error) {
	if raw := c.bfReq.RawRequestBody; len(raw) > 0 {
		return raw, raw, nil
	}
	if wire, err = c.converted(ctx); err != nil {
		return nil, nil, err
	}
	if given, err = c.given(); err != nil {
		return nil, nil, mistralBadRequest(ctx, err.Error())
	}
	return wire, given, nil
}

// withNamedTool puts back the tool the caller named. Bifrost sends "any" in its
// place, which lets the model call another one.
func (c mistralChat) withNamedTool(wire []byte) (body []byte, changed bool, err error) {
	if c.bfReq.Params == nil || c.bfReq.Params.ToolChoice == nil {
		return wire, false, nil
	}
	choice := c.bfReq.Params.ToolChoice.ChatToolChoiceStruct
	if choice == nil || choice.Function == nil || gjson.GetBytes(wire, "tool_choice").IsObject() {
		return wire, false, nil
	}
	named := bfschemas.ChatToolChoiceStruct{Type: bfschemas.ChatToolChoiceTypeFunction, Function: choice.Function}
	body, err = sjson.SetBytes(wire, "tool_choice", named)
	return body, err == nil, err
}

// converted is the body Bifrost sends to Mistral. A credential with a base URL
// runs on Bifrost's generic OpenAI provider, which knows none of Mistral's
// parameter names but merges the extra parameters.
func (c mistralChat) converted(ctx context.Context) ([]byte, error) {
	req := *c.bfReq
	req.Provider = bfschemas.Mistral
	if req.Params != nil && req.Params.ToolChoice != nil {
		// Bifrost rewrites the choice where it stands.
		params, choice := *req.Params, *req.Params.ToolChoice
		params.ToolChoice = &choice
		req.Params = &params
	}
	wire := bfopenai.ToOpenAIChatRequest(c.bfCtx, &req)
	if wire == nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": "chat request could not be converted for mistral"})
	}
	if c.stream {
		wire.Stream = bfschemas.Ptr(true)
		wire.StreamOptions = &bfschemas.ChatStreamOptions{IncludeUsage: bfschemas.Ptr(true)}
	}
	body, err := sonic.Marshal(wire)
	if err == nil && c.behindURL() && len(wire.ExtraParams) > 0 {
		body, err = bfutils.MergeExtraParamsIntoJSON(body, wire.ExtraParams)
	}
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": err.Error()})
	}
	return body, nil
}

// given holds the messages with everything the caller stated, such as the URL
// of a file, which Bifrost leaves out of its conversion.
func (c mistralChat) given() ([]byte, error) {
	if len(c.inbound) > 0 {
		return c.inbound, nil
	}
	return sonic.Marshal(map[string]any{"messages": c.bfReq.Input})
}

func mistralBadRequest(ctx context.Context, message string) error {
	return herr.New(ctx, domain.ErrBadRequest, herr.M{"message": message})
}

// mistralMessageFields are the fields each role takes; any other is refused.
var mistralMessageFields = map[string][]string{
	"system":    {"role", "content"},
	"user":      {"role", "content"},
	"assistant": {"role", "content", "tool_calls", "prefix"},
	"tool":      {"role", "content", "tool_call_id", "name"},
}

// mistralToolCallFields are the fields of a tool call; any other is refused.
var mistralToolCallFields = []string{"id", "type", "function", "index"}

// mistralMessages returns the messages in Mistral's schema, as they were sent
// when they already fit. The given ones are the same messages before Bifrost.
func mistralMessages(ctx context.Context, sent, given gjson.Result) (string, error) {
	if !sent.IsArray() {
		return sent.Raw, nil
	}
	originals := given.Array()
	settled, changed := []string{}, false
	for i, message := range sent.Array() {
		original := message
		if i < len(originals) {
			original = originals[i]
		}
		raw, err := mistralMessage(ctx, message, original)
		if err != nil {
			return "", err
		}
		changed = changed || raw != message.Raw
		if raw != "" {
			settled = append(settled, raw)
		}
	}
	if !changed {
		return sent.Raw, nil
	}
	return "[" + strings.Join(settled, ",") + "]", nil
}

// mistralMessage is one message in Mistral's schema, or "" for an assistant
// turn that says nothing once its reasoning is left out.
func mistralMessage(ctx context.Context, sent, given gjson.Result) (string, error) {
	role := sent.Get("role").String()
	if role == "developer" {
		role = "system"
	}
	allowed, known := mistralMessageFields[role]
	if !known {
		return sent.Raw, nil
	}
	content, err := mistralContent(ctx, sent, given)
	if err != nil {
		return "", err
	}
	calls := mistralToolCalls(sent.Get("tool_calls"))
	if role == "assistant" && strings.TrimPrefix(content, "null")+calls == "" {
		return "", nil
	}
	settled := map[string]string{"role": `"` + role + `"`, "content": content, "tool_calls": calls}
	fields := restoredFields(sent, given, content)
	changed := len(fields) > 0
	sent.ForEach(func(key, value gjson.Result) bool {
		raw := cmp.Or(settled[key.String()], value.Raw)
		keep := slices.Contains(allowed, key.String())
		changed = changed || !keep || raw != value.Raw
		if keep {
			fields = append(fields, key.Raw+":"+raw)
		}
		return true
	})
	if !changed {
		return sent.Raw, nil
	}
	return "{" + strings.Join(fields, ",") + "}", nil
}

// restoredFields are the fields a message gets back: a refusal as its content,
// and Mistral's own prefix, which Bifrost leaves out.
func restoredFields(sent, given gjson.Result, content string) []string {
	fields := []string{}
	if content != "" && !sent.Get("content").Exists() {
		fields = append(fields, `"content":`+content)
	}
	if prefix := given.Get("prefix"); prefix.IsBool() && !sent.Get("prefix").Exists() && sent.Get("role").String() == "assistant" {
		fields = append(fields, `"prefix":`+prefix.Raw)
	}
	return fields
}

// mistralToolCalls are the calls with the fields Mistral takes, "" when there
// are none. A conversation started on another provider may carry more.
func mistralToolCalls(calls gjson.Result) string {
	settled := []string{}
	for _, call := range calls.Array() {
		fields, all := []string{}, true
		call.ForEach(func(key, value gjson.Result) bool {
			keep := slices.Contains(mistralToolCallFields, key.String())
			all = all && keep
			if keep {
				fields = append(fields, key.Raw+":"+value.Raw)
			}
			return true
		})
		if all {
			settled = append(settled, call.Raw)
			continue
		}
		settled = append(settled, "{"+strings.Join(fields, ",")+"}")
	}
	joined := strings.Join(settled, ",")
	if joined == "" {
		return ""
	}
	if joined == joinedRaw(calls) {
		return calls.Raw
	}
	return "[" + joined + "]"
}

// mistralContent is the content of a message. An assistant message that only
// holds a refusal keeps it as its text.
func mistralContent(ctx context.Context, sent, given gjson.Result) (string, error) {
	role, content := sent.Get("role").String(), sent.Get("content")
	if !content.IsArray() {
		if refusal := sent.Get("refusal"); role == "assistant" && content.String() == "" && refusal.String() != "" {
			return refusal.Raw, nil
		}
		return content.Raw, nil
	}
	settled, err := mistralContentParts(ctx, content, given)
	if err != nil {
		return "", err
	}
	if (role == "system" || role == "developer") && slices.ContainsFunc(settled, isMistralAttachment) {
		return "", mistralBadRequest(ctx, "Mistral takes only text in a system message, send images and files in a user message")
	}
	if joined := strings.Join(settled, ","); joined != joinedRaw(content) {
		return "[" + joined + "]", nil
	}
	return content.Raw, nil
}

func isMistralAttachment(part string) bool {
	kind := gjson.Get(part, "type").String()
	return kind != "text" && kind != "thinking"
}

func mistralContentParts(ctx context.Context, content, given gjson.Result) ([]string, error) {
	originals := given.Get("content").Array()
	parts := []string{}
	for i, part := range content.Array() {
		original := part
		if i < len(originals) {
			original = originals[i]
		}
		raw, err := mistralPart(ctx, part, original)
		if err != nil {
			return nil, err
		}
		parts = append(parts, raw)
	}
	return parts, nil
}

func joinedRaw(list gjson.Result) string {
	parts := []string{}
	for _, part := range list.Array() {
		parts = append(parts, part.Raw)
	}
	return strings.Join(parts, ",")
}
