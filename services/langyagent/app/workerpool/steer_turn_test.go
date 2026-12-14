package workerpool

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/langyagent/app"
	"github.com/langwatch/langwatch/services/langyagent/domain"
)

// steerRecordingAgent is a seedRecordingAgent that ALSO implements the optional
// app.TurnSteerer capability, recording every steer it was handed.
type steerRecordingAgent struct {
	seedRecordingAgent
	steers []string // "turnID/text", in order
}

func (a *steerRecordingAgent) SteerTurn(_ context.Context, _, turnID, text string) error {
	a.steers = append(a.steers, turnID+"/"+text)
	return nil
}

var _ app.TurnSteerer = (*steerRecordingAgent)(nil)

func steerCreds() domain.Credentials {
	return domain.Credentials{
		ProjectID:       "project-1",
		ActorUserID:     "user-a",
		LangwatchAPIKey: "k",
		LLMVirtualKey:   "vk",
		Model:           "openai/gpt-5-mini",
	}
}

func steerableWorker(t *testing.T, p *Pool, agent app.CodingAgent, booted domain.Credentials) {
	t.Helper()
	w := &Worker{conversationID: "conv-1", agent: agent, sessionID: "sess", credSig: sigOf(booted)}
	require.Equal(t, app.ClaimGranted, w.ClaimTurn("turn-1"))
	p.mu.Lock()
	p.workers["conv-1"] = w
	p.mu.Unlock()
}

// A steer reaches the worker only when the credentials it carries make the
// exact signature the worker booted with, the same check a turn's reuse makes.
//
// @scenario "The manager forwards a steer only to a worker with the turn's credentials"
func TestPoolSteerTurn_ForwardsOnlyOnTheTurnsCredentialSignature(t *testing.T) {
	p := newTestPool(4)
	agent := &steerRecordingAgent{}
	steerableWorker(t, p, agent, steerCreds())

	assert.True(t, p.SteerTurn("conv-1", "turn-1", "use US instead", steerCreds()))
	assert.Equal(t, []string{"turn-1/use US instead"}, agent.steers)

	otherUser := steerCreds()
	otherUser.ActorUserID = "user-b"
	otherKey := steerCreds()
	otherKey.LLMVirtualKey = "vk-other"
	otherProject := steerCreds()
	otherProject.ProjectID = "project-2"
	for name, creds := range map[string]domain.Credentials{
		"another user": otherUser, "another key": otherKey, "another project": otherProject,
	} {
		assert.False(t, p.SteerTurn("conv-1", "turn-1", "widen", creds), name)
	}
	assert.Len(t, agent.steers, 1, "a mismatched signature must never reach the worker")
}

// A steer is a lookup: with no worker it spawns nothing and reports false, and
// an agent without the capability is a miss rather than an error.
//
// @scenario "The manager forwards a steer only to a worker with the turn's credentials"
func TestPoolSteerTurn_MissesWithoutAWorkerOrTheCapability(t *testing.T) {
	p := newTestPool(4)
	assert.False(t, p.SteerTurn("conv-unknown", "turn-1", "hello", steerCreds()))
	assert.Empty(t, p.workers, "a steer must not spawn a worker")

	steerableWorker(t, p, &seedRecordingAgent{}, steerCreds())
	assert.False(t, p.SteerTurn("conv-1", "turn-1", "hello", steerCreds()))

	agent := &steerRecordingAgent{}
	p.workers = map[string]*Worker{}
	steerableWorker(t, p, agent, steerCreds())
	assert.False(t, p.SteerTurn("conv-1", "", "hello", steerCreds()), "a steer needs a turn")
	assert.False(t, p.SteerTurn("conv-1", "turn-1", "  ", steerCreds()), "a steer needs text")
	assert.Empty(t, agent.steers)
}
