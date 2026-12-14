package cmd

import (
	"reflect"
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
