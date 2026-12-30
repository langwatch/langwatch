package providers

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"slices"
	"strings"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// azureRoute is one way to reach a model behind an own Azure address.
type azureRoute int

const (
	// azureOnV1 is Bifrost's Azure provider, on /openai/v1.
	azureOnV1 azureRoute = iota
	// azureOnDeployment is the deployment address, always a chat completion or
	// embeddings call.
	azureOnDeployment
	// azureOnV1Chat is a Messages call as a chat completion on /openai/v1.
	azureOnV1Chat
)

// routes are the ways to try for an operation, in order. With the gateway
// switch on, or for a chat completion, the deployment address comes first.
func (t azureOwnTarget) routes(op string) []azureRoute {
	deploymentFirst := t.bearer || (op != azureMessagesOp && op != azureResponsesOp)
	var order []azureRoute
	switch {
	case t.resource:
		order = []azureRoute{azureOnV1, azureOnDeployment}
	case t.named && (op != azureResponsesOp || t.bearer):
		order = []azureRoute{azureOnDeployment}
	case deploymentFirst:
		order = []azureRoute{azureOnDeployment, azureOnV1}
	default:
		order = []azureRoute{azureOnV1, azureOnDeployment}
	}
	if op == azureMessagesOp && !t.resource && !t.named {
		order = append(order, azureOnV1Chat)
	}
	if op != azureResponsesOp && !t.named && strings.Contains(t.path, "/deployments/") && strings.Contains(t.wire, "/") {
		// The name would become more than one part of the path.
		order = slices.DeleteFunc(order, func(route azureRoute) bool { return route == azureOnDeployment })
	}
	return order
}

// azureRouteOrder is which routes a call tries, and the key the one that
// answers is kept under.
type azureRouteOrder struct {
	memory   *azureRouteMemory
	key      string
	routes   []azureRoute
	resource bool
}

// What an attempt's status can be besides an HTTP one.
const (
	azureAnswered = 0
	azureNoStatus = -1
)

func azureStatus(berr *bfschemas.BifrostError) int {
	switch {
	case berr == nil:
		return azureAnswered
	case bfIsProviderAnswer(berr):
		return bfStatus(berr)
	default:
		return azureNoStatus
	}
}

// absent reports a status that says the route is not there. A resource answers
// 404 only; gateways and proxies also refuse an unknown path with 403 or 405.
func (o azureRouteOrder) absent(status int) bool {
	return status == http.StatusNotFound ||
		(!o.resource && (status == http.StatusForbidden || status == http.StatusMethodNotAllowed))
}

// triesNext reports whether an attempt failed in a way that says nothing about
// the other routes. An address that serves only /openai/v1 may answer the deployment
// address with anything, so there only a rate limit or a timeout ends the search.
func (o azureRouteOrder) triesNext(status int) bool {
	if o.resource || o.routes[0] != azureOnDeployment {
		return o.absent(status)
	}
	switch status {
	case azureAnswered, azureNoStatus, http.StatusRequestTimeout, http.StatusTooManyRequests, http.StatusGatewayTimeout:
		return false
	default:
		return true
	}
}

// azureErrorRank orders attempts by what they tell the customer: an answer, then
// a refused key or a spent limit, a missing route last.
func azureErrorRank(status int) int {
	switch {
	case status == azureAnswered:
		return 4
	case status == http.StatusUnauthorized || status == http.StatusTooManyRequests:
		return 3
	case status == http.StatusNotFound || status == http.StatusMethodNotAllowed || status == http.StatusNotImplemented,
		status >= http.StatusMultipleChoices && status < http.StatusBadRequest:
		return 0
	case status == http.StatusForbidden || status == azureNoStatus || status >= http.StatusInternalServerError:
		return 1
	default:
		return 2
	}
}

// tryAzureRoutes calls attempt on the route kept for the call, or on each in
// turn until one answers. Only a route that answered is kept. When none does,
// the most telling error is returned, the first one among equals.
func tryAzureRoutes[T, E any](order azureRouteOrder, attempt func(azureRoute) (T, E), status func(T, E) int) (T, E) {
	routes := order.memory
	if route, kept := routes.get(order.key); kept {
		out, err := attempt(route)
		if order.absent(status(out, err)) {
			routes.forget(order.key)
		}
		return out, err
	}
	var best T
	var bestErr E
	bestRank := -1
	for _, route := range order.routes {
		out, err := attempt(route)
		got := status(out, err)
		if rank := azureErrorRank(got); rank > bestRank {
			best, bestErr, bestRank = out, err, rank
		}
		if got == azureAnswered {
			routes.keep(order.key, route)
		}
		if !order.triesNext(got) {
			break
		}
	}
	return best, bestErr
}

// How long a route is kept, and for how many credentials.
const (
	azureRouteTTL = time.Hour
	azureRouteMax = 4096
)

// azureRouteMemory keeps which route last answered. In memory only: a process
// that starts over asks once more.
type azureRouteMemory struct {
	routes *lru.Cache[string, azureKeptRoute]
	now    func() time.Time
}

type azureKeptRoute struct {
	route azureRoute
	until time.Time
}

func newAzureRouteMemory() *azureRouteMemory {
	routes, _ := lru.New[string, azureKeptRoute](azureRouteMax) // fails only for a size below one
	return &azureRouteMemory{routes: routes, now: time.Now}
}

// azureRouteKey names a deployment on a credential by the address and a hash of
// the key: every inline credential shares one id.
func azureRouteKey(cred domain.Credential, target azureOwnTarget, op string) string {
	sum := sha256.Sum256([]byte(target.base + "\x00" + target.wire + "\x00" + op + "\x00" + cred.APIKey))
	return hex.EncodeToString(sum[:])
}

func (m *azureRouteMemory) get(key string) (route azureRoute, kept bool) {
	if m == nil {
		return 0, false
	}
	found, ok := m.routes.Get(key)
	if !ok || m.now().After(found.until) {
		return 0, false
	}
	return found.route, true
}

func (m *azureRouteMemory) keep(key string, route azureRoute) {
	if m != nil {
		m.routes.Add(key, azureKeptRoute{route: route, until: m.now().Add(azureRouteTTL)})
	}
}

func (m *azureRouteMemory) forget(key string) {
	if m != nil {
		m.routes.Remove(key)
	}
}
