package providers

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// The LangWatch-to-LangWatch SSE leg: the iterator that forwards the far
// gateway's frames verbatim while skimming usage off whichever frame carries
// it, so the install's own accounting has the numbers without parsing the
// stream twice.

// langWatchStreamIterator emits one SSE frame per chunk (`rawFraming`
// semantics), the same contract the codex and passthrough iterators use.
type langWatchStreamIterator struct {
	body    io.ReadCloser
	reader  *bufio.Reader
	current []byte
	usage   domain.Usage
	err     error
	done    bool
	// finished marks that the dialect's final frame arrived (stream_end.go).
	finished bool
	// chat judges the far gateway's chat stream by its finish reason, as the
	// far gateway writes `[DONE]` after a cut too (httpapi writeSSE).
	chat bool
}

// cutDone reports a chat `[DONE]` that came before any finish reason: it is
// dropped, so a client that stops at `[DONE]` still reads the error.
func (it *langWatchStreamIterator) cutDone(frame []byte) bool {
	if !it.chat || it.finished {
		return false
	}
	events := sseEventData(frame)
	return len(events) == 1 && bytes.Equal(events[0], sseDone)
}

// ends reports whether frame holds the final event of the far stream.
func (it *langWatchStreamIterator) ends(frame []byte) bool {
	if it.chat {
		return sseChatEnds(frame)
	}
	return sseEnds(frame)
}

func (it *langWatchStreamIterator) Next(ctx context.Context) bool {
	if it.done {
		return false
	}
	if err := ctx.Err(); err != nil {
		it.err = err
		it.close()
		return false
	}

	frame, err := it.readFrame()
	for err == nil && it.cutDone(frame) {
		frame, err = it.readFrame()
	}
	if err != nil && !it.finished && !it.ends(frame) {
		frame = cutTail(frame)
	}
	if len(frame) > 0 {
		it.emit(frame)
	}
	if err != nil {
		// The final frame may end at EOF without a trailing blank line, so
		// what was read is still emitted; anything else is a real read error.
		it.err = err
		if errors.Is(err, io.EOF) {
			it.err = endedEarly(ctx, it.finished)
		}
		it.close()
	}
	return len(frame) > 0
}

// readFrame reads one SSE frame: the lines up to the blank line that
// terminates it, or whatever arrived before the stream ended.
func (it *langWatchStreamIterator) readFrame() ([]byte, error) {
	var frame bytes.Buffer
	for {
		line, err := it.reader.ReadBytes('\n')
		frame.Write(line)
		if err != nil {
			return frame.Bytes(), err
		}
		if len(bytes.TrimRight(line, "\r\n")) == 0 && frame.Len() > len(line) {
			return frame.Bytes(), nil
		}
	}
}

func (it *langWatchStreamIterator) emit(frame []byte) {
	it.current = frame
	it.finished = it.finished || it.ends(frame)
	if usage, ok := parseLangWatchStreamUsage(frame); ok {
		it.usage = usage
	}
}

func (it *langWatchStreamIterator) close() {
	if !it.done {
		it.done = true
		_ = it.body.Close()
	}
}

// Close releases the upstream body; safe at any point, and what the writer
// calls when the install's caller disconnects mid-stream.
func (it *langWatchStreamIterator) Close() error {
	it.close()
	return nil
}

func (it *langWatchStreamIterator) Chunk() []byte       { return it.current }
func (it *langWatchStreamIterator) Usage() domain.Usage { return it.usage }
func (it *langWatchStreamIterator) Err() error          { return it.err }

// RawFraming marks chunks as pre-framed SSE bytes for the HTTP writer.
func (it *langWatchStreamIterator) RawFraming() bool { return true }

// parseLangWatchStreamUsage reads token usage from one SSE frame. Both the
// chat-completions dialect (a trailing chunk carrying `usage`) and the
// Responses dialect (`response.usage` on the completed event) are read, since
// the far gateway serves the request type the caller asked for.
func parseLangWatchStreamUsage(frame []byte) (domain.Usage, bool) {
	payload, ok := codexFrameData(frame)
	if !ok {
		return domain.Usage{}, false
	}
	for _, path := range []string{"response.usage", "usage"} {
		if usage := gjson.GetBytes(payload, path); usage.Exists() {
			return openAIUsage(usage), true
		}
	}
	return domain.Usage{}, false
}
