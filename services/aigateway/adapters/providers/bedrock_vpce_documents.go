package providers

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"mime"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// converseDocumentFormats maps the types a file can state, a media type or a
// file name extension, onto the formats Converse reads.
var converseDocumentFormats = map[string]brtypes.DocumentFormat{
	"application/pdf":    brtypes.DocumentFormatPdf,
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

// plainTextFormats are the formats a file may carry as the text itself.
var plainTextFormats = []brtypes.DocumentFormat{
	brtypes.DocumentFormatTxt, brtypes.DocumentFormatMd, brtypes.DocumentFormatHtml, brtypes.DocumentFormatCsv,
}

// converseDocument reads a file part. Converse takes inline bytes only, so a
// remote file is fetched first, by bifrost's helper that refuses private
// addresses, and a file id has no bytes to send.
func converseDocument(ctx context.Context, file *bfschemas.ChatInputFile) (*brtypes.DocumentBlock, error) {
	data, mediaType, err := fileBytes(ctx, file)
	if err != nil {
		return nil, err
	}
	filename := aws.ToString(file.Filename)
	if filename == "" {
		filename = urlFilename(aws.ToString(file.FileURL))
	}
	extension := path.Ext(filename)
	format, err := converseDocumentFormat(mediaType, aws.ToString(file.FileType), extension, path.Ext(urlFilename(aws.ToString(file.FileURL))))
	switch {
	case err == nil:
	case bytes.Contains(data[:min(len(data), 1024)], []byte("%PDF-")):
		format = brtypes.DocumentFormatPdf
	case isReadableText(data):
		format = brtypes.DocumentFormatTxt // source code, JSON, a log
	default:
		return nil, err
	}
	if _, known := formatOf(extension); known {
		filename = strings.TrimSuffix(filename, extension)
	}
	return &brtypes.DocumentBlock{
		Name:   aws.String(converseDocumentName(filename)),
		Format: format,
		Source: &brtypes.DocumentSourceMemberBytes{Value: data},
	}, nil
}

// fileBytes is what a file part holds, with the media type its data URL or its
// server states.
func fileBytes(ctx context.Context, file *bfschemas.ChatInputFile) (data []byte, mediaType string, err error) {
	given := aws.ToString(file.FileData)
	switch {
	case strings.HasPrefix(given, "data:"):
		data, mediaType, err = readDataURL(given)
	case given != "":
		data, err = bareFileData(given, aws.ToString(file.FileType), path.Ext(aws.ToString(file.Filename)))
	case aws.ToString(file.FileURL) != "":
		data, mediaType, err = loadLink(ctx, *file.FileURL)
	default:
		return nil, "", errors.New("it has no file_data; Bedrock cannot open a file_id")
	}
	if err == nil && len(data) == 0 {
		err = errors.New("it is empty")
	}
	return data, mediaType, err
}

// bareFileData reads file data without a data URL. A binary type is base64. A
// text type carries the text itself, or base64 of a readable text. A file of
// no known type is base64 too, unless it can only be a text.
func bareFileData(given string, stated ...string) ([]byte, error) {
	format, unknown := converseDocumentFormat(stated...)
	isText := slices.Contains(plainTextFormats, format)
	if (isText || unknown != nil) && !isShortWord(given) {
		if text, err := base64.StdEncoding.DecodeString(given); err == nil && isReadableText(text) {
			return text, nil
		}
	}
	if isText || unknown != nil && isOnlyText(given) {
		return []byte(given), nil
	}
	return decodeBase64(given)
}

// isShortWord is true for data such as "file" or "1547", which is valid base64
// by chance: only its padding would show that it was encoded.
func isShortWord(given string) bool {
	const encoded = 16
	return len(given) < encoded && !strings.HasSuffix(strings.TrimRight(given, "\r\n"), "=")
}

// isOnlyText is true for a word, too short for a file, and for what holds
// other characters than base64.
func isOnlyText(given string) bool {
	const word = 32
	return len(given) < word || strings.ContainsFunc(given, func(r rune) bool {
		return !strings.ContainsRune("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_=\r\n", r)
	})
}

func isReadableText(data []byte) bool {
	return utf8.Valid(data) && !bytes.ContainsFunc(data, func(r rune) bool {
		return r < ' ' && !strings.ContainsRune("\t\n\r\f", r) || r == 0x7f
	})
}

// readDataURL splits a data URL at its first comma. The media type may carry
// parameters such as a charset or a name.
func readDataURL(dataURL string) (data []byte, mediaType string, err error) {
	header, payload, found := strings.Cut(strings.TrimPrefix(dataURL, "data:"), ",")
	if !found {
		return nil, "", errors.New("its data URL has no comma before the data")
	}
	mediaType, isBase64 := strings.CutSuffix(strings.TrimSpace(header), ";base64")
	mediaType = bareMediaType(mediaType)
	if isBase64 {
		data, err = decodeBase64(payload)
		return data, mediaType, err
	}
	text, err := url.PathUnescape(payload)
	if err != nil {
		return nil, "", fmt.Errorf("its data URL is neither base64 nor URL-encoded text: %w", err)
	}
	return []byte(text), mediaType, nil
}

// decodeBase64 takes the standard and the URL alphabet, with or without
// padding and line breaks.
func decodeBase64(encoded string) ([]byte, error) {
	compact := strings.TrimRight(strings.Join(strings.Fields(encoded), ""), "=")
	alphabet := base64.RawStdEncoding
	if strings.ContainsAny(compact, "-_") {
		alphabet = base64.RawURLEncoding
	}
	data, err := alphabet.DecodeString(compact)
	if err != nil {
		return nil, fmt.Errorf("invalid base64: %w", err)
	}
	return data, nil
}

// urlFilename is the last path segment of a URL, "" when it has none.
func urlFilename(rawURL string) string {
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Path == "" || strings.HasSuffix(parsed.Path, "/") {
		return ""
	}
	return path.Base(parsed.Path)
}

// converseDocumentFormat takes the first of the stated types Converse reads.
func converseDocumentFormat(stated ...string) (brtypes.DocumentFormat, error) {
	for _, kind := range stated {
		if format, ok := formatOf(kind); ok {
			return format, nil
		}
	}
	named := slices.DeleteFunc(stated, func(kind string) bool { return kind == "" })
	return "", fmt.Errorf("unsupported file type %q, send pdf, txt, md, html, csv, doc, docx, xls or xlsx", strings.Join(slices.Compact(named), " "))
}

// formatOf reads one stated type. Any other text type is sent as plain text,
// and a variant of a known one, such as a Word template, as that one.
func formatOf(kind string) (brtypes.DocumentFormat, bool) {
	kind = strings.TrimPrefix(bareMediaType(kind), ".")
	if format, ok := converseDocumentFormats[kind]; ok {
		return format, true
	}
	switch {
	case strings.Contains(kind, "wordprocessingml"):
		return brtypes.DocumentFormatDocx, true
	case strings.Contains(kind, "spreadsheetml"):
		return brtypes.DocumentFormatXlsx, true
	case strings.Contains(kind, "pdf"):
		return brtypes.DocumentFormatPdf, true
	}
	return brtypes.DocumentFormatTxt, strings.HasPrefix(kind, "text/")
}

// bareMediaType is a media type in lower case without its parameters.
func bareMediaType(mediaType string) string {
	bare, _, _ := strings.Cut(mediaType, ";")
	if parsed, _, err := mime.ParseMediaType(bare); err == nil {
		return parsed
	}
	return strings.ToLower(strings.TrimSpace(bare))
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

// documentNames holds the names one request has used. Bedrock refuses a
// request that carries the same document name twice, in any of its messages.
type documentNames map[string]bool

// claim returns the name, numbered when the request already has it. Names are
// claimed in message order, so a longer conversation keeps the earlier ones.
func (n documentNames) claim(name string) string {
	unique := name
	for i := 2; n[unique]; i++ {
		suffix := fmt.Sprintf("-%d", i)
		unique = strings.TrimSpace(name[:min(len(name), maxDocumentName-len(suffix))]) + suffix
	}
	n[unique] = true
	return unique
}
