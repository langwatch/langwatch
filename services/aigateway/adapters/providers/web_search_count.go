package providers

import (
	"strings"

	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// statedWebSearches is the search count a provider body states itself:
// Anthropic's usage.server_tool_use.web_search_requests, or the queries Gemini
// lists in its candidates' groundingMetadata. ok is false when it states none.
func statedWebSearches(body []byte) (int, bool) {
	var tally searchTally
	tally.read(body, true)
	return tally.stated()
}

// searchTally gathers the search count the raw events of one answer state.
// Anthropic repeats a running total, so the largest is kept; Gemini lists its
// queries, which may repeat or arrive in parts, so the queries themselves are kept.
type searchTally struct {
	count     int
	counted   bool
	queries   map[string]struct{}
	perPrompt bool
}

// read takes rawResponseBytes' two results as they are: held is false when
// the engine kept no provider bytes.
func (s *searchTally) read(raw []byte, held bool) {
	if held {
		s.take(func(path string) gjson.Result { return gjson.GetBytes(raw, path) })
	}
}

// readEvent reads one stream event's raw payload. Bifrost holds a streamed
// event as a string, which is read in place rather than copied per chunk.
func (s *searchTally) readEvent(raw any) {
	if event, ok := raw.(string); ok {
		s.take(func(path string) gjson.Result { return gjson.Get(event, path) })
		return
	}
	s.read(extractRawResponseBytes(raw))
}

func (s *searchTally) take(get func(path string) gjson.Result) {
	for _, path := range []string{"usage.server_tool_use.web_search_requests", "message.usage.server_tool_use.web_search_requests"} {
		if n := get(path); n.Type == gjson.Number {
			s.count, s.counted = max(s.count, max(int(n.Int()), 0)), true
			return
		}
	}
	if model := get("modelVersion").String(); model != "" {
		s.perPrompt = geminiBillsPerPrompt(model)
	}
	get("candidates.#.groundingMetadata.webSearchQueries|@flatten").ForEach(func(_, query gjson.Result) bool {
		if q := strings.TrimSpace(query.String()); q != "" {
			if s.queries == nil {
				s.queries = map[string]struct{}{}
			}
			s.queries[q] = struct{}{}
		}
		return true
	})
}

// stated is the count the events stated. For Gemini it is the unique non-empty
// queries the answer lists, or one per grounded prompt on the older models;
// Google's bill can be higher, as it also bills queries the answer leaves out.
func (s *searchTally) stated() (int, bool) {
	switch {
	case s.counted:
		return s.count, true
	case len(s.queries) > 0 && s.perPrompt:
		return 1, true
	case len(s.queries) > 0:
		return len(s.queries), true
	}
	return 0, false
}

// settle puts the stated count on the usage; without one the engine's stands.
func (s *searchTally) settle(u domain.Usage) domain.Usage {
	if n, ok := s.stated(); ok {
		u.WebSearchRequests = n
	}
	return u
}

// geminiBillsPerPrompt reports whether Google bills a grounded answer from
// this model once per prompt (Gemini 2.5 and older) rather than per search
// query (Gemini 3 and newer). The version is read the way bifrost reads it
// (providers/gemini/utils.go isGemini3Plus); a name it cannot place, such as
// gemini-flash-latest or a tuned endpoint, takes the newer per-query rule.
func geminiBillsPerPrompt(model string) bool {
	model = strings.ToLower(model)
	i := strings.Index(model, "gemini-")
	if i < 0 || i+len("gemini-") >= len(model) {
		return false
	}
	major := model[i+len("gemini-")]
	return major >= '0' && major <= '2'
}
