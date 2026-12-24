package paymentsim

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// cardForm is a one-off checkout that saves the card for off-session use and asks for tax.
func cardForm(extra url.Values) url.Values {
	form := url.Values{
		"payment_intent_data[setup_future_usage]": {"off_session"},
		"payment_method_types[0]":                 {"card"},
		"automatic_tax[enabled]":                  {"true"},
		"customer_update[address]":                {"auto"},
	}
	for k, v := range extra {
		form[k] = v
	}
	return form
}

// completeAs completes a session as a buyer in country, as the control API's body names it.
func (g *rig) completeAs(session, country string) (int, map[string]any) {
	g.t.Helper()
	return g.control(http.MethodPost, "/_sim/api/checkout/"+session+"/complete", `{"email":"a@b.c","name":"Acme","country":"`+country+`"}`)
}

// savedCard checks out credits saving the card and returns the customer and the card's id.
func (g *rig) savedCard() (string, string) {
	g.t.Helper()
	cus, sess := g.payCheckout(cardForm(nil))
	status, done := g.completeAs(sess["id"].(string), "NL")
	if status != http.StatusOK {
		g.t.Fatalf("complete: %d %v", status, done)
	}
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+done["payment_intent"].(string), "")
	pm, _ := pi["payment_method"].(string)
	if !strings.HasPrefix(pm, "pm_") {
		g.t.Fatalf("no saved card on %v", pi)
	}
	return cus, pm
}

// topupInvoice drafts, fills and finalizes a one-off invoice the way auto top-up does.
func (g *rig) topupInvoice(cus, pm string, amount string, extra url.Values) (int, map[string]any) {
	g.t.Helper()
	form := url.Values{
		"customer": {cus}, "currency": {"eur"}, "collection_method": {"charge_automatically"}, "auto_advance": {"false"},
		"automatic_tax[enabled]": {"true"}, "payment_settings[payment_method_types][0]": {"card"},
	}
	if pm != "" {
		form.Set("default_payment_method", pm)
	}
	for k, v := range extra {
		form[k] = v
	}
	status, inv := g.stripe(http.MethodPost, "/v1/invoices", form.Encode())
	if status != http.StatusOK {
		g.t.Fatalf("create invoice: %d %v", status, inv)
	}
	id := inv["id"].(string)
	if status, out := g.stripe(http.MethodPost, "/v1/invoiceitems", url.Values{"customer": {cus}, "invoice": {id}, "amount": {amount}, "description": {"Credits"}}.Encode()); status != http.StatusOK {
		g.t.Fatalf("invoice item: %d %v", status, out)
	}
	return g.stripe(http.MethodPost, "/v1/invoices/"+id+"/finalize", "")
}

func (g *rig) offSessionPay(invoice, pm, key string) (int, map[string]any) {
	g.t.Helper()
	form := url.Values{"off_session": {"true"}}
	if pm != "" {
		form.Set("payment_method", pm)
	}
	if key != "" {
		return g.stripe(http.MethodPost, "/v1/invoices/"+invoice+"/pay", form.Encode(), "Idempotency-Key", key)
	}
	return g.stripe(http.MethodPost, "/v1/invoices/"+invoice+"/pay", form.Encode())
}

func (g *rig) invoiceExpanded(id string) map[string]any {
	g.t.Helper()
	_, inv := g.stripe(http.MethodGet, "/v1/invoices/"+id, "expand[]=payment_intent.payment_method&expand[]=payment_intent.last_payment_error.payment_method")
	return inv
}

// @scenario "Tax rates by country are built in and settable"
func TestTaxRatesAreBuiltInAndSettable(t *testing.T) {
	g := newRig(t)
	status, out := g.control(http.MethodGet, "/_sim/api/tax", "")
	rates, _ := out["rates"].(map[string]any)
	if status != http.StatusOK || rates["NL"] != float64(21) || rates["DE"] != float64(19) || rates["GB"] != float64(20) || rates["US"] != float64(0) || rates["IE"] != float64(23) {
		t.Fatalf("built-in rates %d %v", status, out)
	}
	if status, out = g.control(http.MethodPost, "/_sim/api/tax", `{"country":"NL","percent":9}`); status != http.StatusOK || out["rates"].(map[string]any)["NL"] != float64(9) {
		t.Fatalf("set NL: %d %v", status, out)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/tax", `{"country":"Netherlands","percent":9}`); status != http.StatusBadRequest {
		t.Fatalf("a country name was accepted: %d", status)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/tax", `{"country":"NL","percent":-1}`); status != http.StatusBadRequest {
		t.Fatalf("a negative rate was accepted: %d", status)
	}
}

