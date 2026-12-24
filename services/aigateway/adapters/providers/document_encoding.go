package providers

import (
	"cmp"
	"encoding/base64"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
)

// statedDataURL is the data of an Anthropic document source as a data URL. The
// source says whether it holds base64 or the text itself, which Bifrost leaves
// out of the file it makes of it. "" when there is nothing to settle.
func statedDataURL(source gjson.Result) string {
	data, mediaType := source.Get("data").String(), source.Get("media_type").String()
	if data == "" {
		return ""
	}
	switch source.Get("type").String() {
	case "text":
		return "data:" + cmp.Or(mediaType, "text/plain") + ";base64," + base64.StdEncoding.EncodeToString([]byte(data))
	case "base64":
		if !strings.HasPrefix(data, "data:") {
			return "data:" + mediaType + ";base64," + data
		}
	}
	return ""
}

// keepDocumentEncodings puts the documents of a chat body in data URLs, so
// their data is read the way the caller stated it and never guessed.
func keepDocumentEncodings(body []byte, messages []bfschemas.ChatMessage) {
	given := gjson.GetBytes(body, "messages").Array()
	for i := range min(len(given), len(messages)) {
		if content := messages[i].Content; content != nil {
			keepPartEncodings(given[i].Get("content").Array(), content.ContentBlocks)
		}
	}
}

func keepPartEncodings(given []gjson.Result, blocks []bfschemas.ChatContentBlock) {
	for i := range min(len(given), len(blocks)) {
		if blocks[i].File == nil || given[i].Get("type").String() != "document" {
			continue
		}
		if link := statedDataURL(given[i].Get("source")); link != "" {
			blocks[i].File.FileData = &link
		}
	}
}
