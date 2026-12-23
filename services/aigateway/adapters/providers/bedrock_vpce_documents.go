package providers

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"mime"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// converseDocumentFormats maps the types a file can state, a media type or a
// file name extension, onto the formats Converse reads.
var converseDocumentFormats = map[string]brtypes.DocumentFormat{
	"application/pdf":    brtypes.DocumentFormatPdf,
	"text/plain":         brtypes.DocumentFormatTxt,
	"text/markdown":      brtypes.DocumentFormatMd,
	"text/html":          brtypes.DocumentFormatHtml,
	"text/csv":           brtypes.DocumentFormatCsv,
	"application/msword": brtypes.DocumentFormatDoc,
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": brtypes.DocumentFormatDocx,
	"application/vnd.ms-excel": brtypes.DocumentFormatXls,
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": brtypes.DocumentFormatXlsx,
	"pdf": brtypes.DocumentFormatPdf, "txt": brtypes.DocumentFormatTxt, "md": brtypes.DocumentFormatMd,
	"html": brtypes.DocumentFormatHtml, "csv": brtypes.DocumentFormatCsv, "doc": brtypes.DocumentFormatDoc,
	"docx": brtypes.DocumentFormatDocx, "xls": brtypes.DocumentFormatXls, "xlsx": brtypes.DocumentFormatXlsx,
}

// plainTextFormats are the formats a file with a stated type may carry as the
// text itself, the way an Anthropic text document arrives.
var plainTextFormats = []brtypes.DocumentFormat{
	brtypes.DocumentFormatTxt, brtypes.DocumentFormatMd, brtypes.DocumentFormatHtml, brtypes.DocumentFormatCsv,
}

// converseDocument reads a file part. Converse takes inline bytes only, so a
// remote file is fetched first, by bifrost's helper that refuses private
// addresses, and a file id has no bytes to send.
func converseDocument(ctx context.Context, file *bfschemas.ChatInputFile) (*brtypes.DocumentBlock, error) {
	mediaType, encoded := splitDataURL(aws.ToString(file.FileData))
	if url := aws.ToString(file.FileURL); encoded == "" && url != "" {
		var err error
		if mediaType, encoded, err = bfproviderutils.FetchAndEncodeURL(ctx, url); err != nil {
			return nil, err
		}
	}
	if encoded == "" {
		return nil, errors.New("it has no file_data; Bedrock cannot open a file_id")
	}
	filename := aws.ToString(file.Filename)
	extension := path.Ext(filename)
	format, err := converseDocumentFormat(mediaType, aws.ToString(file.FileType), extension)
	if err != nil {
		return nil, err
	}
	data := []byte(encoded)
	if mediaType != "" || file.FileType == nil || !slices.Contains(plainTextFormats, format) {
		if data, err = base64.StdEncoding.DecodeString(encoded); err != nil {
			return nil, fmt.Errorf("invalid base64: %w", err)
		}
	}
	return &brtypes.DocumentBlock{
		Name:   aws.String(converseDocumentName(strings.TrimSuffix(filename, extension))),
		Format: format,
		Source: &brtypes.DocumentSourceMemberBytes{Value: data},
	}, nil
}

// splitDataURL separates a data URL into its media type and base64 payload.
// Bare base64 comes back without a type.
func splitDataURL(data string) (mediaType, encoded string) {
	if !strings.HasPrefix(data, "data:") {
		return "", data
	}
	info := bfschemas.ExtractURLTypeInfo(data)
	return aws.ToString(info.MediaType), aws.ToString(info.DataURLWithoutPrefix)
}

// converseDocumentFormat takes the first of the stated types Converse reads.
func converseDocumentFormat(stated ...string) (brtypes.DocumentFormat, error) {
	for _, kind := range stated {
		if format, ok := converseDocumentFormats[strings.TrimPrefix(bareMediaType(kind), ".")]; ok {
			return format, nil
		}
	}
	return "", fmt.Errorf("unsupported file type %q, send pdf, txt, md, html, csv, doc, docx, xls or xlsx", strings.TrimSpace(strings.Join(stated, " ")))
}

// bareMediaType is a media type in lower case without its parameters.
func bareMediaType(mediaType string) string {
	if parsed, _, err := mime.ParseMediaType(mediaType); err == nil {
		return parsed
	}
	return strings.ToLower(mediaType)
}

// maxDocumentName is the longest name Converse takes.
const maxDocumentName = 200

// Converse names take letters, digits, single spaces, hyphens, parentheses
// and square brackets.
var documentNameGaps = regexp.MustCompile(`[^a-zA-Z0-9()\[\]-]+`)

func converseDocumentName(name string) string {
	name = strings.TrimSpace(documentNameGaps.ReplaceAllString(name, " "))
	name = strings.TrimSpace(name[:min(len(name), maxDocumentName)])
	if name == "" {
		return "document"
	}
	return name
}
