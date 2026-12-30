package outboundsim

import (
	"net/http"
	"slices"
	"sort"
)

// slackMaxMessages bounds each channel's messages, each thread's replies and each webhook's posts.
const slackMaxMessages = 1000

const (
	slackBotID = "B0SIM"
	slackAppID = "A0SIM"
)

// slackMessage is one message a channel or webhook holds, as the console reads it.
type slackMessage struct {
	TS          string          `json:"ts"`
	Text        string          `json:"text"`
	Blocks      any             `json:"blocks,omitempty"`
	Attachments any             `json:"attachments,omitempty"`
	Metadata    map[string]any  `json:"metadata,omitempty"`
	ThreadTS    string          `json:"threadTs,omitempty"`
	EditedTS    string          `json:"editedTs,omitempty"`
	Replies     []*slackMessage `json:"replies,omitempty"`
}

// clone copies m and its replies, so it can be encoded after the lock is let go.
func (m *slackMessage) clone() *slackMessage {
	out := *m
	out.Replies = make([]*slackMessage, len(m.Replies))
	for i, r := range m.Replies {
		out.Replies[i] = r.clone()
	}
	return &out
}

// insertByTS places m by its timestamp: two posts built at once can reach the store out of order.
func insertByTS(list []*slackMessage, m *slackMessage) []*slackMessage {
	at, _ := parseSlackTS(m.TS)
	i := len(list)
	for i > 0 {
		prev, _ := parseSlackTS(list[i-1].TS)
		if !at.before(prev) {
			break
		}
		i--
	}
	list = slices.Insert(list, i, m)
	if len(list) > slackMaxMessages {
		list = list[len(list)-slackMaxMessages:]
	}
	return list
}

func boundedAppend(list []*slackMessage, m *slackMessage) []*slackMessage {
	list = append(list, m)
	if len(list) > slackMaxMessages {
		list = list[len(list)-slackMaxMessages:]
	}
	return list
}

// wire is m in the Web API's shape; metadata only when asked, as include_all_metadata does.
func (w *slackWorkspace) wire(m *slackMessage, withMeta bool) map[string]any {
	out := map[string]any{
		"type": "message", "user": w.userID, "bot_id": slackBotID, "app_id": slackAppID,
		"team": w.teamID, "text": m.Text, "ts": m.TS,
	}
	if m.Blocks != nil {
		out["blocks"] = m.Blocks
	}
	if m.Attachments != nil {
		out["attachments"] = m.Attachments
	}
	if m.ThreadTS != "" {
		out["thread_ts"], out["parent_user_id"] = m.ThreadTS, w.userID
	}
	if n := len(m.Replies); n > 0 {
		out["thread_ts"], out["reply_count"], out["reply_users_count"] = m.TS, n, 1
		out["reply_users"], out["latest_reply"] = []string{w.userID}, m.Replies[n-1].TS
	}
	if m.EditedTS != "" {
		out["edited"] = map[string]string{"user": w.userID, "ts": m.EditedTS}
	}
	if withMeta && m.Metadata != nil {
		out["metadata"] = m.Metadata
	}
	return out
}

// findLocked is the message at ts in channel and, for a reply, its parent.
func (w *slackWorkspace) findLocked(channel, ts string) (msg, parent *slackMessage) {
	for _, m := range w.history[channel] {
		if m.TS == ts {
			return m, nil
		}
		for _, r := range m.Replies {
			if r.TS == ts {
				return r, m
			}
		}
	}
	return nil, nil
}

// threadOf is the top-level ts a thread_ts names (a reply's names its parent), "" if none.
func (w *slackWorkspace) threadOf(channel, ts string) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	msg, parent := w.findLocked(channel, ts)
	switch {
	case parent != nil:
		return parent.TS
	case msg != nil:
		return msg.TS
	}
	return ""
}

// store keeps m in channel: top-level, or as a reply on the parent its ThreadTS names.
func (w *slackWorkspace) store(channel string, m *slackMessage) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if m.ThreadTS == "" {
		w.history[channel] = insertByTS(w.history[channel], m)
		return
	}
	if parent, _ := w.findLocked(channel, m.ThreadTS); parent != nil {
		parent.Replies = insertByTS(parent.Replies, m)
	}
}

// remove deletes the message at ts with its replies; Slack would leave a tombstone, no reader here needs it.
func (w *slackWorkspace) remove(channel, ts string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	list := w.history[channel]
	for i, m := range list {
		if m.TS == ts {
			w.history[channel] = append(list[:i:i], list[i+1:]...)
			return
		}
		for j, r := range m.Replies {
			if r.TS == ts {
				m.Replies = append(m.Replies[:j:j], m.Replies[j+1:]...)
				return
			}
		}
	}
}

func (w *slackWorkspace) storeHook(bot string, m *slackMessage) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.hooks[bot] = boundedAppend(w.hooks[bot], m)
}