// @scenario "A one-off checkout with automatic tax adds the buyer's country tax on top"
func TestPaymentCheckoutAddsTaxByBuyerCountry(t *testing.T) {
	g := newRig(t)
	cases := []struct {
		country       string
		tax, total    float64
		defaultBuyer  bool
		wantCountryIn string
	}{
		{"DE", 162, 1012, false, "DE"}, // 850 x 19% = 161.5 rounds half up
		{"NL", 179, 1029, true, "NL"},  // 850 x 21% = 178.5; no country in the body means NL
		{"US", 0, 850, false, "US"},
		{"XX", 0, 850, false, "XX"}, // a country outside the table pays no tax
	}
	for _, c := range cases {
		cus, sess := g.payCheckout(cardForm(url.Values{"automatic_tax[enabled]": {"true"}}))
		id := sess["id"].(string)
		var status int
		var done map[string]any
		if c.defaultBuyer {
			status, done = g.complete(id)
		} else {
			status, done = g.completeAs(id, c.country)
		}
		details, _ := done["total_details"].(map[string]any)
		address, _ := done["customer_details"].(map[string]any)["address"].(map[string]any)
		if status != http.StatusOK || done["amount_subtotal"] != float64(850) || done["amount_total"] != c.total ||
			details["amount_tax"] != c.tax || details["amount_discount"] != float64(0) || details["amount_shipping"] != float64(0) ||
			address["country"] != c.wantCountryIn || done["automatic_tax"].(map[string]any)["status"] != "complete" {
			t.Fatalf("%s: %d %v", c.country, status, done)
		}
		_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+done["payment_intent"].(string), "")
		_, inv := g.stripe(http.MethodGet, "/v1/invoices/"+done["invoice"].(string), "")
		if pi["amount"] != c.total || pi["amount_received"] != c.total || inv["total"] != c.total || inv["amount_paid"] != c.total ||
			inv["total_excluding_tax"] != float64(850) || inv["subtotal"] != float64(850) || inv["tax"] != c.tax ||
			inv["automatic_tax"].(map[string]any)["enabled"] != true {
			t.Fatalf("%s: intent %v invoice %v", c.country, pi, inv)
		}
		_, ch := g.stripe(http.MethodGet, "/v1/charges/"+pi["latest_charge"].(string), "")
		if ch["amount"] != c.total {
			t.Fatalf("%s: charge %v", c.country, ch)
		}
		_, customer := g.stripe(http.MethodGet, "/v1/customers/"+cus, "")
		if customer["address"].(map[string]any)["country"] != c.wantCountryIn {
			t.Fatalf("%s: customer address %v after customer_update[address]=auto", c.country, customer["address"])
		}
	}
}

// @scenario "A one-off checkout without automatic tax or customer_update leaves totals and the customer alone"
func TestPaymentCheckoutWithoutTaxOrAddressUpdate(t *testing.T) {
	g := newRig(t)
	cus, sess := g.payCheckout(url.Values{"automatic_tax[enabled]": {"false"}})
	_, done := g.completeAs(sess["id"].(string), "DE")
	if done["amount_total"] != float64(850) || done["total_details"].(map[string]any)["amount_tax"] != float64(0) {
		t.Fatalf("untaxed session %v", done)
	}
	cus2, sess2 := g.payCheckout(url.Values{"automatic_tax[enabled]": {"true"}})
	g.completeAs(sess2["id"].(string), "DE")
	for _, id := range []string{cus, cus2} {
		_, customer := g.stripe(http.MethodGet, "/v1/customers/"+id, "")
		if customer["address"] != nil {
			t.Fatalf("customer %s got an address without customer_update: %v", id, customer["address"])
		}
	}
}

