package outboundsim

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// slackChannel is one channel of the seeded workspace, in conversations.list's shape.
type slackChannel struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	IsChannel  bool   `json:"is_channel"`
	IsMember   bool   `json:"is_member"`
	IsArchived bool   `json:"is_archived"`
}

// slackWorkspace is the one Slack team outboundsim answers for.
type slackWorkspace struct {
	team, teamID, user, userID, appName string
	channels                            []slackChannel
	hookNames                           map[string]string
	mu                                  sync.Mutex
	seq                                 int
	history                             map[string][]*slackMessage // channel id -> top-level messages
	hooks                               map[string][]*slackMessage // webhook bot id -> posts
}

// channel finds a channel by id, name or #name.
func (w *slackWorkspace) channel(ref string) (slackChannel, bool) {
	ref = strings.TrimPrefix(ref, "#")
	for _, ch := range w.channels {
		if ref != "" && (ch.ID == ref || ch.Name == ref) {
			return ch, true
		}
	}
	return slackChannel{}, false
}

// listed is the channels conversations.list shows: an archived one is postable by id, not listed.
func (w *slackWorkspace) listed() []slackChannel {
	out := make([]slackChannel, 0, len(w.channels))
	for _, ch := range w.channels {
		if !ch.IsArchived {
			out = append(out, ch)
		}
	}
	return out
}

// nextTS is a message timestamp, unique for the life of the server.
func (w *slackWorkspace) nextTS(now time.Time) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.seq++
	return fmt.Sprintf("%d.%06d", now.Unix(), w.seq)
}

var slackMethods = map[string]bool{
	"chat.postMessage": true, "chat.update": true, "chat.delete": true, "conversations.list": true,
	"conversations.history": true, "conversations.replies": true, "auth.test": true,
}