// slackHistory answers conversations.history: top-level messages, newest first.
func (s *Server) slackHistory(args map[string]any) reply {
	ch, found := s.slack.channel(argString(args, "channel"))
	if !found {
		return slackError("channel_not_found")
	}
	p, code := readPage(args, 100)
	if code != "" {
		return slackError(code)
	}
	s.slack.mu.Lock()
	defer s.slack.mu.Unlock()
	list := s.slack.history[ch.ID]
	page, more := []map[string]any{}, false
	for i := len(list) - 1; i >= 0; i-- {
		if !p.admits(list[i].TS, true) {
			continue
		}
		if len(page) == p.limit {
			more = true
			break
		}
		page = append(page, s.slack.wire(list[i], p.withMeta))
	}
	return pageReply(page, more)
}

// slackReplies answers conversations.replies: the parent on the first page whatever the window, as Slack does, then its replies.
func (s *Server) slackReplies(args map[string]any) reply {
	ch, found := s.slack.channel(argString(args, "channel"))
	if !found {
		return slackError("channel_not_found")
	}
	p, code := readPage(args, 1000)
	if code != "" {
		return slackError(code)
	}
	s.slack.mu.Lock()
	defer s.slack.mu.Unlock()
	msg, parent := s.slack.findLocked(ch.ID, argString(args, "ts"))
	if msg == nil {
		return slackError("thread_not_found")
	}
	if parent != nil {
		msg = parent
	}
	page, more := []map[string]any{}, false
	if p.after == nil {
		page = append(page, s.slack.wire(msg, p.withMeta))
	}
	for _, r := range msg.Replies {
		if !p.admits(r.TS, false) {
			continue
		}
		if len(page) == p.limit {
			more = true
			break
		}
		page = append(page, s.slack.wire(r, p.withMeta))
	}
	return pageReply(page, more)
}

// slackChannelView is one channel or webhook the console lists.
type slackChannelView struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Archived bool   `json:"archived"`
	Messages int    `json:"messages"`
	LastTS   string `json:"lastTs,omitempty"`
}

// counted is v with list's count and newest ts.
func counted(v slackChannelView, list []*slackMessage) slackChannelView {
	v.Messages = len(list)
	if len(list) > 0 {
		v.LastTS = list[len(list)-1].TS
	}
	return v
}

// views lists every channel, then every webhook path that has had a post, by id.
func (w *slackWorkspace) views() []slackChannelView {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := make([]slackChannelView, 0, len(w.channels)+len(w.hooks))
	for _, ch := range w.channels {
		out = append(out, counted(slackChannelView{ID: ch.ID, Name: ch.Name, Kind: "channel", Archived: ch.IsArchived}, w.history[ch.ID]))
	}
	bots := make([]string, 0, len(w.hooks))
	for bot := range w.hooks {
		bots = append(bots, bot)
	}
	sort.Strings(bots)
	for _, bot := range bots {
		out = append(out, counted(slackChannelView{ID: bot, Name: w.hookName(bot), Kind: "webhook"}, w.hooks[bot]))
	}
	return out
}

// hookName is the channel a webhook path posts to in haven's overlay, else the path's bot id.
func (w *slackWorkspace) hookName(bot string) string {
	if name, ok := w.hookNames[bot]; ok {
		return name
	}
	return bot
}

// conversation is one channel or webhook's view and its messages, oldest first, copied.
func (w *slackWorkspace) conversation(id string) (slackChannelView, []*slackMessage, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	var view slackChannelView
	var list []*slackMessage
	if ch, ok := w.channelLocked(id); ok {
		list = w.history[ch.ID]
		view = counted(slackChannelView{ID: ch.ID, Name: ch.Name, Kind: "channel", Archived: ch.IsArchived}, list)
	} else if hook, ok := w.hooks[id]; ok {
		list = hook
		view = counted(slackChannelView{ID: id, Name: w.hookName(id), Kind: "webhook"}, list)
	} else {
		return view, nil, false
	}
	out := make([]*slackMessage, len(list))
	for i, m := range list {
		out[i] = m.clone()
	}
	return view, out, true
}

// clear forgets the messages of one channel or webhook, or of all when id is "".
func (w *slackWorkspace) clear(id string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if id == "" {
		w.history, w.hooks = map[string][]*slackMessage{}, map[string][]*slackMessage{}
		return true
	}
	if ch, ok := w.channelLocked(id); ok {
		delete(w.history, ch.ID)
		return true
	}
	_, ok := w.hooks[id]
	delete(w.hooks, id)
	return ok
}

func (w *slackWorkspace) channelLocked(id string) (slackChannel, bool) {
	for _, ch := range w.channels {
		if ch.ID == id {
			return ch, true
		}
	}
	return slackChannel{}, false
}

func (s *Server) handleSlackChannels(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"app": s.slack.appName, "channels": s.slack.views()})
}

func (s *Server) handleSlackConversation(w http.ResponseWriter, r *http.Request) {
	view, messages, ok := s.slack.conversation(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusNotFound, "no Slack channel or webhook "+r.PathValue("id"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"app": s.slack.appName, "channel": view, "messages": messages})
}

func (s *Server) handleClearSlack(w http.ResponseWriter, r *http.Request) {
	if !s.slack.clear(r.PathValue("id")) {
		writeError(w, http.StatusNotFound, "no Slack channel or webhook "+r.PathValue("id"))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
