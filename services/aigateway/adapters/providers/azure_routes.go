package providers

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"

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

// absent reports a status that says the route is not there. A resource answers
// 404 only; gateways and proxies also refuse an unknown path with 403 or 405,
// or show a page.
func (o azureRouteOrder) absent(status int) bool {
	return status == http.StatusNotFound || status == azureNoDeployment || status == azureNotAPI ||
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

// azureNoRank is below the rank of any attempt.
const azureNoRank = -2

// errorRank is azureErrorRank, but a bare 400 of a deployment address with a
// route after it says the least: an address that serves only /openai/v1 may
// refuse the deployment address so.
func (o azureRouteOrder) errorRank(route azureRoute, status int) int {
	if status == azureBare400 && route == azureOnDeployment && o.routes[0] == azureOnDeployment && len(o.routes) > 1 {
		return azureNoRank + 1
	}
	return azureErrorRank(status)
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
	bestRank := azureNoRank
	for _, route := range order.routes {
		out, err := attempt(route)
		got := status(out, err)
		if rank := order.errorRank(route, got); rank > bestRank {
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

// azureRouteKey names a deployment on a credential by the address, the gateway
// switch and a hash of the key: every inline credential shares one id.
func azureRouteKey(cred domain.Credential, target azureOwnTarget, op string) string {
	sum := sha256.Sum256([]byte(target.base + "\x00" + target.wire + "\x00" + op + "\x00" + strconv.FormatBool(target.bearer) + "\x00" + cred.APIKey))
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