// @scenario "The hosted checkout page shows the tax line and the total"
func TestCheckoutPageShowsTax(t *testing.T) {
	g := newRig(t)
	_, sess := g.payCheckout(cardForm(nil))
	page := g.get(strings.Replace(sess["url"].(string), g.s.cfg.PublicURL, g.url, 1))
	if !strings.Contains(page, "Tax: 1.79 EUR") || !strings.Contains(page, "Total: 10.29 EUR") {
		t.Fatalf("checkout page %s", page)
	}
	resp := g.post(strings.Replace(sess["url"].(string), g.s.cfg.PublicURL, g.url, 1))
	if resp.StatusCode != http.StatusSeeOther {
		t.Fatalf("pay on the page: %d", resp.StatusCode)
	}
	_, done := g.stripe(http.MethodGet, "/v1/checkout/sessions/"+sess["id"].(string), "")
	if done["amount_total"] != float64(1029) || done["customer_details"].(map[string]any)["address"].(map[string]any)["country"] != "NL" {
		t.Fatalf("the page's Pay button should default the buyer to NL: %v", done)
	}
}

// @scenario "A checkout can save the card for off-session payments"
func TestCheckoutSavesTheCard(t *testing.T) {
	g := newRig(t)
	cus, sess := g.payCheckout(cardForm(nil))
	_, done := g.completeAs(sess["id"].(string), "NL")
	intent := done["payment_intent"].(string)
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+intent, "")
	pm, _ := pi["payment_method"].(string)
	if !strings.HasPrefix(pm, "pm_sim") || pi["setup_future_usage"] != "off_session" || pi["status"] != "succeeded" {
		t.Fatalf("payment intent %v", pi)
	}
	_, expanded := g.stripe(http.MethodGet, "/v1/payment_intents/"+intent, "expand[]=payment_method")
	card, _ := expanded["payment_method"].(map[string]any)
	details, _ := card["card"].(map[string]any)
	if card["id"] != pm || card["object"] != "payment_method" || card["type"] != "card" || card["customer"] != cus || card["created"] == nil ||
		details["brand"] != "visa" || details["last4"] != "4242" || details["exp_month"] != float64(12) || details["exp_year"] != float64(epoch.Year()+3) {
		t.Fatalf("expanded payment method %v", expanded["payment_method"])
	}
	status, got := g.stripe(http.MethodGet, "/v1/payment_methods/"+pm, "")
	if status != http.StatusOK || got["id"] != pm || got["customer"] != cus {
		t.Fatalf("retrieve: %d %v", status, got)
	}
	_, listed := g.control(http.MethodGet, "/_sim/api/payment-methods", "")
	cards, _ := listed["payment_methods"].([]any)
	if len(cards) != 1 || cards[0].(map[string]any)["id"] != pm || cards[0].(map[string]any)["customer"] != cus {
		t.Fatalf("control list %v", listed)
	}
	if status, _ = g.stripe(http.MethodGet, "/v1/payment_methods/pm_nope", ""); status != http.StatusNotFound {
		t.Fatalf("unknown payment method: %d", status)
	}
}

// @scenario "A checkout without setup_future_usage saves no card"
func TestCheckoutWithoutSetupFutureUsageSavesNoCard(t *testing.T) {
	g := newRig(t)
	_, sess := g.payCheckout(nil)
	_, done := g.complete(sess["id"].(string))
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+done["payment_intent"].(string), "")
	if pi["payment_method"] != nil || pi["setup_future_usage"] != nil {
		t.Fatalf("payment intent %v", pi)
	}
	if _, listed := g.control(http.MethodGet, "/_sim/api/payment-methods", ""); len(listed["payment_methods"].([]any)) != 0 {
		t.Fatalf("saved cards %v", listed)
	}
}

// @scenario "A saved card is detached from its customer once"
func TestDetachPaymentMethod(t *testing.T) {
	g := newRig(t)
	_, pm := g.savedCard()
	status, out := g.stripe(http.MethodPost, "/v1/payment_methods/"+pm+"/detach", "")
	if status != http.StatusOK || out["id"] != pm || out["customer"] != nil {
		t.Fatalf("detach: %d %v", status, out)
	}
	status, out = g.stripe(http.MethodPost, "/v1/payment_methods/"+pm+"/detach", "")
	e, _ := out["error"].(map[string]any)
	if status != http.StatusBadRequest || e["type"] != "invalid_request_error" ||
		e["message"] != "The payment method you provided is not attached to a customer so detachment is impossible." {
		t.Fatalf("second detach: %d %v", status, out)
	}
	if _, listed := g.control(http.MethodGet, "/_sim/api/payment-methods", ""); len(listed["payment_methods"].([]any)) != 0 {
		t.Fatalf("a detached card is still listed %v", listed)
	}
}

