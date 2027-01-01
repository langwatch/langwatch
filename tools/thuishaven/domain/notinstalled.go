package domain

// NotInstalledError says this machine has nothing for haven to run a shared
// server with, unlike a server that is there and cannot be used. `haven up`
// goes on with the URL in .env for the first and refuses to start for the second.
type NotInstalledError struct{ Cause error }

func (e *NotInstalledError) Error() string { return e.Cause.Error() }
func (e *NotInstalledError) Unwrap() error { return e.Cause }
