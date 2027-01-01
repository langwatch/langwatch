package controlplane

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/jwtverify"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const fullAnswer = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"

// closingControlPlane keeps connections alive, and once armed meets the next
// calls with the given ends before it answers again.
type closingControlPlane struct {
	url string

	mu     sync.Mutex
	body   string
	ends   []func(net.Conn)
	nonces []string
}

// closeUnanswered is what a control plane does to a connection it found idle.
func closeUnanswered(conn net.Conn) { _ = conn.Close() }

func closeMidAnswer(conn net.Conn) {
	_, _ = io.WriteString(conn, fullAnswer[:20])
	_ = conn.Close()
}

// neverAnswer leaves the connection open until the gateway gives up on it.
func neverAnswer(conn net.Conn) { _, _ = io.Copy(io.Discard, conn) }

func startClosingControlPlane(t *testing.T, body string) *closingControlPlane {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	app := &closingControlPlane{url: "http://" + listener.Addr().String(), body: body}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go app.serve(conn)
		}
	}()
	return app
}

func (a *closingControlPlane) serve(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	reader := bufio.NewReader(conn)
	for {
		req, err := http.ReadRequest(reader)
		if err != nil {
			return
		}
		_, _ = io.Copy(io.Discard, req.Body)
		if end := a.received(req); end != nil {
			end(conn)
			return
		}
		_, _ = io.WriteString(conn, fullAnswer+"Content-Length: "+strconv.Itoa(len(a.body))+"\r\n\r\n"+a.body)
	}
}

func (a *closingControlPlane) received(req *http.Request) func(net.Conn) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.nonces = append(a.nonces, req.Header.Get("X-LangWatch-Gateway-Nonce"))
	if len(a.ends) == 0 {
		return nil
	}
	end := a.ends[0]
	a.ends = a.ends[1:]
	return end
}

// arm leaves one idle connection in the client's pool and sets how the next calls end.
func (a *closingControlPlane) arm(t *testing.T, cp *Client, ends ...func(net.Conn)) {
	t.Helper()
	require.NoError(t, cp.Health(context.Background()))
	a.mu.Lock()
	defer a.mu.Unlock()
	a.ends, a.nonces = ends, nil
}

func (a *closingControlPlane) sends() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.nonces...)
}

func clientOf(t *testing.T, app *closingControlPlane) *Client {
	t.Helper()
	signer, err := NewSigner("internal-secret", "node-1")
	require.NoError(t, err)
	return NewClient(ClientOptions{
		BaseURL:  app.url,
		Sign:     signer.Sign,
		Verifier: jwtverify.NewJWTVerifier("jwt-secret", ""),
		// Room for the second send of a chunk on a busy machine.
		GuardrailTimeouts: GuardrailTimeouts{StreamChunk: 5 * time.Second},
	})
}

const blockVerdict = `{"decision":"block","reason":"PII detected"}`

// @scenario "a guardrail check sent on a connection the control plane just closed still gets its verdict"
// @scenario "the second send is signed anew"
func TestGuardrailCheck_OnAClosedIdleConnection_IsSentOnceMore(t *testing.T) {
	for name, check := range map[string]guardrailCheck{
		"request": checkRequest, "response": checkResponse, "stream chunk": checkChunk,
	} {
		t.Run(name, func(t *testing.T) {
			app := startClosingControlPlane(t, blockVerdict)
			cp := clientOf(t, app)
			app.arm(t, cp, closeUnanswered)

			verdict, err := check(cp)

			require.NoError(t, err)
			assert.Equal(t, domain.GuardrailBlock, verdict.Action)
			sends := app.sends()
			require.Len(t, sends, 2)
			assert.NotEmpty(t, sends[1])
			assert.NotEqual(t, sends[0], sends[1], "the control plane refuses a nonce it has seen")
		})
	}
}