// @scenario "An invoice with automatic tax adds the customer's country tax when finalized"
func TestInvoiceTaxAtFinalize(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c&address[country]=DE")
	status, inv := g.topupInvoice(cus["id"].(string), "", "1000", nil)
	if status != http.StatusOK || inv["status"] != "open" || inv["subtotal"] != float64(1000) || inv["tax"] != float64(190) ||
		inv["total"] != float64(1190) || inv["total_excluding_tax"] != float64(1000) || inv["amount_due"] != float64(1190) ||
		inv["amount_remaining"] != float64(1190) || inv["automatic_tax"].(map[string]any)["enabled"] != true ||
		inv["automatic_tax"].(map[string]any)["status"] != "complete" {
		t.Fatalf("finalized: %d %v", status, inv)
	}
	page := g.get(strings.Replace(inv["hosted_invoice_url"].(string), g.s.cfg.PublicURL, g.url, 1))
	if !strings.Contains(page, "Tax: 1.90 EUR") || !strings.Contains(page, "Total: 11.90 EUR") {
		t.Fatalf("hosted invoice page %s", page)
	}
	status, paid := g.stripe(http.MethodPost, "/v1/invoices/"+inv["id"].(string)+"/pay", "")
	if status != http.StatusOK || paid["amount_paid"] != float64(1190) || paid["status"] != "paid" {
		t.Fatalf("pay: %d %v", status, paid)
	}
}

// @scenario "An invoice without automatic tax carries no tax"
func TestInvoiceWithoutAutomaticTax(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c")
	status, inv := g.topupInvoice(cus["id"].(string), "", "1000", url.Values{"automatic_tax[enabled]": {"false"}})
	if status != http.StatusOK || inv["tax"] != nil || inv["total"] != float64(1000) || inv["automatic_tax"].(map[string]any)["enabled"] != false {
		t.Fatalf("untaxed invoice: %d %v", status, inv)
	}
}

// @scenario "Finalizing an invoice with automatic tax is refused when the customer has no country"
func TestInvoiceFinalizeNeedsACountry(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c")
	status, out := g.topupInvoice(cus["id"].(string), "", "1000", nil)
	e, _ := out["error"].(map[string]any)
	if status != http.StatusBadRequest || e["type"] != "invalid_request_error" || e["code"] != "customer_tax_location_invalid" {
		t.Fatalf("finalize: %d %v", status, out)
	}
	_, list := g.stripe(http.MethodGet, "/v1/invoices", "customer="+cus["id"].(string))
	inv := list["data"].([]any)[0].(map[string]any)
	if inv["status"] != "draft" || inv["automatic_tax"].(map[string]any)["status"] == "complete" {
		t.Fatalf("the invoice should stay a draft: %v", inv)
	}
	if got := strings.Join(g.eventTypes(), ","); got != "" {
		t.Fatalf("events %s", got)
	}
}

