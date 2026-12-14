package outboundsim

import (
	"encoding/base64"
	"net/http"
	"strconv"
	"strings"
)

// slackTime is a message timestamp, compared as seconds then microseconds.
type slackTime struct{ sec, micro int64 }

func parseSlackTS(s string) (slackTime, bool) {
	whole, frac, _ := strings.Cut(s, ".")
	sec, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return slackTime{}, false
	}
	// Every fraction digit is checked before the cut, so "1.000001junk" stays malformed.
	if strings.TrimLeft(frac, "0123456789") != "" {
		return slackTime{}, false
	}
	if len(frac) > 6 {
		frac = frac[:6]
	}
	var micro int64
	if frac != "" {
		if micro, err = strconv.ParseInt(frac+strings.Repeat("0", 6-len(frac)), 10, 64); err != nil {
			return slackTime{}, false
		}
	}
	return slackTime{sec, micro}, true
}

func (a slackTime) before(b slackTime) bool {
	return a.sec < b.sec || (a.sec == b.sec && a.micro < b.micro)
}

// slackWindow is oldest and latest, exclusive unless inclusive is set, as Slack reads them.
type slackWindow struct {
	oldest, latest       slackTime
	hasLatest, inclusive bool
}

func (win slackWindow) holds(ts string) bool {
	t, ok := parseSlackTS(ts)
	if !ok {
		return false
	}
	if win.inclusive {
		return !t.before(win.oldest) && (!win.hasLatest || !win.latest.before(t))
	}
	return win.oldest.before(t) && (!win.hasLatest || t.before(win.latest))
}

// slackPage is what conversations.history and conversations.replies read from their arguments.
type slackPage struct {
	window   slackWindow
	after    *slackTime
	limit    int
	withMeta bool
}

// readPage reads the bounds, cursor, limit and metadata flag, or names Slack's error.
func readPage(args map[string]any, defaultLimit int) (slackPage, string) {
	p := slackPage{limit: defaultLimit, withMeta: argBool(args, "include_all_metadata")}
	var code string
	if p.window, code = readWindow(args); code != "" {
		return p, code
	}
	if cursor := argString(args, "cursor"); cursor != "" {
		decoded, err := base64.StdEncoding.DecodeString(cursor)
		ts, cut := strings.CutPrefix(string(decoded), "next_ts:")
		t, ok := parseSlackTS(ts)
		if err != nil || !cut || !ok {
			return p, "invalid_cursor"
		}
		p.after = &t
	}
	if n, err := strconv.Atoi(argString(args, "limit")); err == nil && n > 0 {
		p.limit = min(n, 999)
	}
	return p, ""
}

func readWindow(args map[string]any) (slackWindow, string) {
	win := slackWindow{inclusive: argBool(args, "inclusive")}
	if raw := argString(args, "oldest"); raw != "" {
		t, ok := parseSlackTS(raw)
		if !ok {
			return win, "invalid_ts_oldest"
		}
		win.oldest = t
	}
	if raw := argString(args, "latest"); raw != "" {
		t, ok := parseSlackTS(raw)
		if !ok {
			return win, "invalid_ts_latest"
		}
		win.latest, win.hasLatest = t, true
	}
	return win, ""
}

// admits says whether a message at ts is on this page: in the window and past the cursor.
func (p slackPage) admits(ts string, newestFirst bool) bool {
	if !p.window.holds(ts) {
		return false
	}
	if p.after == nil {
		return true
	}
	t, _ := parseSlackTS(ts)
	if newestFirst {
		return t.before(*p.after)
	}
	return p.after.before(t)
}

func pageReply(messages []map[string]any, more bool) reply {
	next := ""
	if more && len(messages) > 0 {
		last, _ := messages[len(messages)-1]["ts"].(string)
		next = base64.StdEncoding.EncodeToString([]byte("next_ts:" + last))
	}
	return jsonReply(http.StatusOK, map[string]any{
		"ok": true, "messages": messages, "has_more": more,
		"response_metadata": map[string]string{"next_cursor": next},
	})
}
