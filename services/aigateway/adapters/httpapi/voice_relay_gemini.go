package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/bytedance/sonic"
	"github.com/coder/websocket"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/adapters/voicesession"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	// geminiInteractionsPath is Google's own path, under /v1beta.
	geminiInteractionsPath = "/interactions/live"
	// geminiRevisionHeader picks the version of the events the client reads.
	geminiRevisionHeader = "Api-Revision"
)

// interactionOpening is the first frame of a Live Interactions socket.
type interactionOpening struct {
	model string
	// body is the document the pipeline resolves the model in.
	body []byte
	// connect is the client's own frame when it resumes an interaction. It
	// names no model, so it goes to the vendor as it came.
	connect []byte
}

// geminiInteractionsHandler terminates GET /v1beta/interactions/live. Google
// takes the model in the client's first frame, so that one frame is read
// here, checked and sent on with the resolved model.
func geminiInteractionsHandler(deps RouterDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		socket := voiceSocket{deps: deps, w: w, r: r, errorTypeField: "event_type"}
		bundle, ok := socket.begin()
		if !ok {
			return
		}
		socket.acceptEarly(bundle)
		client, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			InsecureSkipVerify: true, Subprotocols: answeredSubprotocols(r),
		})
		if err != nil {
			return
		}
		client.SetReadLimit(maxRealtimeMintBodyBytes)
		if err := relayInteraction(socket, bundle, client); err != nil {
			socket.closeSocket(client, err)
		}
	}
}

func relayInteraction(socket voiceSocket, bundle *domain.Bundle, client *websocket.Conn) error {
	opening, err := readInteractionOpening(socket.r, client)
	if err != nil {
		return err
	}
	ticket, err := socket.book(bundle, app.RealtimeMintDispatch{
		Body:    opening.body,
		Model:   opening.model,
		Session: domain.RealtimeSessionRequest{Vendor: domain.RealtimeVendorGemini, RelayKind: domain.RealtimeKindLive},
		Surface: domain.GeminiInteractionsSurface(),
	})
	if err != nil {
		return err
	}
	header := http.Header{}
	header.Set("X-Goog-Api-Key", ticket.Session.Credential.APIKey)
	if revision := socket.r.Header.Get(geminiRevisionHeader); revision != "" {
		header.Set(geminiRevisionHeader, revision)
	}
	first := ticket.Body
	if opening.connect != nil {
		first = opening.connect
	}
	return socket.deps.VoiceRelay.Relay(socket.w, socket.r, voicesession.RelayCall{
		Ticket:  ticket,
		Path:    "/v1beta" + geminiInteractionsPath,
		Header:  header,
		Client:  client,
		Opening: first,
		Interaction: &voicesession.InteractionCall{
			Model:   gjson.GetBytes(ticket.Body, "model").String(),
			Resumed: opening.connect != nil,
		},
	})
}

// readInteractionOpening reads the one client frame this route parses:
// interaction.create, which names the model, or interaction.connect, whose
// model the client states in the URL.
func readInteractionOpening(r *http.Request, client *websocket.Conn) (interactionOpening, error) {
	ctx := r.Context()
	refuse := func(message string) (interactionOpening, error) {
		return interactionOpening{}, herr.New(ctx, domain.ErrBadRequest, herr.M{"message": message, "fault": "customer"})
	}
	readCtx, cancel := context.WithTimeout(ctx, liveStartTimeout)
	defer cancel()
	_, frame, err := client.Read(readCtx)
	if err != nil {
		return refuse("the first frame must be interaction.create or interaction.connect and did not arrive")
	}
	root := gjson.ParseBytes(frame)
	switch root.Get("event_type").String() {
	case "interaction.create":
		model := strings.TrimSpace(root.Get("model").String())
		if model == "" {
			return refuse("model is required in interaction.create")
		}
		body, err := sjson.SetBytes(frame, "model", model)
		if err != nil {
			return refuse("interaction.create is not valid JSON")
		}
		return interactionOpening{model: model, body: body}, nil
	case "interaction.connect":
		model := strings.TrimSpace(r.URL.Query().Get("model"))
		if model == "" {
			return refuse("interaction.connect names no model, so state it in the URL: ?model=gemini/gemini-live-duplex-1")
		}
		body, err := sonic.Marshal(map[string]string{"model": model})
		if err != nil {
			return interactionOpening{}, herr.New(ctx, domain.ErrInternal, herr.M{"fault": "gateway"})
		}
		return interactionOpening{model: model, body: body, connect: frame}, nil
	default:
		return refuse(`the first frame must be {"event_type":"interaction.create","model":"..."} or {"event_type":"interaction.connect","id":"..."}`)
	}
}