// @scenario "An invoice is paid off-session with the saved card"
func TestOffSessionInvoicePaysWithTheSavedCard(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	if inv["default_payment_method"] != pm || inv["payment_settings"].(map[string]any)["payment_method_types"].([]any)[0] != "card" {
		t.Fatalf("invoice %v", inv)
	}
	id := inv["id"].(string)
	seen := len(g.eventTypes())
	status, paid := g.offSessionPay(id, pm, "")
	if status != http.StatusOK || paid["status"] != "paid" || paid["amount_paid"] != float64(1210) || paid["payment_intent"] != "pi_"+strings.TrimPrefix(id, "in_") {
		t.Fatalf("pay: %d %v", status, paid)
	}
	if got, want := strings.Join(g.typesSince(seen), ","), "invoice.paid,invoice.payment_succeeded"; got != want {
		t.Fatalf("events %s, want %s", got, want)
	}
	expanded := g.invoiceExpanded(id)
	intent, _ := expanded["payment_intent"].(map[string]any)
	card, _ := intent["payment_method"].(map[string]any)
	details, _ := card["card"].(map[string]any)
	if intent["status"] != "succeeded" || intent["amount"] != float64(1210) || card["id"] != pm || details["brand"] != "visa" || details["last4"] != "4242" {
		t.Fatalf("expanded invoice %v", expanded["payment_intent"])
	}
	if _, plain := g.stripe(http.MethodGet, "/v1/invoices/"+id, ""); plain["payment_intent"] != "pi_"+strings.TrimPrefix(id, "in_") {
		t.Fatalf("without expand the intent is its id: %v", plain["payment_intent"])
	}
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+intent["id"].(string), "")
	if pi["payment_method"] != pm || pi["status"] != "succeeded" {
		t.Fatalf("payment intent %v", pi)
	}
}

// @scenario "The pay call's payment method wins over the invoice's default"
func TestPayCallPaymentMethodWinsOverTheDefault(t *testing.T) {
	g := newRig(t)
	cus, first := g.savedCard()
	_, sess := g.payCheckout(cardForm(url.Values{"customer": {cus}}))
	_, done := g.completeAs(sess["id"].(string), "NL")
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+done["payment_intent"].(string), "")
	second := pi["payment_method"].(string)
	if second == first {
		t.Fatalf("a second checkout should save a second card")
	}
	_, inv := g.topupInvoice(cus, first, "1000", nil)
	g.offSessionPay(inv["id"].(string), second, "")
	got := g.invoiceExpanded(inv["id"].(string))
	if got["payment_intent"].(map[string]any)["payment_method"].(map[string]any)["id"] != second {
		t.Fatalf("paid with %v, want %s", got["payment_intent"], second)
	}
	_, none := g.topupInvoice(cus, first, "1000", nil)
	if status, out := g.offSessionPay(none["id"].(string), "", ""); status != http.StatusOK || out["status"] != "paid" {
		t.Fatalf("pay with the default: %d %v", status, out)
	}
}

type failure struct{ kind, decline, message string }

// @scenario "An off-session payment is declined and the invoice stays open"
func TestOffSessionDeclineLeavesTheInvoiceOpen(t *testing.T) {
	newRig(t).offSessionFails(failure{"decline", "generic_decline", "Your card was declined."})
}

// @scenario "An off-session payment with insufficient funds leaves the invoice open"
func TestOffSessionInsufficientFundsLeavesTheInvoiceOpen(t *testing.T) {
	newRig(t).offSessionFails(failure{"insufficient_funds", "insufficient_funds", "Your card has insufficient funds."})
}

// offSessionFails arms the fault c names, pays off-session and checks the invoice stays open
// with the intent showing why, then that the next attempt pays.
func (g *rig) offSessionFails(c failure) {
	t := g.t
	t.Helper()
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	id := inv["id"].(string)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","kind":"`+c.kind+`"}`)
	seen := len(g.eventTypes())
	status, out := g.offSessionPay(id, pm, "")
	e, _ := out["error"].(map[string]any)
	if status != http.StatusPaymentRequired || e["type"] != "card_error" || e["code"] != "card_declined" || e["decline_code"] != c.decline {
		t.Fatalf("%s: %d %v", c.kind, status, out)
	}
	if got := strings.Join(g.typesSince(seen), ","); got != "invoice.payment_failed" {
		t.Fatalf("%s: events %s", c.kind, got)
	}
	got := g.invoiceExpanded(id)
	intent, _ := got["payment_intent"].(map[string]any)
	lastErr, _ := intent["last_payment_error"].(map[string]any)
	card, _ := lastErr["payment_method"].(map[string]any)
	if got["status"] != "open" || got["amount_paid"] != float64(0) || intent["status"] != "requires_payment_method" ||
		intent["payment_method"].(map[string]any)["id"] != pm || lastErr["type"] != "card_error" || lastErr["code"] != "card_declined" ||
		lastErr["decline_code"] != c.decline || lastErr["message"] != c.message || card["id"] != pm {
		t.Fatalf("%s: invoice %v", c.kind, got)
	}
	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+intent["id"].(string), "")
	if pi["status"] != "requires_payment_method" || pi["payment_method"] != pm || pi["last_payment_error"] == nil {
		t.Fatalf("%s: payment intent %v", c.kind, pi)
	}
	if status, out = g.offSessionPay(id, pm, ""); status != http.StatusOK || out["status"] != "paid" {
		t.Fatalf("%s: the next attempt should pay: %d %v", c.kind, status, out)
	}
	if _, pi = g.stripe(http.MethodGet, "/v1/payment_intents/"+intent["id"].(string), ""); pi["status"] != "succeeded" || pi["last_payment_error"] != nil {
		t.Fatalf("%s: paid intent %v", c.kind, pi)
	}
}

