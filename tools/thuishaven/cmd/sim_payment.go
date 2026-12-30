package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

const paymentUsage = "usage: haven sim payment <status|customers|subscriptions|checkouts|invoices|refunds|disputes|cards|tax [--country <CC> --percent <n>]|list|usage|complete <checkout id>|settle <checkout id> [--fail]|dispute <charge> [--amount <minor>] [--reason <r>]|close-dispute <dispute id> --status won|lost|refund <charge> [--amount <minor>]|retry <invoice id>|advance --seconds <n>|fault --customer <id> [--times <n>] [--kind decline|insufficient_funds|requires_action (authentication)|delayed]|fault off|deliver --ids <a,b> [--secret <s>]|hold|release|clear> [--json]"

// runPayment is `haven sim payment <verb>`: paymentsim's control API from a terminal.
func runPayment(_ context.Context, d deps, inv invocation) error {
	if len(inv.args) == 0 {
		return errors.New(paymentUsage)
	}
	api, err := simAPI(d, inv, "payment")
	if err != nil {
		return err
	}
	asJSON := inv.has("--json") || d.isAgent
	post := func(path string, body any) error {
		var raw json.RawMessage
		if err := api.Post(path, body, &raw); err != nil {
			return err
		}
		return printSimRaw(raw)
	}
	id := func(what string) (string, error) {
		if len(inv.args) < 2 || inv.args[1] == "" {
			return "", fmt.Errorf("%s needs the %s id", inv.args[0], what)
		}
		return url.PathEscape(inv.args[1]), nil
	}
	switch inv.args[0] {
	case "status":
		return simGet(api, "/_sim/api/status", nil, asJSON, printOutboundDoc)
	case "customers", "subscriptions", "invoices", "refunds":
		return simGet(api, "/_sim/api/"+inv.args[0], nil, asJSON, printOutboundDoc)
	case "checkouts":
		return simGet(api, "/_sim/api/checkout", nil, asJSON, printOutboundDoc)
	case "complete":
		session, err := id("checkout session")
		if err != nil {
			return err
		}
		return post("/_sim/api/checkout/"+session+"/complete", nil)
	case "settle":
		path, body, err := paymentSettleCall(inv)
		if err != nil {
			return err
		}
		return post(path, body)
	case "dispute", "close-dispute", "refund":
		path, body, err := paymentMoneyCall(inv)
		if err != nil {
			return err
		}
		return post(path, body)
	case "disputes":
		return simGet(api, "/_sim/api/disputes", nil, asJSON, printOutboundDoc)
	case "cards":
		return simGet(api, "/_sim/api/payment-methods", nil, asJSON, printOutboundDoc)
	case "tax":
		body, err := paymentTaxBody(inv)
		if err != nil {
			return err
		}
		if body == nil {
			return simGet(api, "/_sim/api/tax", nil, asJSON, printOutboundDoc)
		}
		return post("/_sim/api/tax", body)
	case "retry":
		invoice, err := id("invoice")
		if err != nil {
			return err
		}
		return post("/_sim/api/invoices/"+invoice+"/retry", nil)
	case "clear-failures":
		if err := api.Delete("/_sim/api/payment-failures"); err != nil {
			return err
		}
		return simDone(asJSON, "cleared", "no charge is set to decline any more")
	case "events":
		return simGet(api, "/_sim/api/events", url.Values{"type": {inv.value("--type")}}, asJSON, printOutboundDoc)
	case "usage":
		return simGet(api, "/_sim/api/usage", url.Values{"customer": {inv.value("--customer")}}, asJSON, printOutboundDoc)
	case "advance":
		seconds, err := strconv.ParseInt(inv.value("--seconds"), 10, 64)
		if err != nil {
			return fmt.Errorf("advance needs --seconds <n>: %w", err)
		}
		return post("/_sim/api/clock/advance", map[string]int64{"seconds": seconds})
	case "fail":
		body, err := paymentFaultBody(inv)
		if err != nil {
			return err
		}
		return post("/_sim/api/payment-failures", body)
	case "deliver":
		return post("/_sim/api/events/deliver", map[string]any{"ids": strings.Split(inv.value("--ids"), ","), "signingSecret": inv.value("--secret")})
	case "hold", "release":
		return post("/_sim/api/webhooks/hold", map[string]bool{"held": inv.args[0] == "hold"})
	case "reset":
		if err := api.Delete("/_sim/api/state"); err != nil {
			return err
		}
		return simDone(asJSON, "reset", "paymentsim state reset; the catalog stays")
	}
	return fmt.Errorf("unknown `haven sim payment` subcommand %q; %s", inv.args[0], paymentUsage)
}

