package cmd

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

// @scenario "A dispute, its close and a refund are raised from the terminal"
func TestPaymentMoneyVerbsCallTheControlAPI(t *testing.T) {
	cases := []struct {
		name string
		inv  invocation
		path string
		body map[string]any
	}{
		{"dispute in full", invocation{args: []string{"dispute", "pi_1"}, flags: map[string]string{}}, "/_sim/api/charges/pi_1/dispute", map[string]any{}},
		{"dispute part", invocation{args: []string{"dispute", "ch_1"}, flags: map[string]string{"--amount": "500", "--reason": "fraudulent"}}, "/_sim/api/charges/ch_1/dispute", map[string]any{"amount": int64(500), "reason": "fraudulent"}},
		{"dispute won", invocation{args: []string{"close-dispute", "dp_1"}, flags: map[string]string{"--status": "won"}}, "/_sim/api/disputes/dp_1/close", map[string]any{"status": "won"}},
		{"refund part", invocation{args: []string{"refund", "pi_1"}, flags: map[string]string{"--amount": "250"}}, "/_sim/api/charges/pi_1/refund", map[string]any{"amount": int64(250)}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			path, body, err := paymentMoneyCall(c.inv)
			if err != nil || path != c.path || !reflect.DeepEqual(body, c.body) {
				t.Errorf("paymentMoneyCall = %q %v %v, want %q %v", path, body, err, c.path, c.body)
			}
		})
	}
	for _, bad := range []invocation{
		{args: []string{"dispute"}, flags: map[string]string{}},
		{args: []string{"close-dispute", "dp_1"}, flags: map[string]string{}},
		{args: []string{"refund", "pi_1"}, flags: map[string]string{"--amount": "lots"}},
	} {
		if _, _, err := paymentMoneyCall(bad); err == nil {
			t.Errorf("paymentMoneyCall(%v) accepted a bad call", bad)
		}
	}
	verbs := simVerbs("payment")
	for _, want := range []string{"dispute", "close-dispute", "refund", "disputes"} {
		found := false
		for _, verb := range verbs {
			found = found || verb == want
		}
		if !found {
			t.Errorf("payment's verbs %v lack %q", verbs, want)
		}
	}
}

// @scenario "A delayed payment is settled and a card failure kind is armed from the terminal"
func TestPaymentSettleAndFaultKindsCallTheControlAPI(t *testing.T) {
	cases := []struct {
		name string
		inv  invocation
		path string
		body map[string]any
	}{
		{"settle paid", invocation{args: []string{"settle", "cs_1"}, flags: map[string]string{}}, "/_sim/api/checkout/cs_1/settle", map[string]any{"outcome": "succeeded"}},
		{"settle failed", invocation{args: []string{"settle", "cs_1"}, flags: map[string]string{"--fail": ""}}, "/_sim/api/checkout/cs_1/settle", map[string]any{"outcome": "failed"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			path, body, err := paymentSettleCall(c.inv)
			if err != nil || path != c.path || !reflect.DeepEqual(body, c.body) {
				t.Errorf("paymentSettleCall = %q %v %v, want %q %v", path, body, err, c.path, c.body)
			}
		})
	}
	if _, _, err := paymentSettleCall(invocation{args: []string{"settle"}, flags: map[string]string{}}); err == nil {
		t.Error("settle without a session id was accepted")
	}
	for _, kind := range []string{"decline", "insufficient_funds", "requires_action", "delayed"} {
		body, err := paymentFaultBody(invocation{args: []string{"fail"}, flags: map[string]string{"--customer": "cus_1", "--kind": kind, "--times": "2"}})
		want := map[string]any{"customer": "cus_1", "times": 2, "kind": kind}
		if err != nil || !reflect.DeepEqual(body, want) {
			t.Errorf("paymentFaultBody(%s) = %v %v, want %v", kind, body, err, want)
		}
	}
	if _, err := paymentFaultBody(invocation{args: []string{"fail"}, flags: map[string]string{"--customer": "cus_1", "--kind": "bogus"}}); err == nil {
		t.Error("an unknown fault kind was accepted before any call")
	}
	found := false
	for _, verb := range simVerbs("payment") {
		found = found || verb == "settle"
	}
	if !found {
		t.Errorf("payment's verbs %v lack settle", simVerbs("payment"))
	}
}

// @scenario "The saved cards are listed and a tax rate is shown or set from the terminal"
func TestPaymentCardsAndTaxCallTheControlAPI(t *testing.T) {
	body, err := paymentTaxBody(invocation{args: []string{"tax"}, flags: map[string]string{}})
	if err != nil || body != nil {
		t.Errorf("tax with no flags = %v %v, want a plain read", body, err)
	}
	body, err = paymentTaxBody(invocation{args: []string{"tax"}, flags: map[string]string{"--country": "nl", "--percent": "9.5"}})
	if want := map[string]any{"country": "NL", "percent": 9.5}; err != nil || !reflect.DeepEqual(body, want) {
		t.Errorf("tax --country nl --percent 9.5 = %v %v, want %v", body, err, want)
	}
	for name, flags := range map[string]map[string]string{
		"a country alone":    {"--country": "NL"},
		"a percent alone":    {"--percent": "21"},
		"a rate in words":    {"--country": "NL", "--percent": "high"},
		"a rate that is NaN": {"--country": "NL", "--percent": "NaN"},
		"a rate over 100":    {"--country": "NL", "--percent": "1e400"},
		"a negative rate":    {"--country": "NL", "--percent": "-1"},
		"a country in words": {"--country": "Netherlands", "--percent": "21"},
	} {
		if _, err := paymentTaxBody(invocation{args: []string{"tax"}, flags: flags}); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	verbs := simVerbs("payment")
	for _, want := range []string{"cards", "tax"} {
		if !slices.Contains(verbs, want) {
			t.Errorf("payment's verbs %v lack %q", verbs, want)
		}
	}
	for _, flag := range tableByName["payment"].flags {
		if flag.long == "--kind" && !strings.Contains(flag.summary, "authentication") {
			t.Errorf("--kind says %q, want it to name the authentication case", flag.summary)
		}
	}
}
