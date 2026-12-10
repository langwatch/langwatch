package outboundsim

import (
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"
)

const cardMeta = `"metadata":{"event_type":"signup_card","event_payload":{"key":"person-1"}}`

// slackCall calls a Web API method with the bearer token and answers the decoded body.
func (g *rig) slackCall(method, body string) map[string]any {
	g.t.Helper()
	return asMap(g.t, g.postAs("/api/"+method, bearer(), body).body)
}

// slackGet calls a Web API method with GET and query arguments, as packages/internal-slack does.
func (g *rig) slackGet(method string, query url.Values) map[string]any {
	g.t.Helper()
	return asMap(g.t, g.do(http.MethodGet, "/api/"+method+"?"+query.Encode(), bearer(), "").body)
}

func (g *rig) postCard(extra string) string {
	g.t.Helper()
	reply := g.slackCall("chat.postMessage", `{"channel":"C0SIGNUPS","text":"","attachments":[{"color":"#2EB67D","blocks":[{"type":"section"}]}]`+extra+`}`)
	ts, _ := reply["ts"].(string)
	if reply["ok"] != true || ts == "" {
		g.t.Fatalf("post = %v", reply)
	}
	return ts
}

func messagesOf(t *testing.T, reply map[string]any) []map[string]any {
	t.Helper()
	if reply["ok"] != true {
		t.Fatalf("reply = %v", reply)
	}
	list, _ := reply["messages"].([]any)
	out := make([]map[string]any, len(list))
	for i, m := range list {
		out[i], _ = m.(map[string]any)
	}
	return out
}

func nextCursor(reply map[string]any) string {
	meta, _ := reply["response_metadata"].(map[string]any)
	cursor, _ := meta["next_cursor"].(string)
	return cursor
}

// @scenario "chat.postMessage keeps the message, its metadata and its thread replies"
func TestSlackPostMessageKeepsMessagesAndThreads(t *testing.T) {
	g := newRig(t, Config{})
	parent := g.postCard("," + cardMeta)
	reply := g.slackCall("chat.postMessage", `{"channel":"C0SIGNUPS","text":"10:00 Held","thread_ts":"`+parent+`",`+
		`"metadata":{"event_type":"signup_card_line","event_payload":{"key":"line-1"}}}`)
	expect(t, "reply ok", reply["ok"], true)
	message, _ := reply["message"].(map[string]any)
	expect(t, "reply thread_ts", message["thread_ts"], parent)

	history := messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}, "include_all_metadata": {"true"}}))
	expect(t, "top-level messages", len(history), 1)
	expect(t, "reply_count", history[0]["reply_count"], float64(1))
	meta, _ := history[0]["metadata"].(map[string]any)
	expect(t, "event type", meta["event_type"], "signup_card")

	form := g.post("/api/chat.postMessage", url.Values{
		"token": {"xoxb-form"}, "channel": {"new-signups"}, "text": {"form"}, "blocks": {`[{"type":"divider"}]`},
	}.Encode())
	expect(t, "form ok", asMap(t, form.body)["ok"], true)
	expect(t, "messages after the form post", len(messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}}))), 2)
}

// @scenario "A Web API write that names what does not exist fails as Slack fails it"
func TestSlackWritesRefuseUnknownMessages(t *testing.T) {
	g := newRig(t, Config{})
	for name, c := range map[string]struct{ method, body, want string }{
		"reply to no thread":     {"chat.postMessage", `{"channel":"C0SIGNUPS","text":"x","thread_ts":"1.000001"}`, "thread_not_found"},
		"update no message":      {"chat.update", `{"channel":"C0SIGNUPS","ts":"1.000001","text":"x"}`, "message_not_found"},
		"delete no message":      {"chat.delete", `{"channel":"C0SIGNUPS","ts":"1.000001"}`, "message_not_found"},
		"update no channel":      {"chat.update", `{"channel":"C0NOPE","ts":"1.000001","text":"x"}`, "channel_not_found"},
		"bad metadata":           {"chat.postMessage", `{"channel":"C0SIGNUPS","text":"x","metadata":{"event_payload":{}}}`, "invalid_metadata_format"},
		"blocks not a list":      {"chat.postMessage", `{"channel":"C0SIGNUPS","blocks":{"type":"section"}}`, "invalid_blocks"},
		"replies of no thread":   {"conversations.replies", `{"channel":"C0SIGNUPS","ts":"1.000001"}`, "thread_not_found"},
		"history no channel":     {"conversations.history", `{"channel":"C0NOPE"}`, "channel_not_found"},
		"history bad cursor":     {"conversations.history", `{"channel":"C0SIGNUPS","cursor":"nope"}`, "invalid_cursor"},
		"history bad oldest":     {"conversations.history", `{"channel":"C0SIGNUPS","oldest":"soon"}`, "invalid_ts_oldest"},
		"oldest trailing junk":   {"conversations.history", `{"channel":"C0SIGNUPS","oldest":"1796810400.000001garbage"}`, "invalid_ts_oldest"},
		"latest trailing junk":   {"conversations.history", `{"channel":"C0SIGNUPS","latest":"1796810400.0000019x"}`, "invalid_ts_latest"},
		"oldest signed fraction": {"conversations.history", `{"channel":"C0SIGNUPS","oldest":"1796810400.-1"}`, "invalid_ts_oldest"},
	} {
		reply := g.slackCall(c.method, c.body)
		expect(t, name+" ok", reply["ok"], false)
		expect(t, name+" error", reply["error"], c.want)
	}
	lapsed := asMap(t, g.postAs("/api/chat.delete", map[string]string{"Authorization": "Bearer xoxb-lapsed"}, `{"channel":"C0SIGNUPS","ts":"1.1"}`).body)
	expect(t, "lapsed delete", lapsed["error"], "token_revoked")
	unauthed := asMap(t, g.do(http.MethodGet, "/api/conversations.history?channel=C0SIGNUPS", nil, "").body)
	expect(t, "history without a token", unauthed["error"], "not_authed")
}

