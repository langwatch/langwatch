package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// heldStreamBeatInterval is the longest wait between keep-alives once a held
// stream's headers are out: many clients and proxies drop one idle for 30 seconds.
const heldStreamBeatInterval = 15 * time.Second

// streamFormat is what one route's clients read while an answer is held, and
// after an error.
type streamFormat struct {
	// beat must be skipped by every client of the route.
	beat []byte
	// failure is an error sent after the headers, as the route's clients read one.
	failure func(err error) []byte
	// end closes a stream that was refused.
	end []byte
	// relay sends the answer when the route has its own way, else nil.
	relay func(ctx context.Context, w http.ResponseWriter, result *app.StreamResult)
}

func (f streamFormat) write(ctx context.Context, w http.ResponseWriter, result *app.StreamResult) {
	if f.relay != nil {
		f.relay(ctx, w, result)
		return
	}
	setMetaHeaders(w, result.Meta)
	f.writeSSE(ctx, w, result.Iterator)
}

// An SSE comment on its own line, with no blank line after it: some clients
// read a blank line as an event with no data and fail to parse it.
var sseKeepAlive = []byte(": keep-alive\n")

var (
	openAIStream     = streamFormat{beat: sseKeepAlive, failure: errorEvent, end: sseDone}
	anthropicStream  = streamFormat{beat: sseKeepAlive, failure: errorEvent}
	transcriptStream = streamFormat{beat: sseKeepAlive, failure: errorEvent, relay: writeAudioStream}
	// Google's clients refuse a line that is not data, and skip blank ones.
	geminiStream = streamFormat{beat: []byte("\n"), failure: googleError}
)

func errorEvent(err error) []byte {
	return slices.Concat(sseErrorPrefix, streamErrorFrame(err), sseDoubleNL)
}

// googleError is an error the way Google sends one inside a stream: its JSON
// on a line of its own, outside the SSE framing. Its clients raise an error on
// that, and read an error event as an empty answer.
func googleError(err error) []byte {
	frame := streamErrorFrame(err)
	status := herr.HTTPStatus(err)
	var upstream *domain.UpstreamError
	if errors.As(err, &upstream) {
		status = upstream.StatusCode
	}
	var own bytes.Buffer
	if gjson.GetBytes(frame, "error.code").Type == gjson.Number && json.Compact(&own, frame) == nil {
		own.WriteByte('\n')
		return own.Bytes()
	}
	line, _ := json.Marshal(map[string]any{"error": map[string]any{
		"code": status, "message": gjson.GetBytes(frame, "error.message").String(),
		"status": gjson.GetBytes(frame, "error.type").String(),
	}})
	return append(line, '\n')
}

// streamRoute is one streaming call and how its route frames what the gateway adds.
type streamRoute struct {
	deps   RouterDeps
	bundle *domain.Bundle
	format streamFormat
	open   func() (*app.StreamResult, error)
}

// publicError is err when its text is meant for the caller, else a plain
// internal error, as writeError answers.
func publicError(ctx context.Context, err error) error {
	var upstream *domain.UpstreamError
	var handled herr.E
	if errors.As(err, &upstream) || errors.As(err, &handled) {
		return err
	}
	return herr.New(ctx, domain.ErrInternal, nil)
}

// serveStream sends a streamed answer. One held for a guardrail (ADR-295) opens
// only after the check: a wait within the heartbeat interval still answers with
// the real status, and a longer one commits a 200 and keeps the connection
// alive, so a refusal after that is the stream's error event.
func serveStream(w http.ResponseWriter, r *http.Request, route streamRoute) {
	ctx, deps := r.Context(), route.deps
	if !route.bundle.Config.Guardrails.HoldsStream() {
		result, err := route.open()
		if err != nil {
			writeError(deps.Logger, w, ctx, err)
			return
		}
		route.format.write(ctx, w, result)
		return
	}

	every := heldStreamBeatInterval
	if deps.HeartbeatInterval > 0 {
		every = min(every, deps.HeartbeatInterval)
	}
	w.Header().Set("Cache-Control", "no-cache")
	result, hw, err := beatUntilDone(ctx, w, waiting[*app.StreamResult]{
		first: deps.HeartbeatInterval, every: every,
		beat: route.format.beat, contentType: "text/event-stream",
		dispatch: route.open,
	})
	switch {
	case err == nil:
		route.format.write(ctx, hw, result)
	case !hw.started:
		writeError(deps.Logger, hw, ctx, err)
	default:
		err = abandonedOnClientCancel(ctx, err)
		logWriteError(deps.Logger, ctx, err)
		_, _ = hw.Write(route.format.failure(publicError(ctx, err)))
		_, _ = hw.Write(route.format.end)
		hw.Flush()
	}
}
