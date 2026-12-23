package providers

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// The links in tool results stay in an agent's history, so a few dead ones
// must not slow down every later turn. Together they get this long and may
// hold this much. Bedrock takes no larger request.
const (
	toolLinksTimeout  = 30 * time.Second
	toolLinksMaxBytes = 25 << 20
	linksAtOnce       = 8
)

var errToolLinksTooLarge = errors.New("the links of this conversation hold too much data")

// attachmentLinks loads the links of one request in parallel and keeps what
// it loaded, so a second try does not load them again.
type attachmentLinks struct {
	fetch func(ctx context.Context, url string) (mediaType, encoded string, err error)

	mu        sync.Mutex
	loads     map[string]*linkLoad
	toolBytes int
}

type linkLoad struct {
	done      chan struct{}
	data      []byte
	mediaType string
	err       error
}

func newAttachmentLinks() *attachmentLinks {
	// Bifrost's helper refuses private addresses.
	return &attachmentLinks{fetch: bfproviderutils.FetchAndEncodeURL, loads: map[string]*linkLoad{}}
}

type attachmentLinksKey struct{}

// loadLink returns what a link holds, from the request's own loads if it has
// started any.
func loadLink(ctx context.Context, url string) (data []byte, mediaType string, err error) {
	links, ok := ctx.Value(attachmentLinksKey{}).(*attachmentLinks)
	if !ok {
		links = newAttachmentLinks()
	}
	load := links.start(url, func() ([]byte, string, error) { return links.read(ctx, url) })
	<-load.done
	return load.data, load.mediaType, load.err
}

func (l *attachmentLinks) read(ctx context.Context, url string) ([]byte, string, error) {
	mediaType, encoded, err := l.fetch(ctx, url)
	if err != nil {
		return nil, "", err
	}
	data, err := decodeBase64(encoded)
	return data, mediaType, err
}

// start runs a load in the background, once for each link.
func (l *attachmentLinks) start(url string, read func() ([]byte, string, error)) *linkLoad {
	l.mu.Lock()
	defer l.mu.Unlock()
	if load, started := l.loads[url]; started {
		return load
	}
	load := &linkLoad{done: make(chan struct{})}
	l.loads[url] = load
	go func() {
		defer close(load.done)
		load.data, load.mediaType, load.err = read()
	}()
	return load
}

// loadForUser starts the links of user messages, a few at once.
func (l *attachmentLinks) loadForUser(ctx context.Context, urls []string) {
	l.startAll(ctx, urls, l.read)
}

// loadForTools does the same for links in tool results, within the limits.
func (l *attachmentLinks) loadForTools(ctx context.Context, urls []string) {
	ctx, cancel := context.WithTimeout(ctx, toolLinksTimeout)
	loads := l.startAll(ctx, urls, func(ctx context.Context, url string) ([]byte, string, error) {
		data, mediaType, err := l.read(ctx, url)
		if err == nil && !l.fitsTools(len(data)) {
			return nil, "", errToolLinksTooLarge
		}
		return data, mediaType, err
	})
	go func() {
		defer cancel()
		for _, load := range loads {
			<-load.done
		}
	}()
}

func (l *attachmentLinks) startAll(ctx context.Context, urls []string, read func(context.Context, string) ([]byte, string, error)) []*linkLoad {
	slots := make(chan struct{}, linksAtOnce)
	loads := make([]*linkLoad, 0, len(urls))
	for _, url := range urls {
		loads = append(loads, l.start(url, func() ([]byte, string, error) {
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
				return read(ctx, url)
			case <-ctx.Done():
				return nil, "", ctx.Err()
			}
		}))
	}
	return loads
}

func (l *attachmentLinks) fitsTools(size int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.toolBytes+size > toolLinksMaxBytes {
		return false
	}
	l.toolBytes += size
	return true
}

// linkOf is the link an image or a file part has to be loaded from, "" when
// the part carries its data.
func linkOf(block *bfschemas.ChatContentBlock) string {
	link := ""
	switch {
	case block.Type == bfschemas.ChatContentBlockTypeImage && block.ImageURLStruct != nil:
		link, _ = bfschemas.SanitizeImageURL(block.ImageURLStruct.URL)
	case block.Type == bfschemas.ChatContentBlockTypeFile && block.File != nil && block.File.FileData == nil && block.File.FileURL != nil:
		link = *block.File.FileURL
	}
	if strings.HasPrefix(link, "http://") || strings.HasPrefix(link, "https://") {
		return link
	}
	return ""
}

// linkedPart is a part of a request, and whether a tool returned it.
type linkedPart struct {
	block *bfschemas.ChatContentBlock
	tool  bool
}

// loadLinks starts every link the request will send, the user's first.
func (a *attachments) loadLinks(parts []linkedPart) {
	var fromUser, fromTools []string
	for _, part := range parts {
		link := linkOf(part.block)
		switch {
		case link == "":
		case !part.tool:
			fromUser = append(fromUser, link)
		case a.media.placeOf(part.block) != mediaLeftOut:
			fromTools = append(fromTools, link)
		}
	}
	a.tries.links.loadForUser(a.ctx, fromUser)
	a.tries.links.loadForTools(a.ctx, fromTools)
}

func chatParts(messages []bfschemas.ChatMessage) (parts []linkedPart) {
	for i := range messages {
		role := messages[i].Role
		if messages[i].Content == nil || role == bfschemas.ChatMessageRoleAssistant {
			continue
		}
		for j := range messages[i].Content.ContentBlocks {
			parts = append(parts, linkedPart{&messages[i].Content.ContentBlocks[j], role == bfschemas.ChatMessageRoleTool})
		}
	}
	return parts
}

func responsesParts(items []bfschemas.ResponsesMessage) (parts []linkedPart) {
	add := func(blocks []bfschemas.ResponsesMessageContentBlock, tool bool) {
		for i := range blocks {
			if block := asChatAttachment(&blocks[i]); block != nil {
				parts = append(parts, linkedPart{block, tool})
			}
		}
	}
	for i := range items {
		if items[i].ResponsesToolMessage != nil && items[i].Output != nil {
			add(items[i].Output.ResponsesFunctionToolCallOutputBlocks, true)
		} else if items[i].Content != nil {
			add(items[i].Content.ContentBlocks, false)
		}
	}
	return parts
}
