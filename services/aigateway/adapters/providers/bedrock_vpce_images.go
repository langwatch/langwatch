package providers

import (
	"context"
	"encoding/base64"
	"fmt"
	"mime"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// userContentBlocks maps a user message's text and images onto Converse
// content blocks in the order they were sent, each marked part followed by
// its cache point.
func userContentBlocks(ctx context.Context, m bfschemas.ChatMessage, policy converseCache) ([]brtypes.ContentBlock, error) {
	if m.Content == nil || m.Content.ContentStr != nil {
		return textContentBlocks(m, policy), nil
	}
	var blocks []brtypes.ContentBlock
	for i := range m.Content.ContentBlocks {
		part := &m.Content.ContentBlocks[i]
		block, err := userContentBlock(ctx, part)
		if err != nil {
			return nil, err
		}
		if block == nil {
			continue
		}
		blocks = append(blocks, block)
		if point := bedrockCachePoint(part.CacheControl, policy); point != nil {
			blocks = append(blocks, &brtypes.ContentBlockMemberCachePoint{Value: *point})
		}
	}
	return blocks, nil
}

// userContentBlock is one text or image part as a Converse block, nil for an
// empty text or a part this lane does not carry.
func userContentBlock(ctx context.Context, part *bfschemas.ChatContentBlock) (brtypes.ContentBlock, error) {
	if part.Type == bfschemas.ChatContentBlockTypeText && part.Text != nil && *part.Text != "" {
		return &brtypes.ContentBlockMemberText{Value: *part.Text}, nil
	}
	if part.Type != bfschemas.ChatContentBlockTypeImage || part.ImageURLStruct == nil {
		return nil, nil
	}
	image, err := converseImage(ctx, part.ImageURLStruct.URL)
	if err != nil {
		return nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"message": "image could not be read: " + err.Error()})
	}
	return &brtypes.ContentBlockMemberImage{Value: *image}, nil
}

// converseImage reads an image the way bifrost's own Bedrock path does:
// Converse takes inline bytes only, so a remote URL is fetched first, by
// bifrost's helper that refuses private addresses.
func converseImage(ctx context.Context, rawURL string) (*brtypes.ImageBlock, error) {
	url, err := bfschemas.SanitizeImageURL(rawURL)
	if err != nil {
		return nil, err
	}
	info := bfschemas.ExtractURLTypeInfo(url)
	var mediaType, encoded string
	if info.MediaType != nil {
		mediaType = *info.MediaType
	}
	if info.Type == bfschemas.ImageContentTypeBase64 && info.DataURLWithoutPrefix != nil {
		encoded = *info.DataURLWithoutPrefix
	} else {
		fetchedType, fetched, err := bfproviderutils.FetchAndEncodeURL(ctx, url)
		if err != nil {
			return nil, err
		}
		encoded = fetched
		if fetchedType != "" {
			mediaType = fetchedType
		}
	}
	format, err := converseImageFormat(mediaType)
	if err != nil {
		return nil, err
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("invalid base64: %w", err)
	}
	return &brtypes.ImageBlock{Format: format, Source: &brtypes.ImageSourceMemberBytes{Value: data}}, nil
}

func converseImageFormat(mediaType string) (brtypes.ImageFormat, error) {
	if parsed, _, err := mime.ParseMediaType(mediaType); err == nil {
		mediaType = parsed
	}
	switch mediaType {
	case "image/png":
		return brtypes.ImageFormatPng, nil
	case "image/gif":
		return brtypes.ImageFormatGif, nil
	case "image/webp":
		return brtypes.ImageFormatWebp, nil
	case "image/jpeg", "image/jpg":
		return brtypes.ImageFormatJpeg, nil
	default:
		return "", fmt.Errorf("unsupported image type %q, send png, jpeg, gif or webp", mediaType)
	}
}
