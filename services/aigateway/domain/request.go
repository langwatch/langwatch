package domain

import "io"

// Request is the provider-agnostic representation of an inbound API request.
type Request struct {
	// Type distinguishes the endpoint shape.
	Type RequestType

	// Model is the raw model string from the request body.
	Model string

	// Resolved is populated after model resolution.
	Resolved *ResolvedModel

	// Body is the materialized request body bytes. If nil, call MaterializeBody()
	// to read from BodyReader.
	Body []byte

	// BodyReader is the original request stream (or MultiReader with peeked bytes).
	BodyReader io.Reader

	// Metadata carries provider-agnostic extracted data for policy evaluation
	// (tool names, MCP identifiers, system instructions, etc.).
	Metadata RequestMetadata

	// Passthrough carries the raw HTTP context for RequestTypePassthrough
	// (provider-native paths like Gemini /v1beta/models/{m}:generateContent).
	// Zero for all other request types.
	Passthrough PassthroughRequest

	// Transcription carries the parsed multipart upload for
	// RequestTypeTranscription. The router parses the form (the only place
	// with access to the HTTP request) so the rest of the pipeline works on
	// materialized bytes like every other request type. Nil otherwise.
	Transcription *TranscriptionUpload

	// ImageEdit carries the parsed multipart upload for
	// RequestTypeImageEdit: the source images, the optional mask, and the
	// OpenAI-wire text parameters. The router parses the form, like it does
	// for transcription, so the rest of the pipeline works on materialized
	// bytes. Nil otherwise.
	ImageEdit *ImageEditUpload

	// RealtimeSession carries the mint parameters for
	// RequestTypeRealtimeSession. Nil otherwise.
	RealtimeSession *RealtimeSessionRequest

	// ElevenLabs carries the URL-level parameters of an ElevenLabs-native
	// audio route and, by being set at all, says the request arrived on one.
	// Those routes carry that vendor's own wire, so they dispatch straight to
	// it rather than through a translation layer. Nil on every other route,
	// including the OpenAI-wire audio routes that reach ElevenLabs by model
	// name.
	ElevenLabs *ElevenLabsAudioRequest

	// Surface is the route this request arrived on, stated by the handler
	// registered there, when that route can only be served by named
	// providers. Zero on the routes the gateway translates, which any
	// provider can serve.
	Surface Surface
}

// InboundSurface reports the route this request arrived on when that route
// pins its own providers, and the zero Surface when it does not. The routes
// that pin are the ones whose wire the gateway does not translate: the
// raw-forward passthrough, and the realtime session mints.
func (r *Request) InboundSurface() Surface {
	if r == nil {
		return Surface{}
	}
	return r.Surface
}

// ModelBodyPath is where the model id sits in this request's JSON body, in
// sjson path syntax. A route that carries a vendor's own wire uses the field
// that vendor reads; the realtime mint nests it under the session object;
// every other shape uses the top-level field.
func (r *Request) ModelBodyPath() string {
	if r == nil {
		return "model"
	}
	if r.ElevenLabs != nil {
		return ElevenLabsModelField
	}
	if r.Type == RequestTypeRealtimeSession &&
		(r.RealtimeSession == nil || r.RealtimeSession.Vendor != RealtimeVendorGemini) {
		return "session.model"
	}
	return "model"
}

// FormField is one text part of a multipart form, as the caller sent it.
type FormField struct {
	Name  string
	Value string
}

// TranscriptionUpload is the normalized content of an audio transcription
// multipart form: the audio and every text part beside it.
type TranscriptionUpload struct {
	File     []byte
	Filename string
	// Params holds the first value of each text part, keyed by the part name
	// without any "[]" suffix. It serves the dispatchers that map named
	// fields onto a provider request.
	Params map[string]string
	// Fields holds every text part except the model, in the order and under
	// the names the caller sent them, repeated parts included. A dispatcher
	// that speaks the caller's wire forwards them as they are.
	Fields []FormField
}

// Values returns every value sent under name or under name[], in order.
func (u *TranscriptionUpload) Values(name string) []string {
	var values []string
	for _, f := range u.Fields {
		if f.Name == name || f.Name == name+"[]" {
			values = append(values, f.Value)
		}
	}
	return values
}

// Streams reports whether the caller asked for the transcript as an event
// stream.
func (u *TranscriptionUpload) Streams() bool {
	if u == nil {
		return false
	}
	switch u.Params["stream"] {
	case "true", "True", "TRUE", "1":
		return true
	}
	return false
}

