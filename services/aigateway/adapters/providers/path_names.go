package providers

import (
	"net/url"
	"strings"
)

// pathNameDecodes is how often a name may be percent-encoded on top of itself.
const pathNameDecodes = 3

// unsafePathName reports a name that would change the URL it is put in. It is
// read as the server reads it, after the path was decoded and its dot segments
// resolved, so an encoded ARN stays a name and an encoded dot segment does not.
func unsafePathName(name string) bool {
	for range pathNameDecodes {
		if changesPath(name) {
			return true
		}
		decoded, err := url.PathUnescape(name)
		if err != nil || decoded == name {
			return err != nil
		}
		name = decoded
	}
	return true
}

func changesPath(name string) bool {
	for _, r := range name {
		if r < ' ' || r == 0x7f || strings.ContainsRune(`\?#`, r) {
			return true
		}
	}
	for _, segment := range strings.Split(name, "/") {
		if segment = strings.TrimSpace(segment); segment == "." || segment == ".." {
			return true
		}
	}
	return false
}
