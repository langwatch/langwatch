package outboundsim

import (
	"encoding/json"
	"strconv"
)

// slackContent is a message's text, blocks, attachments and metadata, each with whether it was sent.
type slackContent struct {
	text                                       string
	blocks, attachments                        any
	metadata                                   map[string]any
	hasText, hasBlocks, hasAttachments, hasMet bool
}

// readContent reads the content arguments; a form post sends blocks and the rest as JSON strings.
func readContent(args map[string]any) (slackContent, string) {
	var c slackContent
	if v, ok := args["text"]; ok {
		c.text, c.hasText = argString(args, "text"), v != nil
	}
	var ok bool
	if c.blocks, c.hasBlocks, ok = jsonArray(args, "blocks"); !ok {
		return c, "invalid_blocks"
	}
	if c.attachments, c.hasAttachments, ok = jsonArray(args, "attachments"); !ok {
		return c, "invalid_attachments"
	}
	raw, has := jsonArg(args, "metadata")
	if !has {
		return c, ""
	}
	meta, isMap := raw.(map[string]any)
	eventType, _ := meta["event_type"].(string)
	payload, hasPayload := meta["event_payload"]
	_, payloadIsMap := payload.(map[string]any)
	if !isMap || eventType == "" || (hasPayload && !payloadIsMap) {
		return c, "invalid_metadata_format"
	}
	c.metadata, c.hasMet = meta, true
	return c, ""
}

// jsonArg is args[key], decoded when it came as a JSON string; absent, null or "" is not sent.
func jsonArg(args map[string]any, key string) (any, bool) {
	v := args[key]
	if text, isText := v.(string); isText {
		if text == "" {
			return nil, false
		}
		var decoded any
		if json.Unmarshal([]byte(text), &decoded) != nil {
			return text, true
		}
		return decoded, true
	}
	return v, v != nil
}

// jsonArray is jsonArg that must be an array; ok is false when it is something else.
func jsonArray(args map[string]any, key string) (value any, has, ok bool) {
	v, has := jsonArg(args, key)
	if !has {
		return nil, false, true
	}
	list, isList := v.([]any)
	if !isList {
		return nil, true, false
	}
	if len(list) == 0 {
		return nil, true, true
	}
	return list, true, true
}

// argString is a scalar argument as text, from JSON or a form or query value.
func argString(args map[string]any, key string) string {
	switch v := args[key].(type) {
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(v)
	}
	return ""
}

func argBool(args map[string]any, key string) bool {
	v := argString(args, key)
	return v == "true" || v == "1"
}