// @scenario "An off-session payment needing authentication is confirmed on the hosted page"
func TestOffSessionAuthenticationIsConfirmedOnTheHostedPage(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	id := inv["id"].(string)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","kind":"requires_action"}`)
	seen := len(g.eventTypes())
	status, out := g.offSessionPay(id, pm, "")
	e, _ := out["error"].(map[string]any)
	if status != http.StatusPaymentRequired || e["type"] != "card_error" || e["code"] != "authentication_required" || e["decline_code"] != "authentication_required" {
		t.Fatalf("pay: %d %v", status, out)
	}
	if got, want := strings.Join(g.typesSince(seen), ","), "invoice.payment_failed,invoice.payment_action_required"; got != want {
		t.Fatalf("events %s, want %s", got, want)
	}
	got := g.invoiceExpanded(id)
	intent, _ := got["payment_intent"].(map[string]any)
	lastErr, _ := intent["last_payment_error"].(map[string]any)
	if got["status"] != "open" || intent["status"] != "requires_action" || lastErr["code"] != "authentication_required" ||
		lastErr["decline_code"] != "authentication_required" || lastErr["payment_method"].(map[string]any)["id"] != pm {
		t.Fatalf("invoice %v", got)
	}
	hosted := strings.Replace(got["hosted_invoice_url"].(string), g.s.cfg.PublicURL, g.url, 1)
	if page := g.get(hosted); !strings.Contains(page, "Pay") || !strings.Contains(page, "Total: 12.10 EUR") {
		t.Fatalf("hosted page %s", page)
	}
	seen = len(g.eventTypes())
	if resp := g.post(hosted); resp.StatusCode != http.StatusSeeOther {
		t.Fatalf("confirming on the hosted page: %d", resp.StatusCode)
	}
	if got, want := strings.Join(g.typesSince(seen), ","), "invoice.paid,invoice.payment_succeeded"; got != want {
		t.Fatalf("events after confirming %s, want %s", got, want)
	}
	paid := g.invoiceExpanded(id)
	if paid["status"] != "paid" || paid["amount_paid"] != float64(1210) ||
		paid["payment_intent"].(map[string]any)["payment_method"].(map[string]any)["id"] != pm || paid["payment_intent"].(map[string]any)["status"] != "succeeded" {
		t.Fatalf("paid invoice %v", paid)
	}
}

// @scenario "Without off_session an authentication fault keeps the requires-action error"
func TestAuthenticationFaultWithoutOffSessionKeepsItsCode(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","kind":"requires_action"}`)
	status, out := g.stripe(http.MethodPost, "/v1/invoices/"+inv["id"].(string)+"/pay", "")
	if e, _ := out["error"].(map[string]any); status != http.StatusPaymentRequired || e["code"] != "invoice_payment_intent_requires_action" {
		t.Fatalf("pay: %d %v", status, out)
	}
}

