//go:build linux

package codeblock

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestEndpointAddress_NamesThePortAsTheRunnerDoes(t *testing.T) {
	for endpoint, want := range map[string]string{
		"http://127.0.0.1:05560":      "127.0.0.1:5560",
		"http://127.0.0.1:5560/api":   "127.0.0.1:5560",
		"https://langwatch.example":   "langwatch.example:443",
		"http://langwatch.example":    "langwatch.example:80",
		"http://langwatch.example:81": "langwatch.example:81",
		"not a url with a host":       "",
	} {
		_, address := endpointAddress(endpoint)
		assert.Equal(t, want, address, endpoint)
	}
}
