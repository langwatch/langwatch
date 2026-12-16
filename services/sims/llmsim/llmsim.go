// Package llmsim is a local LLM provider stand-in: the OpenAI chat-completions,
// embeddings and models calls and the Anthropic messages call the stack makes,
// answered from a seeded Markov chain so a prompt always gets the same answer
// and nothing costs money. See the package README for the modes and switches.
package llmsim

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	mrand "math/rand/v2"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Request headers that steer one call. The model name carries the same
// switches for callers (the gateway) that forward no custom headers.
const (
	HeaderSeed  = "X-Llmsim-Seed"
	HeaderMode  = "X-Llmsim-Mode"
	HeaderError = "X-Llmsim-Error"
	HeaderTools = "X-Llmsim-Tools"
)

// maxBodyBytes caps one request body; agent transcripts run large.
const maxBodyBytes = 32 << 20

// Config is llmsim's environment-derived configuration.
type Config struct {
	// Addr is the listen address (LLMSIM_ADDR, default :5595).
	Addr string
	// Stack is the haven stack slug the console names (LLMSIM_STACK).
	Stack string
	// MaxCalls is how many calls the console remembers (LLMSIM_MAX_CALLS, default 500).
	MaxCalls int
	// MaxBodyBytes is the request body kept per call; a larger one is kept as
	// a size and a head (LLMSIM_MAX_BODY_BYTES, default 262144).
	MaxBodyBytes int
}

// LoadConfig reads llmsim's configuration from the environment.
func LoadConfig() Config {
	cfg := Config{
		Addr: os.Getenv("LLMSIM_ADDR"), Stack: os.Getenv("LLMSIM_STACK"),
		MaxCalls:     envInt("LLMSIM_MAX_CALLS", defaultRecentCalls),
		MaxBodyBytes: envInt("LLMSIM_MAX_BODY_BYTES", defaultBodyBytes),
	}
	if cfg.Addr == "" {
		cfg.Addr = ":5595"
	}
	return cfg
}

func envInt(key string, fallback int) int {
	if n, err := strconv.Atoi(os.Getenv(key)); err == nil && n > 0 {
		return n
	}
	return fallback
}

// Server answers the provider calls and keeps the console's record of them.
type Server struct {
	cfg     Config
	chain   *markov
	console http.Handler
	calls   *ring
	mu      sync.Mutex
	set     Settings
}

// NewServer builds the Markov chain once and the server over it.
func NewServer(cfg Config) *Server {
	if cfg.MaxCalls < 1 {
		cfg.MaxCalls = defaultRecentCalls
	}
	if cfg.MaxBodyBytes < 1 {
		cfg.MaxBodyBytes = defaultBodyBytes
	}
	return &Server{cfg: cfg, chain: newMarkov(corpus), console: newConsole(embeddedConsole()), calls: newRing(cfg.MaxCalls)}
}

// Handler routes provider calls by path suffix, so /v1/chat/completions,
// /chat/completions and Azure's /openai/deployments/{d}/chat/completions all
// land in one place; /_sim/api is the console's data and any other GET is
// the console itself.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(s.serveHTTP)
}

// Serve listens on cfg.Addr until ctx is done.
func (s *Server) Serve(ctx context.Context) error {
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", s.cfg.Addr)
	if err != nil {
		return fmt.Errorf("binding %s: %w", s.cfg.Addr, err)
	}
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimSuffix(r.URL.Path, "/")
	switch {
	case strings.HasPrefix(path, "/_sim/api"):
		s.serveConsoleAPI(w, r, strings.TrimPrefix(path, "/_sim/api"))
	case path == "/healthz":
		w.WriteHeader(http.StatusOK)
	case r.Method == http.MethodGet && strings.HasSuffix(path, "/models"):
		writeModels(w, r)
	case r.Method == http.MethodGet:
		s.handleConsole(w, r)
	case r.Method == http.MethodPost:
		s.serveProvider(w, r, path)
	default:
		writeError(w, providerError{dialect: dialectOf(path), status: http.StatusMethodNotAllowed, message: "llmsim answers POST here"})
	}
}

// Dialects are the wire shapes llmsim answers in, as the console records them.
const (
	dialectOpenAI    = "openai"
	dialectAnthropic = "anthropic"
	dialectGemini    = "gemini"
	dialectVertex    = "vertex"
	dialectBedrock   = "bedrock"
)

// dialectOf is the wire a provider path speaks.
func dialectOf(path string) string {
	switch {
	case strings.HasSuffix(path, "/messages") || strings.HasSuffix(path, "/messages/count_tokens"):
		return dialectAnthropic
	case isGooglePath(path) && strings.Contains(path, "/projects/"):
		return dialectVertex
	case isGooglePath(path):
		return dialectGemini
	case isBedrockPath(path):
		return dialectBedrock
	case strings.Contains(path, "/contentsafety/"):
		return dialectAzure
	}
	return dialectOpenAI
}

