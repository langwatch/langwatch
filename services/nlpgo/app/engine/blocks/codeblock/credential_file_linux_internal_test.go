//go:build linux

package codeblock

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// @scenario "a credential file path that is not a regular file neither blocks the engine nor disables code blocks"
func TestFileReadable_OnlyARegularFileCountsAndNoneBlocks(t *testing.T) {
	dir := t.TempDir()
	regular := filepath.Join(dir, "token")
	require.NoError(t, os.WriteFile(regular, []byte("token"), 0o600))
	link := filepath.Join(dir, "link")
	require.NoError(t, os.Symlink(regular, link))
	fifo := filepath.Join(dir, "fifo")
	require.NoError(t, syscall.Mkfifo(fifo, 0o600))

	assert.True(t, fileReadable(regular))
	assert.True(t, fileReadable(link), "mounted tokens are symlinks")
	assert.False(t, fileReadable(dir))
	assert.False(t, fileReadable(filepath.Join(dir, "missing")))

	done := make(chan bool, 1)
	go func() { done <- fileReadable(fifo) }()
	select {
	case readable := <-done:
		assert.False(t, readable)
	case <-time.After(5 * time.Second):
		t.Fatal("a FIFO with no writer blocked the credential file check")
	}
}
