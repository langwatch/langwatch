package providers

import (
	"context"
	"fmt"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
)

// attachment is what a line about a missing attachment calls it: the type its
// message part states and, for a file, its name. link is where a tool put it.
type attachment struct{ kind, name, link string }

func (a attachment) String() string {
	noun := "an attachment"
	switch a.kind {
	case string(bfschemas.ChatContentBlockTypeImage), string(bfanthropic.AnthropicContentBlockTypeImage):
		noun = "an image"
	case string(bfschemas.ChatContentBlockTypeFile), string(bfanthropic.AnthropicContentBlockTypeDocument):
		noun = "a file"
	}
	if a.name != "" {
		noun += fmt.Sprintf(" named %q", a.name)
	}
	return noun
}

// leftOutReason is why an attachment does not reach the model.
type leftOutReason string

const (
	// leftOutUnsupported: the model or the route has no place for it.
	leftOutUnsupported leftOutReason = "unsupported"
	// leftOutUnreadable: it could not be loaded or read.
	leftOutUnreadable leftOutReason = "unreadable"
	// leftOutLink: it is a link, which the route does not load for a tool.
	leftOutLink leftOutReason = "link"
	// leftOutRefused: the provider refused the request that carried it.
	leftOutRefused leftOutReason = "refused"
	// leftOutRole: the provider takes attachments only from the user.
	leftOutRole leftOutReason = "role"
)

// toolLeftOut logs an attachment of a tool result that does not reach the
// model and words it for the model, so it never answers as if nothing was
// returned, and knows whether another try can help.
func toolLeftOut(ctx context.Context, what attachment, reason leftOutReason) string {
	logLeftOut(ctx, what, reason)
	switch reason {
	case leftOutUnreadable:
		return fmt.Sprintf("[The tool also returned %s that could not be loaded, so it is missing here. Another link or file format may work.]", what)
	case leftOutLink:
		return fmt.Sprintf("[The tool also returned %s as a link, which was not opened: %s. A tool can return the data itself instead.]", what, what.link)
	case leftOutRefused:
		return fmt.Sprintf("[The tool also returned %s, left out because Bedrock refused the request with it. It may be too large or damaged.]", what)
	default:
		return fmt.Sprintf("[The tool also returned %s that could not be passed on to this model, so it is missing here. Calling the tool again will not help.]", what)
	}
}

// roleLeftOut does the same for a system or assistant message.
func roleLeftOut(ctx context.Context, what attachment) string {
	logLeftOut(ctx, what, leftOutRole)
	return fmt.Sprintf("[This message also had %s that was not passed on, because Bedrock takes attachments only from the user.]", what)
}

func logLeftOut(ctx context.Context, what attachment, reason leftOutReason) {
	clog.Get(ctx).Warn("attachment_left_out", zap.String("part_type", what.kind), zap.String("reason", string(reason)))
}