// @scenario "chat.update edits a message in place and chat.delete removes it"
func TestSlackUpdateEditsAndDeleteRemoves(t *testing.T) {
	g := newRig(t, Config{})
	ts := g.postCard("," + cardMeta)
	reply := g.slackCall("chat.update", `{"channel":"C0SIGNUPS","ts":"`+ts+`","text":"","attachments":[{"color":"#E01E5A","blocks":[{"type":"context"}]}]}`)
	expect(t, "update ok", reply["ok"], true)
	expect(t, "update ts", reply["ts"], ts)

	history := messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}, "include_all_metadata": {"true"}}))
	attachments, _ := history[0]["attachments"].([]any)
	first, _ := attachments[0].(map[string]any)
	expect(t, "new color", first["color"], "#E01E5A")
	if history[0]["edited"] == nil {
		t.Error("the edited message has no edited mark")
	}
	if history[0]["metadata"] == nil {
		t.Error("an update that sent no metadata dropped the message's metadata")
	}

	expect(t, "delete ok", g.slackCall("chat.delete", `{"channel":"C0SIGNUPS","ts":"`+ts+`"}`)["ok"], true)
	expect(t, "after delete", len(messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}}))), 0)
	expect(t, "update after delete", g.slackCall("chat.update", `{"channel":"C0SIGNUPS","ts":"`+ts+`","text":"x"}`)["error"], "message_not_found")
}

// @scenario "conversations.history reads newest first within exclusive bounds, paged, metadata on request"
func TestSlackHistoryBoundsPagingAndMetadata(t *testing.T) {
	g := newRig(t, Config{})
	start := time.Date(2026, 10, 9, 10, 0, 0, 0, time.UTC)
	stamps := []string{}
	for i := range 4 {
		g.s.now = func() time.Time { return start.Add(time.Duration(i) * time.Minute) }
		stamps = append(stamps, g.postCard(","+cardMeta))
	}
	all := url.Values{"channel": {"C0SIGNUPS"}}
	plain := messagesOf(t, g.slackGet("conversations.history", all))
	expect(t, "newest first", plain[0]["ts"], stamps[3])
	if plain[0]["metadata"] != nil {
		t.Error("metadata came back without include_all_metadata")
	}

	minute := start.Unix()
	bounded := messagesOf(t, g.slackGet("conversations.history", url.Values{
		"channel": {"C0SIGNUPS"}, "oldest": {stamps[1]}, "latest": {fmt.Sprint(minute + 180)},
	}))
	expect(t, "within exclusive bounds", len(bounded), 1)
	expect(t, "the one inside", bounded[0]["ts"], stamps[2])

	paged := url.Values{"channel": {"C0SIGNUPS"}, "limit": {"3"}}
	first := g.slackGet("conversations.history", paged)
	expect(t, "first page", len(messagesOf(t, first)), 3)
	expect(t, "has_more", first["has_more"], true)
	paged.Set("cursor", nextCursor(first))
	second := g.slackGet("conversations.history", paged)
	rest := messagesOf(t, second)
	expect(t, "second page", len(rest), 1)
	expect(t, "oldest last", rest[0]["ts"], stamps[0])
	expect(t, "no cursor at the end", nextCursor(second), "")
}

// @scenario "conversations.replies reads the parent then its replies, paged, metadata on request"
func TestSlackRepliesParentFirstThenReplies(t *testing.T) {
	g := newRig(t, Config{})
	parent := g.postCard("," + cardMeta)
	for i := range 3 {
		g.slackCall("chat.postMessage", fmt.Sprintf(`{"channel":"C0SIGNUPS","text":"line %d","thread_ts":"%s",`+
			`"metadata":{"event_type":"signup_card_line","event_payload":{"key":"line-%d"}}}`, i, parent, i))
	}
	query := url.Values{"channel": {"C0SIGNUPS"}, "ts": {parent}, "include_all_metadata": {"true"}, "limit": {"2"}}
	first := g.slackGet("conversations.replies", query)
	page := messagesOf(t, first)
	expect(t, "parent first", page[0]["ts"], parent)
	expect(t, "then the first reply", page[1]["text"], "line 0")
	meta, _ := page[1]["metadata"].(map[string]any)
	expect(t, "reply metadata", meta["event_type"], "signup_card_line")
	query.Set("cursor", nextCursor(first))
	rest := messagesOf(t, g.slackGet("conversations.replies", query))
	expect(t, "second page", len(rest), 2)
	expect(t, "last reply", rest[1]["text"], "line 2")
}

