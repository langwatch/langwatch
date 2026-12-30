package providers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// converseImage reads an image the way bifrost's own Bedrock path does:
// Converse takes inline bytes only, so a remote URL is fetched first, by
// bifrost's helper that refuses private addresses.
func converseImage(ctx context.Context, rawURL string) (*brtypes.ImageBlock, error) {
	data, mediaType, err := imageBytes(ctx, strings.TrimSpace(rawURL))
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, errors.New("it is empty")
	}
	format, err := converseImageFormat(data, mediaType)
	if err != nil {
		return nil, err
	}
	return &brtypes.ImageBlock{Format: format, Source: &brtypes.ImageSourceMemberBytes{Value: data}}, nil
}

func imageBytes(ctx context.Context, rawURL string) (data []byte, mediaType string, err error) {
	if !strings.HasPrefix(rawURL, "data:") {
		// Bare base64 comes back as a data URL.
		if rawURL, err = bfschemas.SanitizeImageURL(rawURL); err != nil {
			return nil, "", err
		}
	}
	if strings.HasPrefix(rawURL, "data:") {
		return readDataURL(rawURL)
	}
	return loadLink(ctx, rawURL)
}

// loadLink returns what a link holds. Bifrost's helper refuses private addresses.
func loadLink(ctx context.Context, link string) (data []byte, mediaType string, err error) {
	mediaType, encoded, err := bfproviderutils.FetchAndEncodeURL(ctx, link)
	if err != nil {
		return nil, "", err
	}
	data, err = decodeBase64(encoded)
	return data, mediaType, err
}

// converseImageFormat trusts the bytes over the stated type: storage often
// serves an image as octet-stream, and Bedrock refuses a type that is wrong.
func converseImageFormat(data []byte, stated string) (brtypes.ImageFormat, error) {
	for _, mediaType := range []string{http.DetectContentType(data), bareMediaType(stated)} {
		switch mediaType {
		case "image/png":
			return brtypes.ImageFormatPng, nil
		case "image/gif":
			return brtypes.ImageFormatGif, nil
		case "image/webp":
			return brtypes.ImageFormatWebp, nil
		case "image/jpeg", "image/jpg":
			return brtypes.ImageFormatJpeg, nil
		}
	}
	return "", fmt.Errorf("unsupported image type %q, send png, jpeg, gif or webp", stated)
}