func (s *Server) handleSlackWebhook(w http.ResponseWriter, r *http.Request) {
	c, ok := readCall(w, r, ChannelSlackWebhook, r.URL.Path)
	if !ok {
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(c.body, &payload); err != nil || payload == nil {
		s.finish(w, c, textReply(http.StatusBadRequest, "invalid_payload"))
		return
	}
	c.parsed = pick(payload, "text", "blocks", "attachments")
	text, _ := payload["text"].(string)
	post := &slackMessage{TS: s.slack.nextTS(s.now()), Text: text, Blocks: payload["blocks"], Attachments: payload["attachments"]}
	c.commit = func() { s.slack.storeHook(r.PathValue("bot"), post) }
	s.finish(w, c, textReply(http.StatusOK, "ok"))
}

func (s *Server) handleSlackAPI(w http.ResponseWriter, r *http.Request) {
	method := r.PathValue("method")
	c, ok := readCall(w, r, ChannelSlackAPI, method)
	if !ok {
		return
	}
	args, isJSON := parseSlackArgs(c.body)
	token := slackToken(r.Header, args)
	if _, has := args["token"]; has {
		args["token"] = redacted
		c.body = encodeSlackArgs(args, isJSON)
	}
	// A GET (or a POST) may carry its arguments in the query; the body wins.
	for key, v := range r.URL.Query() {
		if _, has := args[key]; !has {
			args[key] = v[0]
		}
	}
	if token == "" {
		token = slackToken(r.Header, args)
	}
	c.parsed = pick(args, "channel", "text", "blocks", "attachments", "ts", "thread_ts", "metadata")
	delete(args, "token")
	c.parsed["method"] = method
	natural, commit := s.slackAnswer(method, token, args)
	c.commit = commit
	s.finish(w, c, natural)
}

// parseSlackArgs reads a Web API body, JSON or form-encoded, and says which.
func parseSlackArgs(body []byte) (map[string]any, bool) {
	args := map[string]any{}
	if json.Unmarshal(body, &args) == nil {
		if args == nil {
			args = map[string]any{}
		}
		return args, true
	}
	args = map[string]any{}
	if values, err := url.ParseQuery(string(body)); err == nil {
		for key, v := range values {
			args[key] = v[0]
		}
	}
	return args, false
}

func encodeSlackArgs(args map[string]any, isJSON bool) []byte {
	if isJSON {
		encoded, _ := json.Marshal(args)
		return encoded
	}
	values := url.Values{}
	for key, v := range args {
		values.Set(key, fmt.Sprint(v))
	}
	return []byte(values.Encode())
}

// slackToken is the bearer token, or the token argument older clients send.
func slackToken(h http.Header, args map[string]any) string {
	if token, ok := strings.CutPrefix(h.Get("Authorization"), "Bearer "); ok && token != "" {
		return token
	}
	token, _ := args["token"].(string)
	return token
}

func slackError(code string) reply {
	return jsonReply(http.StatusOK, map[string]any{"ok": false, "error": code})
}

// slackAnswer answers as Slack does: HTTP 200 with ok false and an error code. A write
// returns the change to make, which the caller makes only when no fault took the call.
func (s *Server) slackAnswer(method, token string, args map[string]any) (reply, func()) {
	switch {
	case !slackMethods[method]:
		return slackError("unknown_method"), nil
	case token == "":
		return slackError("not_authed"), nil
	case strings.Contains(token, "revoked"):
		return slackError("token_revoked"), nil
	case strings.Contains(token, "invalid"):
		return slackError("invalid_auth"), nil
	}
	switch method {
	case "auth.test":
		return jsonReply(http.StatusOK, map[string]any{
			"ok": true, "url": "https://outboundsim.slack.com/", "team": s.slack.team, "team_id": s.slack.teamID,
			"user": s.slack.user, "user_id": s.slack.userID, "bot_id": slackBotID,
		}), nil
	case "conversations.list":
		return jsonReply(http.StatusOK, map[string]any{
			"ok": true, "channels": s.slack.listed(), "response_metadata": map[string]string{"next_cursor": ""},
		}), nil
	case "conversations.history":
		return s.slackHistory(args), nil
	case "conversations.replies":
		return s.slackReplies(args), nil
	}
	// A token containing "lapsed" was revoked after it connected: checks pass, writes fail.
	if strings.Contains(token, "lapsed") {
		return slackError("token_revoked"), nil
	}
	ch, found := s.slack.channel(argString(args, "channel"))
	switch {
	case !found:
		return slackError("channel_not_found"), nil
	case ch.IsArchived:
		return slackError("is_archived"), nil
	}
	switch method {
	case "chat.update":
		return s.slackUpdate(ch, args)
	case "chat.delete":
		return s.slackDelete(ch, args)
	}
	return s.slackPost(ch, args)
}

// slackPost answers a chat.postMessage; a thread_ts makes it a reply on that thread.
func (s *Server) slackPost(ch slackChannel, args map[string]any) (reply, func()) {
	content, code := readContent(args)
	switch {
	case code != "":
		return slackError(code), nil
	case content.text == "" && content.blocks == nil && content.attachments == nil:
		return slackError("no_text"), nil
	}
	msg := &slackMessage{Text: content.text, Blocks: content.blocks, Attachments: content.attachments, Metadata: content.metadata}
	if threadTS := argString(args, "thread_ts"); threadTS != "" {
		if msg.ThreadTS = s.slack.threadOf(ch.ID, threadTS); msg.ThreadTS == "" {
			return slackError("thread_not_found"), nil
		}
	}
	msg.TS = s.slack.nextTS(s.now())
	return jsonReply(http.StatusOK, map[string]any{
		"ok": true, "channel": ch.ID, "ts": msg.TS, "message": s.slack.wire(msg, true),
	}), func() { s.slack.store(ch.ID, msg) }
}

// slackUpdate answers a chat.update: what it sends replaces, what it leaves out stays, as Slack does.
func (s *Server) slackUpdate(ch slackChannel, args map[string]any) (reply, func()) {
	content, code := readContent(args)
	switch {
	case code != "":
		return slackError(code), nil
	case !content.hasText && !content.hasBlocks && !content.hasAttachments:
		return slackError("no_text"), nil
	}
	ts := argString(args, "ts")
	edited := s.slack.nextTS(s.now())
	s.slack.mu.Lock()
	defer s.slack.mu.Unlock()
	current, _ := s.slack.findLocked(ch.ID, ts)
	if current == nil {
		return slackError("message_not_found"), nil
	}
	next := *current
	content.applyTo(&next, edited)
	answer := jsonReply(http.StatusOK, map[string]any{
		"ok": true, "channel": ch.ID, "ts": ts, "text": next.Text, "message": s.slack.wire(&next, true),
	})
	return answer, func() {
		s.slack.mu.Lock()
		defer s.slack.mu.Unlock()
		if m, _ := s.slack.findLocked(ch.ID, ts); m != nil {
			content.applyTo(m, edited)
		}
	}
}

// applyTo sets only the fields the update sent, so a concurrent update's fields survive the commit.
func (c slackContent) applyTo(m *slackMessage, edited string) {
	m.EditedTS = edited
	if c.hasText {
		m.Text = c.text
	}
	if c.hasBlocks {
		m.Blocks = c.blocks
	}
	if c.hasAttachments {
		m.Attachments = c.attachments
	}
	if c.hasMet {
		m.Metadata = c.metadata
	}
}

// slackDelete answers a chat.delete.
func (s *Server) slackDelete(ch slackChannel, args map[string]any) (reply, func()) {
	ts := argString(args, "ts")
	s.slack.mu.Lock()
	found, _ := s.slack.findLocked(ch.ID, ts)
	s.slack.mu.Unlock()
	if found == nil {
		return slackError("message_not_found"), nil
	}
	return jsonReply(http.StatusOK, map[string]any{"ok": true, "channel": ch.ID, "ts": ts}),
		func() { s.slack.remove(ch.ID, ts) }
}
