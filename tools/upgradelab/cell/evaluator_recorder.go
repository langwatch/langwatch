package cell

import (
	"context"
	"errors"
	"maps"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// serviceRecorder stands where the Python evaluator service was: it answers 503 and counts who still calls.
type serviceRecorder struct {
	server *http.Server
	url    string
	mu     sync.Mutex
	calls  map[string]int
}

func startServiceRecorder(ctx context.Context) (*serviceRecorder, error) {
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	recorder := &serviceRecorder{url: "http://" + listener.Addr().String(), calls: map[string]int{}}
	recorder.server = &http.Server{Handler: recorder, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = recorder.server.Serve(listener) }()
	return recorder, nil
}

func (recorder *serviceRecorder) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	recorder.mu.Lock()
	recorder.calls[calledEvaluator(request.URL.Path)]++
	recorder.mu.Unlock()
	http.Error(writer, `{"detail":"the evaluator service is gone"}`, http.StatusServiceUnavailable)
}

// calledEvaluator is the evaluator type of /<package>/<name>/evaluate, else the path.
func calledEvaluator(path string) string {
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 3 && parts[2] == "evaluate" {
		return parts[0] + "/" + parts[1]
	}
	return path
}

// Calls is a copy of the counts so far.
func (recorder *serviceRecorder) Calls() map[string]int {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	return maps.Clone(recorder.calls)
}

func (recorder *serviceRecorder) Close() error {
	if err := recorder.server.Close(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
