package spendemitter

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/adapters/controlplane"
)

// @scenario "the gateway drops an idle control plane connection before the control plane does"
func TestIngestClient_DropsIdleConnectionsBeforeTheControlPlane(t *testing.T) {
	client, err := NewIngestClient("http://control-plane.test", nil)
	require.NoError(t, err)

	transport, ok := client.client.Transport.(*http.Transport)

	require.True(t, ok)
	assert.Equal(t, controlplane.IdleConnTimeout, transport.IdleConnTimeout)
}