// @scenario "A faulted Web API write changes nothing"
func TestSlackFaultedWriteChangesNothing(t *testing.T) {
	g := newRig(t, Config{})
	g.addFault(`{"channel":"slack-api","target":"chat.postMessage","status":500,"times":1}`)
	expect(t, "faulted status", g.postAs("/api/chat.postMessage", bearer(), `{"channel":"C0SIGNUPS","text":"x"}`).status, 500)
	expect(t, "messages", len(messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}}))), 0)
}

// @scenario "The console reads each channel and webhook path as Slack would draw it"
func TestSlackChannelsControlAPI(t *testing.T) {
	g := newRig(t, Config{})
	parent := g.postCard("," + cardMeta)
	g.slackCall("chat.postMessage", `{"channel":"C0SIGNUPS","text":"line","thread_ts":"`+parent+`"}`)
	g.post("/services/T0SIM/B0SIGNUPS/x", `{"text":"New sign-up"}`)

	var list struct {
		App      string             `json:"app"`
		Channels []slackChannelView `json:"channels"`
	}
	decode(t, g.do(http.MethodGet, "/_sim/api/slack/channels", nil, "").body, &list)
	expect(t, "app", list.App, "LangWatch")
	byID := map[string]slackChannelView{}
	for _, ch := range list.Channels {
		byID[ch.ID] = ch
	}
	expect(t, "signups messages", byID["C0SIGNUPS"].Messages, 1)
	expect(t, "webhook kind", byID["B0SIGNUPS"].Kind, "webhook")
	expect(t, "webhook name", byID["B0SIGNUPS"].Name, "new-signups")

	var one struct {
		Messages []slackMessage `json:"messages"`
	}
	decode(t, g.do(http.MethodGet, "/_sim/api/slack/channels/C0SIGNUPS", nil, "").body, &one)
	expect(t, "messages", len(one.Messages), 1)
	expect(t, "replies", len(one.Messages[0].Replies), 1)
	decode(t, g.do(http.MethodGet, "/_sim/api/slack/channels/B0SIGNUPS", nil, "").body, &one)
	expect(t, "webhook text", one.Messages[0].Text, "New sign-up")
	expect(t, "unknown", g.do(http.MethodGet, "/_sim/api/slack/channels/C0NOPE", nil, "").status, 404)

	expect(t, "clear one", g.do(http.MethodDelete, "/_sim/api/slack/channels/B0SIGNUPS", nil, "").status, 204)
	expect(t, "cleared webhook", g.do(http.MethodGet, "/_sim/api/slack/channels/B0SIGNUPS", nil, "").status, 404)
	expect(t, "clear all", g.do(http.MethodDelete, "/_sim/api/slack/channels", nil, "").status, 204)
	decode(t, g.do(http.MethodGet, "/_sim/api/slack/channels/C0SIGNUPS", nil, "").body, &one)
	expect(t, "after clear", len(one.Messages), 0)
}

// Two posts built at once can reach the store out of order; history still reads them by ts.
func TestSlackStoreKeepsMessagesInTimestampOrder(t *testing.T) {
	var list []*slackMessage
	for _, ts := range []string{"1796811265.000003", "1796811265.000001", "1796811265.000002"} {
		list = insertByTS(list, &slackMessage{TS: ts})
	}
	got := []string{list[0].TS, list[1].TS, list[2].TS}
	want := []string{"1796811265.000001", "1796811265.000002", "1796811265.000003"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("order = %v, want %v", got, want)
	}
}

// Two chat.updates read before either commits: each commit keeps the other's fields.
func TestSlackConcurrentUpdatesKeepEachOthersFields(t *testing.T) {
	g := newRig(t, Config{})
	ts := g.postCard("")
	ch, _ := g.s.slack.channel("C0SIGNUPS")
	_, textOnly := g.s.slackUpdate(ch, map[string]any{"ts": ts, "text": "edited"})
	_, attachmentsOnly := g.s.slackUpdate(ch, map[string]any{
		"ts": ts, "attachments": []any{map[string]any{"color": "#E01E5A"}},
	})
	textOnly()
	attachmentsOnly()
	history := messagesOf(t, g.slackGet("conversations.history", url.Values{"channel": {"C0SIGNUPS"}}))
	expect(t, "text", history[0]["text"], "edited")
	attachments, _ := history[0]["attachments"].([]any)
	first, _ := attachments[0].(map[string]any)
	expect(t, "attachment bar", first["color"], "#E01E5A")
}
