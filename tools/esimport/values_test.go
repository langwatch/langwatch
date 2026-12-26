package esimport

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestDecodeJSONRefusesTextAfterTheValue(t *testing.T) {
	for _, raw := range []string{"[1]]", "[1]}", "[1] note", "{} {}"} {
		_, err := decodeJSON([]byte(raw))
		require.Error(t, err, raw)
	}
	decoded, err := decodeJSON([]byte(" [1] \n"))
	require.NoError(t, err)
	assert.Len(t, decoded, 1)

	kept := traceReader{}.value(object{"type": "json", "value": "[1]]"})
	assert.Equal(t, object{"type": "raw", "value": "[1]]"}, kept)
}
