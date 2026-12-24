package httpapi

import (
	"context"
	"crypto/ed25519"
	"errors"
	"net/http"
	"strings"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	gatewaydomain "github.com/langwatch/langwatch/services/aigateway/domain"
	"github.com/langwatch/langwatch/services/nlpgo/domain"
)

type privateEndpointsVerifyKeyCtx struct{}

// withPrivateEndpointsVerifyKeys puts the public keys private endpoint
// envelopes are checked with on every request's context. No keys means none
// is configured, and a request carrying bindings is refused.
func withPrivateEndpointsVerifyKeys(keys []ed25519.PublicKey) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if len(keys) > 0 {
				r = r.WithContext(context.WithValue(r.Context(), privateEndpointsVerifyKeyCtx{}, keys))
			}
			next.ServeHTTP(w, r)
		})
	}
}

func privateEndpointsVerifyKeysFrom(ctx context.Context) []ed25519.PublicKey {
	keys, _ := ctx.Value(privateEndpointsVerifyKeyCtx{}).([]ed25519.PublicKey)
	return keys
}

// privateEndpointsNow is the clock envelopes are checked against; tests move it.
var privateEndpointsNow = time.Now

// privateEndpointsFromHeader reads the organization's private endpoint
// bindings (ADR-203) off X-LangWatch-Private-Endpoints. It is the only place
// nlpgo takes bindings from, on every route: the playground proxy and the
// workflow routes alike. The request body is never read for bindings.
//
// The header holds an envelope the app signed with a key no engine holds, so
// what authorizes bindings is a signature nlpgo can check, not a secret it
// shares: tenant code on a per-project NLP Lambda can read that Lambda's
// environment. The envelope is accepted only when its signature verifies
// under one of the configured keys, it has not expired, and it was signed
// for the project this request runs for: the app's X-LangWatch-Project-Id
// header and, on a workflow route, the project_id the body names
// (bodyProjectID; empty on the proxy).
//
// A request without the header keeps today's endpoint rules. A value that is
// present is a 400 when it fails any check, or when no verify key is
// configured to check it: dropping it would send a bound hostname through DNS.
func privateEndpointsFromHeader(r *http.Request, bodyProjectID string) ([]gatewaydomain.PrivateEndpoint, *herr.E) {
	value := r.Header.Get(gatewaydomain.PrivateEndpointsHeader)
	if value == "" {
		return nil, nil
	}
	ctx := r.Context()
	keys := privateEndpointsVerifyKeysFrom(ctx)
	if len(keys) == 0 {
		clog.Get(ctx).Warn("private_endpoints_refused",
			zap.String("reason", "LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY is not set"))
		return nil, refusePrivateEndpoints(ctx, errors.New("this engine holds no key to check private endpoint bindings"))
	}
	env, err := gatewaydomain.VerifyPrivateEndpointsHeader(value, keys, privateEndpointsNow())
	if err != nil {
		return nil, refusePrivateEndpoints(ctx, err)
	}
	claimed := strings.TrimSpace(r.Header.Get(gatewaydomain.PrivateEndpointsProjectHeader))
	if claimed == "" && bodyProjectID == "" {
		return nil, refusePrivateEndpoints(ctx, errors.New("the request names no project to check the bindings against"))
	}
	for _, project := range []string{claimed, bodyProjectID} {
		if project != "" && project != env.ProjectID {
			return nil, refusePrivateEndpoints(ctx, gatewaydomain.ErrPrivateEndpointsProject)
		}
	}
	return env.Bindings, nil
}

func refusePrivateEndpoints(ctx context.Context, err error) *herr.E {
	e := herr.New(ctx, domain.ErrBadRequest, herr.M{
		"reason":  "invalid_private_endpoints",
		"message": err.Error(),
	}, err)
	return &e
}