// ImageEditUpload is the normalized content of a /v1/images/edits multipart
// form: the source images, the optional mask, and the OpenAI-wire optional
// parameters.
type ImageEditUpload struct {
	// Images are the source image files, in the order the caller sent them.
	// The OpenAI SDK posts them under the form field "image[]"; a single
	// image also arrives under "image".
	Images [][]byte
	// Mask is the optional transparency mask that says which pixels the model
	// may change. Nil when the caller sent none.
	Mask []byte
	// Params holds the optional string form fields exactly as received
	// (prompt, n, size, quality, background, input_fidelity, output_format,
	// output_compression, response_format, user). The dispatcher maps them
	// onto the provider request; unknown fields are dropped by the router
	// rather than forwarded blind.
	Params map[string]string
}

// PassthroughRequest captures HTTP-level fields a raw-forward route needs
// to reconstruct the upstream call. Populated by the router handler for
// RequestTypePassthrough; ignored otherwise.
type PassthroughRequest struct {
	Method   string            // HTTP method (typically POST)
	Path     string            // Provider-relative path (e.g. "/models/gemini-2.5-flash:generateContent")
	RawQuery string            // Query string without leading "?"
	Headers  map[string]string // Forwarded client headers (auth already stripped)
	Stream   bool              // True when the path resolves to a streaming endpoint
}

// Surface is an inbound route the gateway does not translate, and the
// providers that can answer it. The body and the URL path reach the vendor
// as the caller wrote them on such a route, so the route decides the vendor,
// not the model name in it.
//
// Translated routes carry no Surface. Most of what is under /v1 is rewritten
// per provider before it leaves, so any provider can serve those and the
// model resolver picks.
type Surface struct {
	// Name is the route as the caller wrote it, for use in a refusal.
	Name string
	// Providers can serve this route's wire format. Order is not priority:
	// the credential chain keeps its own order.
	Providers []ProviderID
}

// GeminiSurface is the /v1beta route: Google's generative-language wire,
// used by gemini-cli and the @google/genai SDK.
//
// Vertex is on the list with Gemini because the same request reaches Google
// through either. Bifrost's Vertex passthrough rewrites an inbound Google
// path into the project-and-location form, so a caller who sends the Vertex
// path shape to /v1beta is served by a Vertex credential. No provider
// outside these two serves this wire, so no other credential may receive
// the body.
func GeminiSurface() Surface {
	return Surface{Name: "/v1beta", Providers: []ProviderID{ProviderGemini, ProviderVertex}}
}

// DecisionsSurface is POST /v1/decisions: OpenAI's Decisions API, relayed
// to the provider as the caller wrote it apart from the resolved model.
// OpenAI and Azure OpenAI (at /openai/v1/decisions) serve this wire, so
// only those credentials may receive the body.
func DecisionsSurface() Surface {
	return Surface{Name: "/v1/decisions", Providers: []ProviderID{ProviderOpenAI, ProviderAzure}}
}

// GeminiDecisionsSurface is POST /v1beta/decisions: Google's Decisions API,
// relayed to the provider as the caller wrote it apart from the resolved
// model. Unlike the rest of /v1beta the model sits in the body, and Vertex
// does not list the Gemini Decision models, so only a Gemini credential may
// receive the body.
func GeminiDecisionsSurface() Surface {
	return Surface{Name: "/v1beta/decisions", Providers: []ProviderID{ProviderGemini}}
}

// SystemOneSurface is POST /v1/systemone: the System One wire of TypeSafe's
// Jev and of Microsoft's decision models on Azure, relayed to the provider as
// the caller wrote it apart from the resolved model. Only those two
// credentials may receive the body.
func SystemOneSurface() Surface {
	return Surface{Name: "/v1/systemone", Providers: []ProviderID{ProviderTypeSafe, ProviderAzure}}
}

// LangWatchForwardSurface is a System One or Decisions call for one of
// LangWatch's own models on a connected install: only the langwatch provider
// slot may receive it, so it reaches LangWatch with the licence (ADR-271 d7).
func LangWatchForwardSurface(route string) Surface {
	return Surface{Name: route, Providers: []ProviderID{ProviderLangWatch}}
}

// IsSurfaceOnlyProvider reports a provider that answers its own raw-forward
// route and no translated one, so its credentials never join another chain.
func IsSurfaceOnlyProvider(p ProviderID) bool {
	return SurfaceOnlyRoute(p).Name != ""
}

// SurfaceOnlyRoute is the one route a surface-only provider answers, or the
// zero Surface for any other provider.
func SurfaceOnlyRoute(p ProviderID) Surface {
	if p == ProviderTypeSafe {
		return SystemOneSurface()
	}
	return Surface{}
}

// RequestMetadata holds extracted fields for policy evaluation (guardrails, blocked patterns).
type RequestMetadata struct {
	ToolNames          []string
	MCPIdentifiers     []string
	SystemInstructions string
}
