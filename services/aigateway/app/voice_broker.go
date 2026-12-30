package app

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/langwatch/langwatch/pkg/customertracebridge"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// admitBrokeredCall takes the supervision slot of a brokered call before it
// is booked. A plain mint needs none and gets a slot that does nothing.
func (a *App) admitBrokeredCall(
	ctx context.Context,
	call *pipeline.Call,
	cred domain.Credential,
) (domain.VoiceSlot, error) {
	session := call.Request.RealtimeSession
	if session.Broker == "" {
		return noVoiceSlot{}, nil
	}
	if a.voice == nil {
		return nil, herr.New(ctx, domain.ErrVoiceBrokerUnavailable, herr.M{
			"message": "brokered voice calls are not available on this gateway: no call supervisor is configured",
			"fault":   "gateway",
		})
	}
	if err := a.checkDelegatedModel(ctx, call, cred.ProviderID); err != nil {
		return nil, err
	}
	return a.voice.Admit(ctx, session.Kind())
}

// checkDelegatedModel holds the backend model of a Live session to the key's
// model allowlist and policy rules. It spends the same provider key as the
// session, so naming it in the body must not be a way around either.
func (a *App) checkDelegatedModel(ctx context.Context, call *pipeline.Call, provider domain.ProviderID) error {
	if call.Request.RealtimeSession.Kind() != domain.RealtimeKindLive {
		return nil
	}
	named, _ := domain.ReadLiveModels(call.Request.Body)
	rules := liveRules{provider: provider, config: call.Bundle.Config}
	for _, model := range named.Delegated {
		if err := a.checkLiveModel(ctx, rules, model); err != nil {
			return err
		}
	}
	return nil
}

// liveRules are the key's rules on the provider a Live session runs on.
type liveRules struct {
	provider domain.ProviderID
	config   domain.BundleConfig
	// own are the names of the model the session started with.
	own []string
}

func (a *App) checkLiveModel(ctx context.Context, rules liveRules, model string) error {
	provider, config := rules.provider, rules.config
	if provider == domain.ProviderAzure {
		model = strings.TrimPrefix(model, string(provider)+"/")
	}
	if model == "" {
		return nil
	}
	if !config.AllowsResolvedModel(provider, model) {
		return herr.New(ctx, domain.ErrModelNotAllowed, herr.M{
			"message": "model not allowed: " + model + " (the model this session delegates responses to)",
			"fault":   "customer",
		})
	}
	if a.policy == nil || len(config.PolicyRules) == 0 {
		return nil
	}
	return a.policy.CheckModel(ctx, config.PolicyRules, domain.ResolvedModel{
		ProviderID: provider,
		ModelID:    model,
	})
}

// liveEventCheck checks the client events of a relayed Live session against
// the rules its start passed.
func (a *App) liveEventCheck(call *pipeline.Call, cred domain.Credential) func(context.Context, []byte) error {
	resolved := resolvedModelID(call.Request)
	rules := liveRules{provider: cred.ProviderID, config: call.Bundle.Config, own: []string{
		call.Request.Model, resolved,
		string(cred.ProviderID) + "/" + resolved,
		domain.RealtimeWireModel(cred, resolved),
	}}
	return func(ctx context.Context, event []byte) error {
		named, problem := domain.ReadLiveModels(event)
		if problem != "" {
			return herr.New(ctx, domain.ErrBadRequest, herr.M{"message": problem, "fault": "customer"})
		}
		if err := a.checkEventModels(ctx, rules, named); err != nil {
			return err
		}
		if a.policy == nil || !domain.NamesLiveSession(event) {
			return nil
		}
		return a.policy.Check(ctx, rules.config.PolicyRules, event)
	}
}

// checkEventModels checks the models one event names. The session keeps the
// model it started with, which is the one it is priced by.
func (a *App) checkEventModels(ctx context.Context, rules liveRules, named domain.LiveModels) error {
	for _, model := range named.Delegated {
		if err := a.checkLiveModel(ctx, rules, model); err != nil {
			return err
		}
	}
	if named.Session == "" || slices.Contains(rules.own, named.Session) {
		return nil
	}
	if err := a.checkLiveModel(ctx, rules, named.Session); err != nil {
		return err
	}
	return herr.New(ctx, domain.ErrBadRequest, herr.M{
		"message": "a Live session keeps the model it started with: open a new session for " + named.Session,
		"fault":   "customer",
	})
}

// brokeredCall is what the supervisor needs of a call that was just set up.
func brokeredCall(call *pipeline.Call, cred domain.Credential, resp *domain.Response) domain.BrokeredVoiceSession {
	session := call.Request.RealtimeSession
	return domain.BrokeredVoiceSession{
		SessionID:       session.SessionID,
		Kind:            session.Kind(),
		VendorSessionID: resp.RealtimeConversationID,
		Credential:      cred,
		Bundle:          call.Bundle,
		StartedAt:       time.Now(),
	}
}

type noVoiceSlot struct{}

func (noVoiceSlot) Start(domain.BrokeredVoiceSession)                    {}
func (noVoiceSlot) Abandon(context.Context, domain.BrokeredVoiceSession) {}
func (noVoiceSlot) Release()                                             {}

// bookedRelay is a relay that holds its slot and its booking.
type bookedRelay struct {
	cred        domain.Credential
	reservation domain.RealtimeReservation
	slot        domain.VoiceSlot
}

// voiceRelayTicket answers a booked relay. The vendor socket is dialed by
// the HTTP layer once the client has upgraded, so nothing is dispatched here.
func (a *App) voiceRelayTicket(ctx context.Context, call *pipeline.Call, booked bookedRelay) *domain.Response {
	reservation, slot := booked.reservation, booked.slot
	brokered := brokeredCall(call, booked.cred, &domain.Response{})
	brokered.EndUserID = customertracebridge.EndUserID(ctx)
	var checkEvent func(context.Context, []byte) error
	if brokered.Kind == domain.RealtimeKindLive {
		checkEvent = a.liveEventCheck(call, booked.cred)
	}
	var once sync.Once
	return &domain.Response{
		StatusCode: http.StatusSwitchingProtocols,
		VoiceRelay: &domain.VoiceRelayTicket{
			Session:    brokered,
			Slot:       slot,
			Model:      resolvedModelID(call.Request),
			Body:       call.Request.Body,
			CheckEvent: checkEvent,
			Opened:     func() { a.metrics.RecordRealtimeMint(string(reservation.Vendor), "minted") },
			Release: func(ctx context.Context, reason string) {
				once.Do(func() {
					a.releaseRealtimeSession(context.WithoutCancel(ctx), reservation, reason)
					a.metrics.RecordRealtimeMint(string(reservation.Vendor), "provider_error")
					slot.Release()
				})
			},
		},
	}
}