// paymentMoneyCall is the control call for a dispute, its close or a refund on a paid payment.
func paymentMoneyCall(inv invocation) (string, map[string]any, error) {
	if len(inv.args) < 2 || inv.args[1] == "" {
		return "", nil, fmt.Errorf("%s needs the charge, payment intent or dispute id", inv.args[0])
	}
	target := url.PathEscape(inv.args[1])
	body := map[string]any{}
	if err := addAmount(inv, body); err != nil {
		return "", nil, err
	}
	switch inv.args[0] {
	case "dispute":
		if reason := inv.value("--reason"); reason != "" {
			body["reason"] = reason
		}
		return "/_sim/api/charges/" + target + "/dispute", body, nil
	case "close-dispute":
		status := inv.value("--status")
		if status != "won" && status != "lost" {
			return "", nil, errors.New("close-dispute needs --status won or --status lost")
		}
		return "/_sim/api/disputes/" + target + "/close", map[string]any{"status": status}, nil
	}
	return "/_sim/api/charges/" + target + "/refund", body, nil
}

// addAmount puts --amount, in minor units, on body when it is given.
func addAmount(inv invocation, body map[string]any) error {
	raw := inv.value("--amount")
	if raw == "" {
		return nil
	}
	amount, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return fmt.Errorf("--amount is in minor units, not %q", raw)
	}
	body["amount"] = amount
	return nil
}

// paymentFaultKinds are the charge failures paymentsim arms; "" leaves its default, decline.
var paymentFaultKinds = []string{"", "decline", "insufficient_funds", "requires_action", "delayed"}

// paymentFaultBody arms the customer's next charges to fail as --kind, --times over.
func paymentFaultBody(inv invocation) (map[string]any, error) {
	kind := inv.value("--kind")
	if !slices.Contains(paymentFaultKinds, kind) {
		return nil, fmt.Errorf("--kind is decline, insufficient_funds, requires_action or delayed, not %q", kind)
	}
	times, _ := strconv.Atoi(inv.value("--times"))
	return map[string]any{"customer": inv.value("--customer"), "times": times, "kind": kind}, nil
}

// paymentTaxBody is the control body that sets one country's tax rate from --country and
// --percent; nil when neither flag is given, which shows the rates instead.
func paymentTaxBody(inv invocation) (map[string]any, error) {
	country, raw := inv.value("--country"), inv.value("--percent")
	if country == "" && raw == "" {
		return nil, nil
	}
	if len(country) != 2 {
		return nil, fmt.Errorf("tax --country is a two-letter code such as NL, not %q (and it needs --percent)", country)
	}
	percent, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(percent) || percent < 0 || percent > 100 {
		return nil, fmt.Errorf("tax --percent is a number from 0 to 100 such as 21, not %q (and it needs --country)", raw)
	}
	return map[string]any{"country": strings.ToUpper(country), "percent": percent}, nil
}

// paymentSettleCall settles a checkout paid by a delayed method: paid, or failed with --fail.
func paymentSettleCall(inv invocation) (string, map[string]any, error) {
	if len(inv.args) < 2 || inv.args[1] == "" {
		return "", nil, errors.New("settle needs the checkout session id")
	}
	outcome := "succeeded"
	if inv.has("--fail") {
		outcome = "failed"
	}
	return "/_sim/api/checkout/" + url.PathEscape(inv.args[1]) + "/settle", map[string]any{"outcome": outcome}, nil
}
