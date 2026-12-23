package providers

import (
	"context"
	"encoding/base64"
	"fmt"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// converseImage reads an image the way bifrost's own Bedrock path does:
// Converse takes inline bytes only, so a remote URL is fetched first, by
// bifrost's helper that refuses private addresses.
func converseImage(ctx context.Context, rawURL string) (*brtypes.ImageBlock, error) {
	url, err := bfschemas.SanitizeImageURL(rawURL)
	if err != nil {
		return nil, err
	}
	info := bfschemas.ExtractURLTypeInfo(url)
	mediaType, encoded := aws.ToString(info.MediaType), aws.ToString(info.DataURLWithoutPrefix)
	if info.Type != bfschemas.ImageContentTypeBase64 || encoded == "" {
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
	switch bareMediaType(mediaType) {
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