// serveProvider answers one provider call and records it for the console.
func (s *Server) serveProvider(w http.ResponseWriter, r *http.Request, path string) {
	started := time.Now()
	pc := &providerCall{w: w, dialect: dialectOf(path), pathModel: modelInPath(r)}
	pc.rec = record{At: started, Path: path, Dialect: pc.dialect, Status: http.StatusOK}
	defer func() {
		pc.rec.LatencyMs = float64(time.Since(started).Microseconds()) / 1000
		s.calls.add(pc.rec)
	}()
	body, ok := s.readProviderBody(pc, r)
	if !ok {
		return
	}
	if !holdForDelay(r, pc.rec.Model) {
		pc.rec.Status, pc.rec.Error = statusClientClosedRequest, "caller hung up during the forced delay"
		return
	}
	s.routeProvider(pc, r, body)
}

// statusClientClosedRequest is what the console records for a call whose
// caller hung up before llmsim answered; nothing is written back.
const statusClientClosedRequest = 499

// maxForcedDelay caps a "delay-<ms>" model so a typo cannot park a call forever.
const maxForcedDelay = 5 * time.Minute

var delayInModel = regexp.MustCompile(`delay-(\d+)`)

// holdForDelay waits the "delay-<ms>" a model name asks for before the first
// byte, and reports false when the caller hung up while it waited.
func holdForDelay(r *http.Request, model string) bool {
	m := delayInModel.FindStringSubmatch(model)
	if m == nil {
		return true
	}
	ms, err := strconv.Atoi(m[1])
	if err != nil {
		return true
	}
	timer := time.NewTimer(min(time.Duration(ms)*time.Millisecond, maxForcedDelay))
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-r.Context().Done():
		return false
	}
}

// providerCall is one provider call in flight: its response, its dialect and
// the record the console shows.
type providerCall struct {
	w         http.ResponseWriter
	dialect   string
	pathModel string // the model a Gemini, Vertex or Bedrock path names
	rec       record
}

func (pc *providerCall) fail(status int, message string) {
	pc.rec.Status, pc.rec.Error = status, message
	writeError(pc.w, providerError{dialect: pc.dialect, status: status, message: message})
}

// readProviderBody reads the JSON body, refusing it when it does not parse
// or when the call asked for a forced error.
func (s *Server) readProviderBody(pc *providerCall, r *http.Request) (map[string]json.RawMessage, bool) {
	raw, err := io.ReadAll(http.MaxBytesReader(pc.w, r.Body, maxBodyBytes))
	var body map[string]json.RawMessage
	if err == nil {
		err = json.Unmarshal(raw, &body)
	}
	if err != nil {
		pc.fail(http.StatusBadRequest, "request body is not a JSON object: "+err.Error())
		return nil, false
	}
	pc.rec.Request = recordedBody(raw, s.cfg.MaxBodyBytes)
	pc.rec.Model = str(body["model"])
	if pc.rec.Model == "" {
		pc.rec.Model = pc.pathModel
	}
	if status := s.forcedStatus(r.Header, pc.rec.Model); status != 0 {
		if status == http.StatusTooManyRequests {
			pc.w.Header().Set("Retry-After", "1")
		}
		pc.fail(status, fmt.Sprintf("llmsim forced a %d for model %q", status, pc.rec.Model))
		return nil, false
	}
	if slices.Contains(s.settings().RetiredModels, pc.rec.Model) {
		pc.fail(http.StatusNotFound, endOfLifeMessage)
		return nil, false
	}
	return body, true
}

// routeProvider answers the call by its path: chat completions, responses,
// messages, token counts, embeddings, Gemini/Vertex generateContent or Bedrock Converse.
func (s *Server) routeProvider(pc *providerCall, r *http.Request, body map[string]json.RawMessage) {
	w, path := pc.w, pc.rec.Path
	var req request
	switch {
	case strings.HasSuffix(path, "/chat/completions"):
		req = parseOpenAI(body)
	case strings.HasSuffix(path, "/responses"):
		req = parseResponses(body)
	case strings.HasSuffix(path, "/messages/count_tokens"):
		writeJSON(w, map[string]int{"input_tokens": parseAnthropic(body).promptTokens()})
		pc.rec.Mode = "count_tokens"
		return
	case strings.HasSuffix(path, "/messages"):
		req = parseAnthropic(body)
	case strings.HasSuffix(path, "/embeddings"):
		pc.rec.Dialect, pc.rec.Mode = "embeddings", "embeddings"
		writeEmbeddings(w, body)
		return
	case isGooglePath(path):
		req = parseGemini(body, pc.rec.Model, strings.HasSuffix(path, ":streamGenerateContent"))
		req.altSSE = r.URL.Query().Get("alt") == "sse"
	case isBedrockPath(path):
		req = parseBedrock(body, pc.rec.Model, strings.HasSuffix(path, "/converse-stream"))
	case isSafetyPath(path):
		routeSafety(pc, body)
		return
	case strings.HasSuffix(path, "/systemone"):
		s.writeSystemOne(pc, body)
		return
	default:
		pc.fail(http.StatusNotFound, "llmsim does not serve "+r.URL.Path)
		return
	}
	rep := s.answer(r.Header, req)
	pc.rec.Mode, pc.rec.Stream, pc.rec.InputTokens, pc.rec.OutputTokens, pc.rec.Response = rep.Mode, req.stream, rep.In, rep.Out, &rep
	switch {
	case pc.dialect == dialectAnthropic:
		s.writeAnthropic(w, req, rep)
	case pc.dialect == dialectGemini || pc.dialect == dialectVertex:
		writeGemini(w, req, rep)
	case pc.dialect == dialectBedrock:
		writeBedrock(w, req, rep)
	case strings.HasSuffix(path, "/responses"):
		s.writeResponses(w, req, rep)
	default:
		s.writeOpenAI(w, req, rep)
	}
}

