package httpblock

import (
	"context"
	"net"
	"testing"

	"github.com/stretchr/testify/require"
)

// @scenario "A workflow HTTP call to a name that does not resolve is refused like a private address"
func TestCheckName_ACancelledCheckKeepsTheContextError(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	opts := SSRFOptions{Resolver: func(host string) ([]net.IP, error) {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}}

	err := checkName(ctx, "nowhere.example.com", opts)
	require.ErrorIs(t, err, context.Canceled)
	require.NotErrorIs(t, err, ErrSSRFBlocked)
}
