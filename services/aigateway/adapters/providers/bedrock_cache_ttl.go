package providers

import (
	"bytes"
	"context"
	"fmt"
	"regexp"
	"strconv"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

const hourCacheTTL = "1h"

// claudeVersionPattern captures major and one-digit minor; a date suffix such as
// claude-sonnet-4-20250514 has no minor.
var claudeVersionPattern = regexp.MustCompile(`claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d)(?:\D|$))?`)

// withAcceptedCacheLifetimes removes the TTL from cache_control when the Bedrock
// model takes none: Nova answers 400 even to the default "5m", and older Claude
// models to "1h". Without one they cache for the default lifetime. The model is
// the one the credential on ctx deploys under this name.
func withAcceptedCacheLifetimes(ctx context.Context, target policyTarget, body []byte) ([]byte, error) {
	if target.provider != bfschemas.Bedrock || !bytes.Contains(body, []byte("cache_control")) {
		return body, nil
	}
	if converseCacheFor(target.model, bedrockModelID(target.model, credentialFromContext(ctx))).hour {
		return body, nil
	}
	root := gjson.ParseBytes(body)
	var err error
	for _, field := range []string{"tools", "system", "messages"} {
		for _, path := range cacheLifetimePaths(root.Get(field), field) {
			if body, err = sjson.DeleteBytes(body, path); err != nil {
				return nil, fmt.Errorf("remove cache ttl: %w", err)
			}
		}
	}
	return body, nil
}

// cacheLifetimePaths lists where the items state a cache lifetime. Messages hold
// parts, and tool results hold parts of their own.
func cacheLifetimePaths(items gjson.Result, path string) []string {
	if !items.IsArray() {
		return nil
	}
	var paths []string
	for i, item := range items.Array() {
		itemPath := path + "." + strconv.Itoa(i)
		if item.Get("cache_control.ttl").Exists() {
			paths = append(paths, itemPath+".cache_control.ttl")
		}
		paths = append(paths, cacheLifetimePaths(item.Get("content"), itemPath+".content")...)
	}
	return paths
}

// bedrockModelTakesHourCache reports whether Bedrock accepts an hour-long TTL on
// a model: Claude Opus, Sonnet and Haiku 4.5 and later. A model it refuses would
// fail the request with a 400, so any other id keeps the default lifetime.
func bedrockModelTakesHourCache(model string) bool {
	match := claudeVersionPattern.FindStringSubmatch(model)
	if match == nil {
		return false
	}
	major, err := strconv.Atoi(match[1])
	if err != nil {
		return false
	}
	minor, _ := strconv.Atoi(match[2])
	return major > 4 || (major == 4 && minor >= 5)
}
