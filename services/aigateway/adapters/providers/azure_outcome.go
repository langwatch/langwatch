package providers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/bytedance/sonic/decoder"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// What an attempt's status can be besides an HTTP one.
const (
	azureAnswered = 0
	// azureNoStatus is a call that got no answer in time or was not reached.
	azureNoStatus = -1
	// azureNotAPI is a 200 that is no API answer, such as a sign-in page.
	azureNotAPI = -2
	// azureNoDeployment is a 404 of the route that is there, for the model.
	azureNoDeployment = -3
	// azureNotSent is a request the chat conversion refused before any call.
	azureNotSent = -4
	// azureBare400 is a 400 without a type or an error code: it may be about
	// the request, or how a proxy refuses a path it does not serve.
	azureBare400 = -5
)

func azureStatus(berr *bfschemas.BifrostError) int {
	switch {
	case berr == nil:
		return azureAnswered
	case bfNotAPIAnswer(berr):
		return azureNotAPI
	case bfIsProviderAnswer(berr):
		errType, code := bfErrorTypeCode(berr)
		return azureHTTPStatus(bfStatus(berr), errType, code)
	default:
		return azureNoStatus
	}
}

// azureAnswerStatus is the status of a finished Responses attempt.
func azureAnswerStatus(resp *domain.Response, err error) int {
	var upstream *domain.UpstreamError
	var page notAPIAnswerError
	switch {
	case errors.As(err, &page):
		return azureNotAPI
	case errors.As(err, &upstream):
		return azureHTTPStatus(upstream.StatusCode, upstream.ErrorType, upstream.ErrorCode)
	case err != nil && (herr.IsCode(err, domain.ErrUnsupportedParameter) || herr.IsCode(err, domain.ErrBadRequest)):
		return azureNotSent
	case err != nil:
		return azureNoStatus
	case resp != nil && resp.StatusCode >= http.StatusMultipleChoices:
		return azureHTTPStatus(resp.StatusCode, gjson.GetBytes(resp.Body, "error.type").String(), gjson.GetBytes(resp.Body, "error.code").String())
	default:
		return azureAnswered
	}
}

func azureHTTPStatus(status int, errType, code string) int {
	if _, err := strconv.Atoi(code); status == http.StatusBadRequest && errType == "" && (code == "" || err == nil) {
		return azureBare400
	}
	if status == http.StatusNotFound && (code == "DeploymentNotFound" || code == "model_not_found") {
		return azureNoDeployment
	}
	return status
}

// azureErrorRank orders attempts by what they say about the route that exists:
// an answer, a limit or an overload, an error about the model or the request,
// another server error, a refused key, and a missing route last.
func azureErrorRank(status int) int {
	switch status {
	case azureAnswered:
		return 7
	case azureNoStatus, http.StatusRequestTimeout, http.StatusTooManyRequests, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return 6
	case azureNoDeployment, azureBare400:
		return 5
	case http.StatusUnauthorized:
		return 3
	case azureNotSent:
		return 2
	case http.StatusForbidden:
		return 1
	case azureNotAPI, http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusNotImplemented:
		return 0
	}
	switch {
	case status < http.StatusBadRequest:
		return 0
	case status < http.StatusInternalServerError:
		return 5
	default:
		return 4
	}
}

// nonSSEStream is what Bifrost says when a stream's 200 is no event stream, by
// its content type and first bytes.
const nonSSEStream = "provider returned non-SSE response"

// bfNotAPIAnswer reports a 200 whose body is no API answer: empty, a page, or
// text that is neither JSON nor an event stream. JSON that Bifrost could not
// fit, or that was cut, is an answer.
func bfNotAPIAnswer(berr *bfschemas.BifrostError) bool {
	if berr == nil || berr.Error == nil || bfStatus(berr) > 0 {
		return false
	}
	switch berr.Error.Message {
	case bfschemas.ErrProviderResponseHTML, bfschemas.ErrProviderResponseEmpty:
		return true
	case bfschemas.ErrProviderResponseUnmarshal:
		var syntax decoder.SyntaxError
		return errors.As(berr.Error.Error, &syntax) && !startsLikeAPI(syntax.Src)
	default:
		return strings.Contains(berr.Error.Message, nonSSEStream)
	}
}

// byteOrderMark can come before the JSON of a proxy.
const byteOrderMark = "\ufeff"

func startsLikeAPI(body string) bool {
	body = strings.TrimSpace(strings.TrimPrefix(body, byteOrderMark))
	for _, start := range []string{"{", "[", "data:", "event:", "id:", "retry:", ":"} {
		if strings.HasPrefix(body, start) {
			return true
		}
	}
	return false
}

// openedStream is a stream that opened on an answer. An event stream without
// events is none: Bifrost reads a page starting with an empty line as one, and
// gives a nil channel or, for a chat completion, one blank last chunk.
func openedStream[T any](ctx context.Context, out T) (T, *bfschemas.BifrostError) {
	ch, ok := any(out).(chan *bfschemas.BifrostStreamChunk)
	if !ok {
		return out, nil
	}
	empty := &bfschemas.BifrostError{Error: &bfschemas.ErrorField{Message: bfschemas.ErrProviderResponseEmpty}}
	if ch == nil {
		return out, empty
	}
	first, open := <-ch
	if !open || first == nil {
		return out, empty
	}
	seen := []*bfschemas.BifrostStreamChunk{first}
	if chat := first.BifrostChatResponse; chat != nil && chat.ID == "" && chat.Model == "" && chat.Created == 0 {
		second, more := <-ch
		if !more {
			return out, empty
		}
		seen = append(seen, second)
	}
	opened, _ := any(resumedStream(ctx, seen, ch)).(T)
	return opened, nil
}

// resumedStream is ch with the chunks read from it put back in front. When the
// caller goes away it reads ch to its end, so that Bifrost can finish.
func resumedStream(ctx context.Context, seen []*bfschemas.BifrostStreamChunk, ch chan *bfschemas.BifrostStreamChunk) chan *bfschemas.BifrostStreamChunk {
	resumed := make(chan *bfschemas.BifrostStreamChunk, max(cap(ch), len(seen)))
	for _, chunk := range seen {
		resumed <- chunk
	}
	go func() {
		defer close(resumed)
		for chunk := range ch {
			select {
			case resumed <- chunk:
			case <-ctx.Done():
				for range ch {
				}
				return
			}
		}
	}()
	return resumed
}

// notAPIAnswerError marks the error of a 200 that is no API answer.
type notAPIAnswerError struct{ error }

func (e notAPIAnswerError) Unwrap() error { return e.error }
