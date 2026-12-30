package packagesuites

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Shard is PACKAGE_SUITES_SHARD, 1-based.
type Shard struct{ Index, Total int }

var shardPattern = regexp.MustCompile(`^(\d+)/(\d+)$`)

var wholeNumber = regexp.MustCompile(`^\d+$`)

// ParseShard reads `<index>/<total>`. Empty means one shard holding everything; a malformed
// value is an error, never a silent whole run on every leg.
func ParseShard(value string) (Shard, error) {
	if value == "" {
		return Shard{Index: 1, Total: 1}, nil
	}
	match := shardPattern.FindStringSubmatch(strings.TrimSpace(value))
	if match != nil {
		index, err1 := strconv.Atoi(match[1])
		total, err2 := strconv.Atoi(match[2])
		if err1 == nil && err2 == nil && index >= 1 && total >= 1 && index <= total {
			return Shard{Index: index, Total: total}, nil
		}
	}
	return Shard{}, invalid("PACKAGE_SUITES_SHARD='%s' is not '<index>/<total>' with 1 <= index <= total.", value)
}

// ParseOnly reads PACKAGE_SUITES_ONLY, the JSON list of projects a pull request reaches. Empty
// means every package (nil); a malformed value is an error, never a silent whole or empty run.
func ParseOnly(value string) (map[string]bool, error) {
	if strings.TrimSpace(value) == "" {
		return nil, nil
	}
	var parsed []any
	err := json.Unmarshal([]byte(value), &parsed)
	only := make(map[string]bool, len(parsed))
	for _, name := range parsed {
		text, ok := name.(string)
		if !ok {
			err = invalid("not a string: %v", name)
			break
		}
		only[text] = true
	}
	if err != nil || parsed == nil {
		return nil, invalid("PACKAGE_SUITES_ONLY is not a JSON list of project names: '%s'.", value)
	}
	return only, nil
}

// ParseConcurrency reads PACKAGE_SUITES_CONCURRENCY. Empty means one suite at a time.
func ParseConcurrency(value string) (int, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 1, nil
	}
	parsed, err := strconv.Atoi(trimmed)
	if !wholeNumber.MatchString(trimmed) || err != nil || parsed < 1 {
		return 0, invalid("PACKAGE_SUITES_CONCURRENCY='%s' is not a positive whole number.", value)
	}
	return parsed, nil
}

// ParseFirstShardSeconds reads PACKAGE_SUITES_FIRST_SHARD_SECONDS, what shard 1 runs after
// the suites. Empty means nothing.
func ParseFirstShardSeconds(value string) (float64, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0, nil
	}
	parsed, err := strconv.ParseFloat(trimmed, 64)
	if !wholeNumber.MatchString(trimmed) || err != nil {
		return 0, invalid("PACKAGE_SUITES_FIRST_SHARD_SECONDS='%s' is not a whole number of seconds.", value)
	}
	return parsed, nil
}

// invalidValue is a refused environment value; its message is printed as an ::error:: annotation.
type invalidValue struct{ message string }

func (e invalidValue) Error() string { return e.message }

func invalid(format string, args ...any) error {
	return invalidValue{message: fmt.Sprintf(format, args...)}
}
