package idpsim

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// claudeTestUsersCap is how many test users an app in testing may list, as Anthropic's console allows.
const claudeTestUsersCap = 10

// ClaudeSettings are the Sign in with Claude cases a test drives: an app in
// testing that admits only its listed test users, addresses Claude has not
// verified (email_verified absent), and Enterprise-managed accounts that are
// always refused. Every list holds lower-cased email addresses.
type ClaudeSettings struct {
	Testing    bool     `json:"testing"`
	TestUsers  []string `json:"testUsers"`
	Unverified []string `json:"unverified"`
	Enterprise []string `json:"enterprise"`
}

func (c ClaudeSettings) empty() bool {
	return !c.Testing && len(c.TestUsers) == 0 && len(c.Unverified) == 0 && len(c.Enterprise) == 0
}

// withLists answers nil lists as empty ones, so the wire always carries arrays.
func (c ClaudeSettings) withLists() ClaudeSettings {
	return ClaudeSettings{
		Testing: c.Testing, TestUsers: nonNil(c.TestUsers),
		Unverified: nonNil(c.Unverified), Enterprise: nonNil(c.Enterprise),
	}
}

// Claude is the tenant's Sign in with Claude settings.
func (t *Tenant) Claude() ClaudeSettings {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.claude.withLists()
}

// updateClaude lays a resolved change over the settings under one lock, so two
// concurrent partial updates keep each other's fields.
func (t *Tenant) updateClaude(change claudeSettingsChange) (ClaudeSettings, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	next := change.over(t.claude)
	if len(next.TestUsers) > claudeTestUsersCap {
		return ClaudeSettings{}, fmt.Errorf("an app in testing lists at most %d test users, not %d", claudeTestUsersCap, len(next.TestUsers))
	}
	t.claude = next
	return next.withLists(), nil
}

// claudeRefusal is why Claude refuses this person, or "" when it lets them in.
func (c ClaudeSettings) claudeRefusal(u *User) string {
	email := strings.ToLower(u.Email)
	if slices.Contains(c.Enterprise, email) {
		return email + " is managed through Claude Enterprise, which does not allow signing in to other applications with Claude"
	}
	if c.Testing && !slices.Contains(c.TestUsers, email) {
		return "this application is in testing and " + email + " is not one of its test users"
	}
	return ""
}

// claudeVerified is whether Claude asserts the person's address as verified.
func (c ClaudeSettings) claudeVerified(u *User) bool {
	return !slices.Contains(c.Unverified, strings.ToLower(u.Email))
}

// claudeNote is what the picker says beside a person: what Claude will do with them.
func (c ClaudeSettings) claudeNote(u *User) string {
	switch {
	case slices.Contains(c.Enterprise, strings.ToLower(u.Email)):
		return "Enterprise-managed: refused"
	case c.claudeRefusal(u) != "":
		return "not a test user: refused while the app is in testing"
	case !c.claudeVerified(u):
		return "address unverified: no email_verified claim"
	case c.Testing:
		return "test user"
	}
	return ""
}

// claudeSettingsChange is a partial update: a field left out keeps its value.
type claudeSettingsChange struct {
	Testing    *bool     `json:"testing"`
	TestUsers  *[]string `json:"testUsers"`
	Unverified *[]string `json:"unverified"`
	Enterprise *[]string `json:"enterprise"`
}

// resolved names each listed person by the tenant's address, refusing an unknown one.
func (change claudeSettingsChange) resolved(t *Tenant) (claudeSettingsChange, error) {
	for _, list := range []**[]string{&change.TestUsers, &change.Unverified, &change.Enterprise} {
		if *list == nil {
			continue
		}
		emails, err := resolveEmails(t, **list)
		if err != nil {
			return change, err
		}
		*list = &emails
	}
	return change, nil
}

// over is current with each field the change carries laid over it.
func (change claudeSettingsChange) over(current ClaudeSettings) ClaudeSettings {
	next := current
	if change.Testing != nil {
		next.Testing = *change.Testing
	}
	for _, list := range []struct {
		from *[]string
		into *[]string
	}{{change.TestUsers, &next.TestUsers}, {change.Unverified, &next.Unverified}, {change.Enterprise, &next.Enterprise}} {
		if list.from != nil {
			*list.into = *list.from
		}
	}
	return next
}

// resolveEmails turns emails or user ids into the tenant's lower-cased addresses, without repeats.
func resolveEmails(t *Tenant, hints []string) ([]string, error) {
	emails := []string{}
	for _, hint := range hints {
		hint = strings.TrimSpace(hint)
		if hint == "" {
			continue
		}
		u, ok := t.FindUser(hint)
		if !ok {
			return nil, fmt.Errorf("no user %s on this tenant", hint)
		}
		if email := strings.ToLower(u.Email); !slices.Contains(emails, email) {
			emails = append(emails, email)
		}
	}
	return emails, nil
}

// handleControlClaude reads (GET) or changes (POST) the tenant's Sign in with Claude settings.
func (s *Server) handleControlClaude(w http.ResponseWriter, r *http.Request) {
	t, ok := s.tenantFor(r)
	if !ok {
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, t.Claude())
		return
	}
	var change claudeSettingsChange
	if err := json.NewDecoder(r.Body).Decode(&change); err != nil {
		http.Error(w, "unparseable Claude settings body", http.StatusBadRequest)
		return
	}
	change, err := change.resolved(t)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	next, err := t.updateClaude(change)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	s.record(t, Event{Kind: "config.social.claude", Outcome: OutcomeOK, Detail: describeClaude(next)})
	writeJSON(w, http.StatusOK, next)
}

func describeClaude(c ClaudeSettings) string {
	mode := "live (anyone may sign in)"
	if c.Testing {
		mode = "in testing (only " + listOrNobody(c.TestUsers) + ")"
	}
	return "Sign in with Claude is " + mode + "; unverified: " + listOrNobody(c.Unverified) +
		"; Enterprise-managed: " + listOrNobody(c.Enterprise)
}

func listOrNobody(emails []string) string {
	if len(emails) == 0 {
		return "nobody"
	}
	return strings.Join(emails, ", ")
}
