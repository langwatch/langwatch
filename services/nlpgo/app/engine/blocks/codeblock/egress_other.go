//go:build !linux

// No egress proxy off Linux: there is no seccomp there either, so a developer's
// macOS checkout runs code blocks with the host's own network.
package codeblock

type egressProxy struct{}

func newEgressProxy(Options, string) (*egressProxy, error) { return nil, nil }

func (p *egressProxy) socketName() string { return "" }

func (p *egressProxy) close() {}

func (p *egressProxy) openRun(*runSlot) (string, func(), error) { return "", func() {}, nil }

// confinementAvailable reports false off Linux: no seccomp filter can be installed.
func confinementAvailable() bool { return false }