// @scenario "a key lookup sent on a connection the control plane just closed still finds the key"
func TestResolveKey_OnAClosedIdleConnection_IsSentOnceMore(t *testing.T) {
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"vk_id": "vk_1", "project_id": "proj_1", "exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString([]byte("jwt-secret"))
	require.NoError(t, err)
	app := startClosingControlPlane(t, `{"jwt":"`+token+`"}`)
	cp := clientOf(t, app)
	app.arm(t, cp, closeUnanswered)

	bundle, err := cp.ResolveKey(context.Background(), domain.PresentedKey{Token: "vk-lw-whatever"})

	require.NoError(t, err)
	assert.Equal(t, "vk_1", bundle.VirtualKeyID)
	assert.Len(t, app.sends(), 2)
}

// @scenario "a guardrail check is sent a second time only once"
// @scenario "a guardrail check whose answer had begun is not sent again"
func TestGuardrailCheck_SecondSendHasLimits(t *testing.T) {
	for _, tt := range []struct {
		name  string
		ends  []func(net.Conn)
		sends int
	}{
		{name: "closed again", ends: []func(net.Conn){closeUnanswered, closeUnanswered, closeUnanswered}, sends: 2},
		{name: "answer begun", ends: []func(net.Conn){closeMidAnswer}, sends: 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := startClosingControlPlane(t, blockVerdict)
			cp := clientOf(t, app)
			app.arm(t, cp, tt.ends...)

			_, err := checkRequest(cp)

			require.Error(t, err)
			assert.Len(t, app.sends(), tt.sends)
		})
	}
}

// @scenario "a guardrail check that ran out of time is not sent again"
func TestGuardrailCheck_OutOfTime_IsNotSentAgain(t *testing.T) {
	app := startClosingControlPlane(t, blockVerdict)
	cp := clientOf(t, app)
	cp.guardrailTimeouts.Pre = 100 * time.Millisecond
	app.arm(t, cp, neverAnswer)

	_, err := checkRequest(cp)

	require.ErrorIs(t, err, context.DeadlineExceeded)
	assert.Len(t, app.sends(), 1)
}

// @scenario "a call that changes or charges something is not sent again"
func TestChangingCalls_OnAClosedIdleConnection_AreNotSentAgain(t *testing.T) {
	for name, call := range map[string]func(*Client) error{
		"codex refresh": func(cp *Client) error {
			_, _, err := cp.RefreshCodexToken(context.Background(), "mp_1")
			return err
		},
		"realtime reservation": func(cp *Client) error {
			_, err := cp.Reserve(context.Background(), domain.RealtimeReservation{})
			return err
		},
		"LangWatch model": func(cp *Client) error {
			_, err := cp.CallHostedService(context.Background(), domain.HostedServiceRequest{
				Operation: domain.HostedModelsChat, Body: []byte(`{}`),
			})
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			app := startClosingControlPlane(t, `{}`)
			cp := clientOf(t, app)
			app.arm(t, cp, closeUnanswered)

			require.Error(t, call(cp))
			assert.Len(t, app.sends(), 1)
		})
	}
}

// @scenario "the gateway drops an idle control plane connection before the control plane does"
func TestTransport_DropsIdleConnectionsBeforeTheControlPlane(t *testing.T) {
	source := readControlPlaneSource(t, "packages", "process", "src", "lifecycle", "liveness-thread.ts")
	found := regexp.MustCompile(`keepAliveTimeout: ([\d_]+)`).FindStringSubmatch(source)
	require.NotNil(t, found, "the control plane's keep-alive has moved")
	keepAliveMs, err := strconv.Atoi(strings.ReplaceAll(found[1], "_", ""))
	require.NoError(t, err)

	idle := NewTransport().IdleConnTimeout

	assert.Positive(t, idle, "zero means no limit")
	assert.LessOrEqual(t, idle, time.Duration(keepAliveMs)*time.Millisecond-10*time.Second)
	pooled, ok := NewClient(ClientOptions{}).client.Transport.(*http.Transport)
	require.True(t, ok)
	assert.Equal(t, idle, pooled.IdleConnTimeout)
}
