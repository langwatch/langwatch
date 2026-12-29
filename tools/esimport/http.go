package esimport

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// attempts is how often a call is made before it is given up, when the question names no number.
const attempts = 8

// answerError is an HTTP answer that is not a success.
type answerError struct {
	status     int
	body       string
	retryAfter time.Duration
}

func (e *answerError) Error() string {
	return fmt.Sprintf("answered %d: %.300s", e.status, e.body)
}

// passes says whether the same request may succeed later.
func (e *answerError) passes() bool {
	return e.status == http.StatusTooManyRequests || e.status == http.StatusRequestTimeout || e.status >= 500
}

type endpoint struct {
	client  *http.Client
	base    string
	header  http.Header
	backoff time.Duration
	notice  *notice
}

// notice tells the operator why the import stands still, at most once a minute.
type notice struct {
	sync.Mutex
	log  io.Writer
	last time.Time
}

// patience is how many tries in a row fail before the operator hears of it.
const patience = 3

// retrying says why a call is made again.
func (n *notice) retrying(attempt int, reason error) {
	n.waiting(attempt, fmt.Sprintf("waiting, and trying again: %v", reason))
}

func (n *notice) waiting(attempt int, line string) {
	if n == nil || attempt+1 < patience {
		return
	}
	n.Lock()
	defer n.Unlock()
	now := time.Now()
	if now.Sub(n.last) < time.Minute {
		return
	}
	n.last = now
	_, _ = fmt.Fprintf(n.log, "%s  %s\n", now.Format(time.TimeOnly), line)
}

type question struct {
	method string
	path   string
	body   []byte
	tries  int
	// accept refuses an answer that has to be asked again.
	accept func(answer []byte) error
}

// stay keeps a request where it was sent: a redirect could take the key to another host, or over
// plain HTTP.
func stay(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

// call sends one request and answers its body, or an answerError for a status outside 2xx.
func (e endpoint) call(ctx context.Context, ask question) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, ask.method, e.base+ask.path, bytes.NewReader(ask.body))
	if err != nil {
		return nil, err
	}
	request.Header = e.header.Clone()
	request.Header.Set("Content-Type", "application/json")
	response, err := e.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer func() { _ = response.Body.Close() }()
	answer, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, err
	}
	if location := response.Header.Get("Location"); response.StatusCode/100 == 3 && location != "" {
		answer = []byte("this address redirects to " + location + ", use the address it ends at")
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		seconds, _ := strconv.Atoi(response.Header.Get("Retry-After"))
		return nil, &answerError{
			status: response.StatusCode, body: string(answer), retryAfter: time.Duration(seconds) * time.Second,
		}
	}
	if ask.accept != nil {
		return answer, ask.accept(answer)
	}
	return answer, nil
}

// retrying repeats a call through network failures and answers that pass, with a growing wait.
func (e endpoint) retrying(ctx context.Context, ask question) ([]byte, error) {
	var last error
	tries := ask.tries
	if tries == 0 {
		tries = attempts
	}
	for attempt := range tries {
		answer, err := e.call(ctx, ask)
		if err == nil {
			return answer, nil
		}
		last = err
		if !mayPass(err) {
			return nil, err
		}
		if attempt == tries-1 {
			break
		}
		e.notice.retrying(attempt, err)
		if err := pause(ctx, e.wait(attempt, err)); err != nil {
			return nil, err
		}
	}
	return nil, fmt.Errorf("gave up after %d tries: %w", tries, last)
}

func mayPass(err error) bool {
	var answer *answerError
	return !errors.As(err, &answer) || answer.passes()
}

func (e endpoint) wait(attempt int, err error) time.Duration {
	var answer *answerError
	if errors.As(err, &answer) && answer.retryAfter > 0 {
		return min(answer.retryAfter, 5*time.Minute)
	}
	return e.backoff << min(attempt, 6)
}

func pause(ctx context.Context, wait time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(wait):
		return nil
	}
}