// endOfLifeMessage is Bedrock's own answer for a model id AWS retired.
const endOfLifeMessage = "This model version has reached the end of its life. " +
	"Please refer to the AWS documentation for more details."

var errorInModel = regexp.MustCompile(`error-([45]\d\d)`)

// forcedStatus is the error a call asked for: the X-Llmsim-Error header,
// "error-429" / "error-500" (any 4xx or 5xx) in the model name, or else the
// console's forced-error setting.
func (s *Server) forcedStatus(h http.Header, model string) int {
	raw := h.Get(HeaderError)
	if raw == "" {
		if m := errorInModel.FindStringSubmatch(model); m != nil {
			raw = m[1]
		}
	}
	if status, err := strconv.Atoi(raw); err == nil && status >= 400 && status <= 599 {
		return status
	}
	return s.settings().ForcedError
}

// rng is the call's random source: the X-Llmsim-Seed header (or the
// console's seed setting) pins it and "random" draws a fresh one; otherwise
// it is a hash of the model and the messages.
func (s *Server) rng(h http.Header, req request) *mrand.Rand {
	seed := h.Get(HeaderSeed)
	if seed == "" {
		seed = s.settings().Seed
	}
	var sum [32]byte
	switch seed {
	case "random":
		_, _ = rand.Read(sum[:])
	case "":
		sum = sha256.Sum256(append([]byte(req.model+"\x00"), req.seedBytes...))
	default:
		sum = sha256.Sum256([]byte(seed))
	}
	//nolint:gosec // G404: seeded math/rand is the point, a simulator must replay the same answer for a seed
	return mrand.New(mrand.NewPCG(binary.LittleEndian.Uint64(sum[:8]), binary.LittleEndian.Uint64(sum[8:16])))
}

// providerError is an error answer: its status, its message, and the dialect
// the caller speaks (empty is OpenAI's).
type providerError struct {
	dialect string
	status  int
	message string
}

// writeError answers in the caller's own dialect, so its SDK maps the status.
func writeError(w http.ResponseWriter, e providerError) {
	status, message := e.status, e.message
	switch e.dialect {
	case dialectGemini, dialectVertex:
		writeGoogleError(w, status, message)
		return
	case dialectBedrock:
		writeBedrockError(w, status, message)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	kind := "api_error"
	switch {
	case status == http.StatusTooManyRequests:
		kind = "rate_limit_error"
	case status < 500:
		kind = "invalid_request_error"
	}
	if e.dialect == dialectAnthropic {
		_ = json.NewEncoder(w).Encode(map[string]any{"type": "error", "error": map[string]string{"type": kind, "message": message}})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"message": message, "type": kind, "code": strconv.Itoa(status)}})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// Models are what /models lists; any model name is answered regardless.
var Models = []string{"markov-small", "markov-json", "markov-tools", "langy-echo", "text-embedding-llmsim", "canned-hello", "canned-ok", "canned-json"}

// canned are the fixed answers a "canned-<name>" model returns, whatever the prompt.
var canned = map[string]string{
	"hello": "Hello from llmsim. This answer is canned: the same for every prompt.",
	"ok":    "OK",
	"json":  `{"answer":"canned","source":"llmsim"}`,
}

func cannedFor(model string) (string, bool) {
	for name, text := range canned {
		if strings.Contains(model, "canned-"+name) {
			return text, true
		}
	}
	return "", false
}

func writeModels(w http.ResponseWriter, r *http.Request) {
	data := make([]map[string]any, 0, len(Models))
	for _, id := range Models {
		if r.Header.Get("anthropic-version") != "" {
			data = append(data, map[string]any{"type": "model", "id": id, "display_name": id, "created_at": "2026-01-01T00:00:00Z"})
		} else {
			data = append(data, map[string]any{"id": id, "object": "model", "created": 1767225600, "owned_by": "llmsim"})
		}
	}
	writeJSON(w, map[string]any{"object": "list", "data": data, "has_more": false, "first_id": Models[0], "last_id": Models[len(Models)-1]})
}

// sse writes one server-sent event and flushes it; an empty event name
// writes only the data line (OpenAI's framing).
func sse(w http.ResponseWriter, event string, v any) {
	if event != "" {
		_, _ = fmt.Fprintf(w, "event: %s\n", event)
	}
	b, _ := json.Marshal(v)
	_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func startSSE(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
}

// str decodes a JSON string field, or "" when absent or not a string.
func str(raw json.RawMessage) string {
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}
