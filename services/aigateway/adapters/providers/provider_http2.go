package providers

import (
	"net/http"
	"time"
)

// providerHTTP2Health configures connection liveness, not a request or stream
// timeout. A silent peer is probed after 15 seconds and discarded if it does
// not acknowledge the ping within 10 seconds. Healthy but slow streams can
// keep their connection, and the next request can dial after a dead connection.
func providerHTTP2Health() *http.HTTP2Config {
	return &http.HTTP2Config{
		SendPingTimeout: 15 * time.Second,
		PingTimeout:     10 * time.Second,
	}
}
