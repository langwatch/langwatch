package providers

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
)

// mistralContentPart is a content part as Mistral's chat API spells it.
type mistralContentPart struct {
	Type         string  `json:"type"`
	Text         *string `json:"text,omitempty"`
	ImageURL     any     `json:"image_url,omitempty"`
	DocumentURL  string  `json:"document_url,omitempty"`
	DocumentName string  `json:"document_name,omitempty"`
	FileID       string  `json:"file_id,omitempty"`
	InputAudio   string  `json:"input_audio,omitempty"`
}

// mistralPart returns one content part in Mistral's schema: sent as it is when
// it already fits, converted when Mistral has a part for it, else refused.
func mistralPart(ctx context.Context, sent, given gjson.Result) (string, error) {
	var part mistralContentPart
	var err error
	switch given.Get("type").String() {
	case "text", "input_text", "output_text":
		part = mistralText(given.Get("text").String())
	case "refusal":
		part = mistralText(given.Get("refusal").String())
	case "image_url":
		part, err = mistralImage(given.Get("image_url"))
	case "input_audio":
		part, err = mistralAudio(given.Get("input_audio"))
	case "file":
		part, err = mistralFile(ctx, given)
	case "document":
		part, err = mistralAnthropicDocument(ctx, given)
	case "document_url":
		part, err = mistralDocument(given.Get("document_url").String(), given.Get("document_name").String())
	default:
		return given.Raw, nil
	}
	if err != nil {
		return "", mistralBadRequest(ctx, err.Error())
	}
	raw, err := sonic.MarshalString(part)
	if err != nil {
		return "", mistralBadRequest(ctx, err.Error())
	}
	if raw == sent.Raw || sameJSON([]byte(raw), []byte(sent.Raw)) {
		return sent.Raw, nil
	}
	return raw, nil
}

func mistralText(text string) mistralContentPart {
	return mistralContentPart{Type: "text", Text: &text}
}

// mistralImage keeps the detail levels Mistral knows. OpenAI's "original" is
// the full resolution, so it becomes the highest one.
func mistralImage(image gjson.Result) (mistralContentPart, error) {
	if image.Type == gjson.String && image.String() != "" {
		return mistralContentPart{Type: "image_url", ImageURL: image.String()}, nil
	}
	link := image.Get("url").String()
	if link == "" {
		return mistralContentPart{}, errors.New("the image has no url")
	}
	sent := &bfschemas.ChatInputImage{URL: link}
	if detail := image.Get("detail").String(); detail != "" {
		if !slices.Contains([]string{"low", "auto", "high"}, detail) {
			detail = "high"
		}
		sent.Detail = &detail
	}
	return mistralContentPart{Type: "image_url", ImageURL: sent}, nil
}

// mistralAudio is the audio's base64 on its own: Mistral reads the format from
// the data.
func mistralAudio(audio gjson.Result) (mistralContentPart, error) {
	data := audio.Get("data").String()
	if audio.Type == gjson.String {
		data = audio.String()
	}
	if data == "" {
		return mistralContentPart{}, errors.New("the audio part has no data")
	}
	return mistralContentPart{Type: "input_audio", InputAudio: data}, nil
}

func mistralDocument(link, name string) (mistralContentPart, error) {
	if link == "" {
		return mistralContentPart{}, errors.New("the document_url part has no document_url")
	}
	return mistralContentPart{Type: "document_url", DocumentURL: link, DocumentName: name}, nil
}

// mistralFileID is the id of a file uploaded to Mistral.
var mistralFileID = regexp.MustCompile("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")

// mistralFile converts OpenAI's file part: the data or URL becomes a document,
// or an image when it holds one.
func mistralFile(ctx context.Context, part gjson.Result) (mistralContentPart, error) {
	if id := part.Get("file_id").String(); id != "" {
		return mistralUploadedFile(id)
	}
	var file bfschemas.ChatInputFile
	if stated := part.Get("file"); stated.IsObject() {
		if err := sonic.UnmarshalString(stated.Raw, &file); err != nil {
			return mistralContentPart{}, errors.New("a file part could not be read, its fields must be strings")
		}
	}
	return mistralInputFile(ctx, &file)
}

