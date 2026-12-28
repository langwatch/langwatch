package providers

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// attachments reads the images and files of one Bedrock request, whichever
// route it takes. One in a user message is sent or refused by name. Elsewhere
// the caller cannot change it, so what is not sent is named in its place.
type attachments struct {
	ctx   context.Context
	media toolMedia
	names documentNames
	tries *toolAttachmentTries
	// takes refuses a document format the route cannot carry, nil for none.
	takes func(brtypes.DocumentFormat) error
	// loadsToolImages: the route loads the image links of tool results.
	loadsToolImages bool
}

func newAttachments(ctx context.Context, media toolMedia) *attachments {
	tries, _ := ctx.Value(toolAttachmentTriesKey{}).(*toolAttachmentTries)
	if tries == nil {
		tries = &toolAttachmentTries{}
	}
	if tries.refused {
		media = toolMedia{}
	}
	return &attachments{ctx: ctx, media: media, names: documentNames{}, tries: tries}
}

// attachedFileLine goes with a document sent without any text, which Bedrock
// refuses.
const attachedFileLine = "[Attached file]"

func (a *attachments) read(block *bfschemas.ChatContentBlock) (conversePart, error) {
	part, err := conversePartOf(a.ctx, block)
	if err != nil || part.document == nil {
		return part, err
	}
	if a.takes != nil {
		if err := a.takes(part.document.Format); err != nil {
			return conversePart{}, err
		}
	}
	part.document.Name = aws.String(a.names.claim(aws.ToString(part.document.Name)))
	return part, nil
}

// inUserMessage reads a part of a user message. A part that cannot be sent is
// a bad request: an answer to a message with a part missing reads like an
// answer to the whole message.
func (a *attachments) inUserMessage(block *bfschemas.ChatContentBlock) (conversePart, error) {
	part, err := a.read(block)
	if err != nil {
		a.tries.sent = false
		return part, herr.New(a.ctx, domain.ErrBadRequest, herr.M{"message": err.Error()})
	}
	return part, nil
}

// asText returns a system or assistant message with each attachment replaced
// by a line that names it. Bedrock takes attachments only from the user.
func (a *attachments) asText(m bfschemas.ChatMessage) bfschemas.ChatMessage {
	if m.Content == nil || len(m.Content.ContentBlocks) == 0 {
		return m
	}
	content := *m.Content
	content.ContentBlocks = make([]bfschemas.ChatContentBlock, len(m.Content.ContentBlocks))
	for i, block := range m.Content.ContentBlocks {
		if isAttachment(&block) {
			block = textBlock(roleLeftOut(a.ctx, attachmentOf(&block)), nil)
		}
		content.ContentBlocks[i] = block
	}
	m.Content = &content
	return m
}

func isAttachment(block *bfschemas.ChatContentBlock) bool {
	switch block.Type {
	case bfschemas.ChatContentBlockTypeImage, bfschemas.ChatContentBlockTypeFile, bfschemas.ChatContentBlockTypeInputAudio:
		return true
	default:
		return false
	}
}

func attachmentOf(block *bfschemas.ChatContentBlock) attachment {
	named := attachment{kind: string(block.Type)}
	if file := block.File; file != nil {
		named.name = aws.ToString(file.Filename)
		if file.FileData == nil {
			named.link = aws.ToString(file.FileURL)
		}
	}
	if image := block.ImageURLStruct; image != nil && strings.HasPrefix(strings.TrimSpace(image.URL), "http") {
		named.link = strings.TrimSpace(image.URL)
	}
	return named
}

func textBlock(text string, cache *bfschemas.CacheControl) bfschemas.ChatContentBlock {
	return bfschemas.ChatContentBlock{Type: bfschemas.ChatContentBlockTypeText, Text: &text, CacheControl: cache}
}

// toolCall reads the attachments one tool call returned.
type toolCall struct {
	*attachments
	id     string
	count  int
	lifted []conversePart
}

func (a *attachments) toolCall(id string) *toolCall { return &toolCall{attachments: a, id: id} }

// read returns what stands in the tool result for an attachment: the
// attachment, a pointer to where it is lifted, or a line saying it is missing.
func (c *toolCall) read(block *bfschemas.ChatContentBlock) conversePart {
	place := c.media.placeOf(block)
	if place == mediaLeftOut {
		reason := leftOutUnsupported
		if c.tries.refused {
			reason = leftOutRefused
		}
		return conversePart{text: toolLeftOut(c.ctx, attachmentOf(block), reason)}
	}
	if named := attachmentOf(block); named.link != "" && (block.File != nil || !c.loadsToolImages) {
		return conversePart{text: toolLeftOut(c.ctx, named, leftOutLink)}
	}
	part, err := c.attachments.read(block)
	if err != nil {
		return conversePart{text: toolLeftOut(c.ctx, attachmentOf(block), leftOutUnreadable)}
	}
	c.tries.sent = true
	if place == mediaInResult {
		return part
	}
	c.count++
	kind := "Image"
	if part.document != nil {
		kind = "File"
	}
	// Both places carry the same name, so it stays with its call when a turn
	// answers several.
	name := fmt.Sprintf("%s %d from the result of tool call %s", kind, c.count, c.id)
	c.lifted = append(c.lifted, conversePart{text: name + ":"}, part)
	return conversePart{text: "[" + name + " is attached after the tool results.]"}
}

// data is the content of an image or a document.
func (p conversePart) data() []byte {
	if p.image != nil {
		if source, ok := p.image.Source.(*brtypes.ImageSourceMemberBytes); ok {
			return source.Value
		}
	}
	if p.document != nil {
		if source, ok := p.document.Source.(*brtypes.DocumentSourceMemberBytes); ok {
			return source.Value
		}
	}
	return nil
}

func (p conversePart) dataURL() string {
	mediaType := "application/octet-stream"
	switch {
	case p.image != nil:
		mediaType = "image/" + string(p.image.Format)
	case p.document != nil && p.document.Format == brtypes.DocumentFormatPdf:
		mediaType = "application/pdf"
	}
	return "data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(p.data())
}

// toolAttachmentTries follows one call through its tries: whether an
// attachment of a tool result went out, and whether Bedrock refused it.
type toolAttachmentTries struct{ sent, refused bool }

type toolAttachmentTriesKey struct{}

func isFirstBedrockTry(ctx context.Context, cred domain.Credential) bool {
	return cred.ProviderID == domain.ProviderBedrock && ctx.Value(toolAttachmentTriesKey{}) == nil
}

// withToolAttachments sends a Bedrock call, and once more without the
// attachments of its tool results when Bedrock refuses it with them. An agent
// cannot fix what its tool returned, and the refused turn stays in its history.
func withToolAttachments[T any](ctx context.Context, send func(context.Context) (T, error)) (T, error) {
	tries := &toolAttachmentTries{}
	ctx = context.WithValue(ctx, toolAttachmentTriesKey{}, tries)
	answer, err := send(ctx)
	if !tries.sent || !refusedUpstream(answer, err) {
		return answer, err
	}
	clog.Get(ctx).Warn("bedrock_refused_tool_attachments")
	tries.refused = true
	return send(ctx)
}

func refusedUpstream(answer any, err error) bool {
	if err != nil {
		var upstream *domain.UpstreamError
		return errors.As(err, &upstream) && refusedStatus(upstream.StatusCode)
	}
	resp, ok := answer.(*domain.Response)
	return ok && resp != nil && refusedStatus(resp.StatusCode)
}

func refusedStatus(status int) bool {
	return status == http.StatusBadRequest || status == http.StatusRequestEntityTooLarge
}