// @scenario "A payment method that is unknown or detached is refused before any charge"
func TestOffSessionPayRefusesAnUnusableCard(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	id := inv["id"].(string)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	status, out := g.offSessionPay(id, "pm_nope", "")
	if e, _ := out["error"].(map[string]any); status != http.StatusNotFound || e["code"] != "resource_missing" {
		t.Fatalf("unknown card: %d %v", status, out)
	}
	g.stripe(http.MethodPost, "/v1/payment_methods/"+pm+"/detach", "")
	status, out = g.offSessionPay(id, pm, "")
	e, _ := out["error"].(map[string]any)
	if status != http.StatusBadRequest || e["type"] != "invalid_request_error" || !strings.Contains(e["message"].(string), "does not belong to the Customer") {
		t.Fatalf("detached card: %d %v", status, out)
	}
	_, elsewhere := g.savedCard()
	status, out = g.offSessionPay(id, elsewhere, "")
	if e, _ = out["error"].(map[string]any); status != http.StatusBadRequest || !strings.Contains(e["message"].(string), "does not belong to the Customer") {
		t.Fatalf("another customer's card: %d %v", status, out)
	}
	got := g.invoiceExpanded(id)
	if got["status"] != "open" || got["attempt_count"] != float64(0) {
		t.Fatalf("the invoice should stay open and untouched: %v", got)
	}
	g.s.mu.Lock()
	left := g.s.st.failPayments[cus]
	g.s.mu.Unlock()
	if left != 1 {
		t.Fatalf("a refused card must not use up the armed fault: %d left", left)
	}
}

// @scenario "An off-session pay call replays under its Idempotency-Key"
func TestOffSessionPayReplays(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	_, inv := g.topupInvoice(cus, pm, "1000", nil)
	id := inv["id"].(string)
	status, first := g.offSessionPay(id, pm, "topup-1")
	if status != http.StatusOK || first["status"] != "paid" {
		t.Fatalf("first: %d %v", status, first)
	}
	paidEvents := len(g.eventIDs("invoice.paid"))
	status, again := g.offSessionPay(id, pm, "topup-1")
	if status != http.StatusOK || again["id"] != id || again["status"] != "paid" || len(g.eventIDs("invoice.paid")) != paidEvents {
		t.Fatalf("replay: %d %v", status, again)
	}
}

// @scenario "The hosted checkout page shows the merchant's text above Pay"
func TestCheckoutPageShowsSubmitText(t *testing.T) {
	g := newRig(t)
	_, sess := g.payCheckout(cardForm(url.Values{
		"custom_text[submit][message]": {"We charge this card again below the threshold."},
	}))
	page := g.get(strings.Replace(sess["url"].(string), g.s.cfg.PublicURL, g.url, 1))
	text := strings.Index(page, "We charge this card again below the threshold.")
	pay := strings.Index(page, "<button>Pay</button>")
	if text < 0 || pay < 0 || text > pay {
		t.Fatalf("submit text above Pay: %s", page)
	}
	// Stripe keeps the wording on the session, so the paid checkout's webhook can record it.
	kept, _ := sess["custom_text"].(map[string]any)
	submit, _ := kept["submit"].(map[string]any)
	if submit["message"] != "We charge this card again below the threshold." {
		t.Fatalf("custom_text on the session: %v", sess["custom_text"])
	}
}

// @scenario "A balance the customer owes is added to the next invoice and handed back on void"
func TestCustomerBalanceOwedIsAddedAtFinalizeAndBackOnVoid(t *testing.T) {
	g := newRig(t)
	cus, pm := g.savedCard()
	if status, out := g.stripe(http.MethodPost, "/v1/customers/"+cus, url.Values{"balance": {"700"}}.Encode()); status != http.StatusOK || out["balance"] != float64(700) {
		t.Fatalf("set balance: %d %v", status, out)
	}

	status, inv := g.topupInvoice(cus, pm, "2500", nil)
	if status != http.StatusOK {
		t.Fatalf("finalize: %d %v", status, inv)
	}
	total := inv["total"].(float64)
	if inv["amount_due"] != total+700 || inv["starting_balance"] != float64(700) || inv["ending_balance"] != float64(0) {
		t.Fatalf("balance not applied: total %v, %v", total, inv)
	}
	if _, c := g.stripe(http.MethodGet, "/v1/customers/"+cus, ""); c["balance"] != float64(0) {
		t.Fatalf("customer balance after finalize: %v", c["balance"])
	}

	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+inv["id"].(string)+"/void", ""); status != http.StatusOK {
		t.Fatalf("void: %d %v", status, out)
	}
	if _, c := g.stripe(http.MethodGet, "/v1/customers/"+cus, ""); c["balance"] != float64(700) {
		t.Fatalf("customer balance after void: %v", c["balance"])
	}
}