// mistralAnthropicDocument converts Anthropic's document part, which bifrost
// takes on chat as a file.
func mistralAnthropicDocument(ctx context.Context, part gjson.Result) (mistralContentPart, error) {
	var block bfschemas.ChatContentBlock
	if err := sonic.UnmarshalString(part.Raw, &block); err != nil || block.File == nil {
		return mistralContentPart{}, errors.New("the document part could not be read, send its source as base64, text, url or file")
	}
	file := *block.File
	if title := part.Get("title").String(); title != "" {
		file.Filename = &title
	}
	if link := statedDataURL(part.Get("source")); link != "" {
		data, mediaType, err := fileBytes(ctx, &bfschemas.ChatInputFile{FileData: &link})
		if err != nil {
			return mistralContentPart{}, fmt.Errorf("a file could not be read: %w", err)
		}
		file.FileData = aws.String("data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(data))
	}
	return mistralInputFile(ctx, &file)
}

func mistralInputFile(ctx context.Context, file *bfschemas.ChatInputFile) (mistralContentPart, error) {
	name, link := aws.ToString(file.Filename), aws.ToString(file.FileURL)
	switch {
	case aws.ToString(file.FileData) != "":
		return mistralFileData(ctx, file)
	case strings.HasPrefix(link, "data:"):
		return mistralFileData(ctx, &bfschemas.ChatInputFile{FileData: &link, Filename: &name, FileType: file.FileType})
	case link != "":
		mediaType := documentMediaType([]string{aws.ToString(file.FileType)}, name, urlFilename(link))
		return mistralDocumentOrImage(mediaType, link, name)
	case aws.ToString(file.FileID) != "":
		return mistralUploadedFile(*file.FileID)
	}
	return mistralContentPart{}, errors.New("a file has no file_data, file_url or file_id")
}

func mistralUploadedFile(id string) (mistralContentPart, error) {
	if !mistralFileID.MatchString(id) {
		return mistralContentPart{}, errors.New("a file_id does not name a file uploaded to Mistral, send the file as file_data or file_url")
	}
	return mistralContentPart{Type: "file", FileID: id}, nil
}

// mistralFileData sends the file's data as a base64 data URL with its media
// type, which the caller may have left out.
func mistralFileData(ctx context.Context, file *bfschemas.ChatInputFile) (mistralContentPart, error) {
	given, name := *file.FileData, aws.ToString(file.Filename)
	header, payload, _ := strings.Cut(given, ",")
	stated, inBase64 := strings.CutSuffix(strings.TrimPrefix(header, "data:"), ";base64")
	if strings.HasPrefix(given, "data:") && inBase64 && strings.TrimSpace(payload) != "" {
		if mediaType := documentMediaType([]string{stated}, name); mediaType != "" {
			return mistralDocumentOrImage(mediaType, "data:"+mediaType+";base64,"+payload, name)
		}
	}
	data, stated, err := fileBytes(ctx, file)
	if err != nil {
		return mistralContentPart{}, fmt.Errorf("a file could not be read: %w", err)
	}
	mediaType := documentMediaType([]string{stated, aws.ToString(file.FileType)}, name)
	if strings.HasPrefix(mediaType, "text/") {
		data = decodedText(given, data)
	}
	if mediaType == "" {
		mediaType = sniffedMediaType(data)
	}
	return mistralDocumentOrImage(mediaType, "data:"+mediaType+";base64,"+base64.StdEncoding.EncodeToString(data), name)
}

// decodedText is the text a short base64 stands for, which fileBytes takes for
// a word. A word that is base64 by chance, such as "1547", does not decode to
// plain ASCII and stays as it was read.
func decodedText(given string, read []byte) []byte {
	text, err := base64.StdEncoding.DecodeString(given)
	isASCII := !slices.ContainsFunc(text, func(b byte) bool { return b >= utf8.RuneSelf })
	if err == nil && len(text) > 0 && isASCII && isReadableText(text) {
		return text
	}
	return read
}

// mistralDocumentOrImage picks the part by media type. Mistral takes a document
// in a data URL only under an application or text type. A link of no known type
// is a document.
func mistralDocumentOrImage(mediaType, link, name string) (mistralContentPart, error) {
	family, _, _ := strings.Cut(mediaType, "/")
	switch {
	case family == "image":
		return mistralContentPart{Type: "image_url", ImageURL: &bfschemas.ChatInputImage{URL: link}}, nil
	case family == "audio":
		return mistralContentPart{}, errors.New("a file holds audio, send it to Mistral as an input_audio part")
	case mediaType == unknownMediaType, !slices.Contains([]string{"", "application", "text"}, family):
		return mistralContentPart{}, fmt.Errorf("a file of type %s cannot be read by Mistral, send a document or an image", mediaType)
	}
	return mistralDocument(link, name)
}

const unknownMediaType = "application/octet-stream"

// unknownMediaTypes say nothing about the file. The second is Amazon S3's default.
var unknownMediaTypes = []string{unknownMediaType, "binary/octet-stream"}

// mediaTypeOfExtension covers the documents and images Mistral reads, and the
// video and audio files it refuses. Go's own table depends on the machine.
var mediaTypeOfExtension = map[string]string{
	"pdf": "application/pdf", "txt": "text/plain", "md": "text/markdown", "html": "text/html", "csv": "text/csv",
	"json": "application/json", "xml": "application/xml", "rtf": "application/rtf", "epub": "application/epub+zip",
	"doc": "application/msword", "xls": "application/vnd.ms-excel", "ppt": "application/vnd.ms-powerpoint",
	"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	"xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	"pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	"odt":  "application/vnd.oasis.opendocument.text",
	"png":  "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
	"mp4": "video/mp4", "mov": "video/quicktime", "avi": "video/x-msvideo", "mkv": "video/x-matroska", "webm": "video/webm", "mpeg": "video/mpeg", "mpg": "video/mpeg",
	"mp3": "audio/mpeg", "wav": "audio/wav", "m4a": "audio/mp4", "flac": "audio/flac", "ogg": "audio/ogg", "aac": "audio/aac",
}

// documentMediaType is the first type the caller states, as a media type or a
// bare format such as "pdf", else the type of the first filename with a known
// extension, else "". A filename may hold a slash, so it is never a media type.
func documentMediaType(stated []string, filenames ...string) string {
	for _, kind := range stated {
		bare := bareMediaType(kind)
		if strings.Contains(bare, "/") && !slices.Contains(unknownMediaTypes, bare) {
			return bare
		}
		if known, ok := mediaTypeOfExtension[bare]; ok {
			return known
		}
	}
	for _, filename := range filenames {
		extension := strings.TrimPrefix(path.Ext(strings.TrimSpace(filename)), ".")
		if known, ok := mediaTypeOfExtension[strings.ToLower(extension)]; ok {
			return known
		}
	}
	return ""
}

func sniffedMediaType(data []byte) string {
	if bytes.Contains(data[:min(len(data), 1024)], []byte("%PDF-")) {
		return "application/pdf"
	}
	return bareMediaType(http.DetectContentType(data))
}
