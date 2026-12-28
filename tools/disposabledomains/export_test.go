package disposabledomains

import "testing"

// MailServersVia is PublicMailServers asking the given resolvers instead of the public ones.
func MailServersVia(t *testing.T, resolvers ...string) MailServers {
	t.Helper()
	saved := publicResolvers
	publicResolvers = resolvers
	t.Cleanup(func() { publicResolvers = saved })
	return PublicMailServers
}
