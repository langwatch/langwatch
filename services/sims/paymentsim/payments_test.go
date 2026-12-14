package paymentsim

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// payForm is a one-off checkout for 10 USD of credits, billed as 850 euro cents.
func payForm(customer string, extra url.Values) string {
	form := url.Values{
		"mode": {"payment"}, "success_url": {"http://app/ok?s={CHECKOUT_SESSION_ID}"}, "cancel_url": {"http://app/back"},
		"line_items[0][price_data][currency]":            {"eur"},
		"line_items[0][price_data][unit_amount]":         {"850"},
		"line_items[0][price_data][product_data][name]":  {"LangWatch credits"},
		"line_items[0][quantity]":                        {"1"},
		"invoice_creation[enabled]":                      {"true"},
		"automatic_tax[enabled]":                         {"true"},
		"metadata[organizationId]":                       {"org_1"},
		"metadata[kind]":                                 {"credits"},
		"payment_intent_data[metadata][organizationId]":  {"org_1"},
		"invoice_creation[invoice_data][metadata][kind]": {"credits"},
		"client_reference_id":                            {"credits_org_1"},
	}
	if customer != "" {
		form.Set("customer", customer)
	}
	for k, v := range extra {
		form[k] = v
	}
	return form.Encode()
}

// payCheckout opens a payment checkout for a new customer and returns the customer and session.
func (g *rig) payCheckout(extra url.Values) (string, map[string]any) {
	g.t.Helper()
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c&name=Acme")
	status, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", payForm(cus["id"].(string), extra))
	if status != http.StatusOK {
		g.t.Fatalf("payment checkout: %d %v", status, sess)
	}
	return cus["id"].(string), sess
}

func (g *rig) complete(session string) (int, map[string]any) {
	g.t.Helper()
	return g.control(http.MethodPost, "/_sim/api/checkout/"+session+"/complete", "")
}

// eventObject is data.object of the newest event of typ.
func (g *rig) eventObject(typ string) map[string]any {
	g.t.Helper()
	events, _, _ := g.s.hook.snapshot()
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Event.Type == typ {
			var obj map[string]any
			if err := json.Unmarshal(events[i].Event.Data.Object, &obj); err != nil {
				g.t.Fatal(err)
			}
			return obj
		}
	}
	g.t.Fatalf("no %s event in %v", typ, g.eventTypes())
	return nil
}

// @scenario "A one-off checkout payment is created, paid and announced as Stripe does"
func TestPaymentCheckoutIsCreatedAndPaid(t *testing.T) {
	g := newRig(t)
	cus, sess := g.payCheckout(nil)
	if sess["mode"] != "payment" || sess["status"] != "open" || sess["payment_status"] != "unpaid" ||
		sess["amount_total"] != float64(850) || sess["currency"] != "eur" || sess["customer"] != cus ||
		sess["metadata"].(map[string]any)["organizationId"] != "org_1" || sess["subscription"] != nil ||
		sess["automatic_tax"].(map[string]any)["enabled"] != true ||
		sess["invoice_creation"].(map[string]any)["enabled"] != true {
		t.Fatalf("open session %v", sess)
	}
	id := sess["id"].(string)

	status, done := g.complete(id)
	if status != http.StatusOK || done["status"] != "complete" || done["payment_status"] != "paid" {
		t.Fatalf("complete: %d %v", status, done)
	}
	intent, invoice := done["payment_intent"].(string), done["invoice"].(string)
	if !strings.HasPrefix(intent, "pi_") || !strings.HasPrefix(invoice, "in_") {
		t.Fatalf("intent %q invoice %q", intent, invoice)
	}

	_, got := g.stripe(http.MethodGet, "/v1/checkout/sessions/"+id, "")
	for _, key := range []string{"mode", "payment_status", "payment_intent", "invoice", "amount_total", "currency", "status"} {
		if got[key] != done[key] {
			t.Fatalf("retrieve %s = %v, completed %v", key, got[key], done[key])
		}
	}
	if got["metadata"].(map[string]any)["kind"] != "credits" {
		t.Fatalf("retrieved metadata %v", got["metadata"])
	}

	_, list := g.stripe(http.MethodGet, "/v1/invoices", "customer="+cus)
	invoices := list["data"].([]any)
	if len(invoices) != 1 {
		t.Fatalf("invoices %v", list)
	}
	inv := invoices[0].(map[string]any)
	if inv["id"] != invoice || inv["status"] != "paid" || inv["amount_paid"] != float64(850) || inv["currency"] != "eur" ||
		inv["payment_intent"] != intent || inv["subscription"] != nil || inv["hosted_invoice_url"] == nil || inv["invoice_pdf"] == nil ||
		inv["metadata"].(map[string]any)["kind"] != "credits" {
		t.Fatalf("invoice %v", inv)
	}
	line := inv["lines"].(map[string]any)["data"].([]any)[0].(map[string]any)
	if line["amount"] != float64(850) || line["description"] != "LangWatch credits" {
		t.Fatalf("invoice line %v", line)
	}

	_, pi := g.stripe(http.MethodGet, "/v1/payment_intents/"+intent, "")
	charge := pi["latest_charge"].(string)
	if pi["status"] != "succeeded" || pi["amount"] != float64(850) || pi["currency"] != "eur" || pi["customer"] != cus ||
		pi["metadata"].(map[string]any)["organizationId"] != "org_1" || !strings.HasPrefix(charge, "ch_") {
		t.Fatalf("payment intent %v", pi)
	}
	_, ch := g.stripe(http.MethodGet, "/v1/charges/"+charge, "")
	if ch["payment_intent"] != intent || ch["paid"] != true || ch["amount"] != float64(850) || ch["refunded"] != false || ch["disputed"] != false {
		t.Fatalf("charge %v", ch)
	}

	if got, want := strings.Join(g.eventTypes(), ","), "invoice.finalized,invoice.paid,invoice.payment_succeeded,checkout.session.completed"; got != want {
		t.Fatalf("events %s, want %s", got, want)
	}
	evt := g.eventObject("checkout.session.completed")
	if evt["mode"] != "payment" || evt["payment_status"] != "paid" || evt["payment_intent"] != intent || evt["invoice"] != invoice ||
		evt["amount_total"] != float64(850) || evt["currency"] != "eur" || evt["metadata"].(map[string]any)["organizationId"] != "org_1" {
		t.Fatalf("webhook payload %v", evt)
	}
	if attempts := g.deliver(g.eventIDs("checkout.session.completed"), ""); attempts[0].(map[string]any)["status"] != float64(200) {
		t.Fatalf("delivery %v", attempts)
	}
	if status, _ = g.complete(id); status != http.StatusBadRequest {
		t.Fatalf("paying twice: %d", status)
	}
}

// @scenario "A one-off checkout without invoice creation leaves no invoice"
func TestPaymentCheckoutWithoutInvoiceCreation(t *testing.T) {
	g := newRig(t)
	cus, sess := g.payCheckout(url.Values{"invoice_creation[enabled]": {"false"}})
	_, done := g.complete(sess["id"].(string))
	if done["invoice"] != nil || !strings.HasPrefix(done["payment_intent"].(string), "pi_") {
		t.Fatalf("session %v", done)
	}
	_, list := g.stripe(http.MethodGet, "/v1/invoices", "customer="+cus)
	if len(list["data"].([]any)) != 0 {
		t.Fatalf("invoices %v", list)
	}
	if got, want := strings.Join(g.eventTypes(), ","), "checkout.session.completed"; got != want {
		t.Fatalf("events %s", got)
	}
}

// @scenario "A one-off checkout page shows the amount and the buyer pays it there"
func TestPaymentCheckoutPage(t *testing.T) {
	g := newRig(t)
	_, sess := g.payCheckout(nil)
	path := "/checkout/" + sess["id"].(string)
	if sess["url"] != "http://localhost:5599"+path {
		t.Fatalf("url %v", sess["url"])
	}
	page := g.get(g.url + path)
	if !strings.Contains(page, "8.50 EUR") || !strings.Contains(page, "LangWatch credits") || !strings.Contains(page, "Pay") {
		t.Fatalf("page %s", page)
	}
	resp := g.post(g.url + path)
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "http://app/ok?s="+sess["id"].(string) {
		t.Fatalf("pay answered %d to %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	_, got := g.stripe(http.MethodGet, "/v1/checkout/sessions/"+sess["id"].(string), "")
	if got["payment_status"] != "paid" {
		t.Fatalf("session %v", got)
	}
}

// @scenario "A declined card leaves a one-off checkout open"
func TestPaymentCheckoutDeclinedStaysOpen(t *testing.T) {
	g := newRig(t)
	cus, sess := g.payCheckout(nil)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	status, refused := g.complete(sess["id"].(string))
	if status != http.StatusPaymentRequired || refused["error"].(map[string]any)["code"] != "card_declined" {
		t.Fatalf("declined: %d %v", status, refused)
	}
	_, still := g.stripe(http.MethodGet, "/v1/checkout/sessions/"+sess["id"].(string), "")
	if still["status"] != "open" || still["payment_status"] != "unpaid" || still["payment_intent"] != nil {
		t.Fatalf("session %v", still)
	}
	if len(g.eventTypes()) != 0 {
		t.Fatalf("events %v", g.eventTypes())
	}
	if status, _ = g.complete(sess["id"].(string)); status != http.StatusOK {
		t.Fatalf("retry after the fault: %d", status)
	}
}

// @scenario "A one-off checkout asks for what Stripe asks for"
func TestPaymentCheckoutValidates(t *testing.T) {
	g := newRig(t)
	for name, drop := range map[string]string{
		"currency":    "line_items[0][price_data][currency]",
		"unit_amount": "line_items[0][price_data][unit_amount]",
		"name":        "line_items[0][price_data][product_data][name]",
		"quantity":    "line_items[0][quantity]",
	} {
		form, _ := url.ParseQuery(payForm("", nil))
		form.Del(drop)
		status, out := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
		if status != http.StatusBadRequest || out["error"].(map[string]any)["code"] != "parameter_missing" {
			t.Fatalf("without %s: %d %v", name, status, out)
		}
	}
	form, _ := url.ParseQuery(payForm("", url.Values{
		"line_items[1][price_data][currency]": {"usd"}, "line_items[1][price_data][unit_amount]": {"100"},
		"line_items[1][price_data][product_data][name]": {"Other"}, "line_items[1][quantity]": {"1"},
	}))
	if status, out := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode()); status != http.StatusBadRequest {
		t.Fatalf("mixed currencies: %d %v", status, out)
	}
	if status, out := g.stripe(http.MethodPost, "/v1/checkout/sessions", "mode=setup&success_url=http%3A%2F%2Fa"); status != http.StatusBadRequest {
		t.Fatalf("setup mode: %d %v", status, out)
	}
}

// paidPayment completes a payment checkout and returns the payment intent and charge.
func (g *rig) paidPayment() (string, string) {
	g.t.Helper()
	_, sess := g.payCheckout(nil)
	_, done := g.complete(sess["id"].(string))
	intent := done["payment_intent"].(string)
	return intent, "ch_" + strings.TrimPrefix(intent, "pi_")
}

// @scenario "A dispute is raised and closed on a charge"
func TestDisputeIsRaisedAndClosed(t *testing.T) {
	g := newRig(t)
	intent, charge := g.paidPayment()

	status, dispute := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", `{"reason":"fraudulent"}`)
	if status != http.StatusOK || dispute["status"] != "needs_response" || dispute["charge"] != charge || dispute["payment_intent"] != intent ||
		dispute["amount"] != float64(850) || dispute["currency"] != "eur" || dispute["reason"] != "fraudulent" || !strings.HasPrefix(dispute["id"].(string), "dp_") {
		t.Fatalf("dispute: %d %v", status, dispute)
	}
	created := g.eventObject("charge.dispute.created")
	if created["id"] != dispute["id"] || created["status"] != "needs_response" || created["payment_intent"] != intent || created["charge"] != charge {
		t.Fatalf("created payload %v", created)
	}
	_, ch := g.stripe(http.MethodGet, "/v1/charges/"+charge, "")
	if ch["disputed"] != true {
		t.Fatalf("charge %v", ch)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", ""); status != http.StatusBadRequest {
		t.Fatalf("a second open dispute: %d", status)
	}

	for _, bad := range []string{`{"status":"open"}`, `{}`} {
		if status, _ = g.control(http.MethodPost, "/_sim/api/disputes/"+dispute["id"].(string)+"/close", bad); status != http.StatusBadRequest {
			t.Fatalf("closing with %s: %d", bad, status)
		}
	}
	status, closed := g.control(http.MethodPost, "/_sim/api/disputes/"+dispute["id"].(string)+"/close", `{"status":"won"}`)
	if status != http.StatusOK || closed["status"] != "won" {
		t.Fatalf("close: %d %v", status, closed)
	}
	won := g.eventObject("charge.dispute.closed")
	if won["status"] != "won" || won["payment_intent"] != intent || won["charge"] != charge || won["id"] != dispute["id"] {
		t.Fatalf("closed payload %v", won)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/disputes/"+dispute["id"].(string)+"/close", `{"status":"lost"}`); status != http.StatusBadRequest {
		t.Fatalf("closing twice: %d", status)
	}

	_, again := g.control(http.MethodPost, "/_sim/api/charges/"+intent+"/dispute", `{"reason":"general"}`)
	_, _ = g.control(http.MethodPost, "/_sim/api/disputes/"+again["id"].(string)+"/close", `{"status":"lost"}`)
	if lost := g.eventObject("charge.dispute.closed"); lost["status"] != "lost" || lost["id"] != again["id"] {
		t.Fatalf("lost payload %v", lost)
	}
	_, listed := g.control(http.MethodGet, "/_sim/api/disputes", "")
	if len(listed["disputes"].([]any)) != 2 {
		t.Fatalf("listed %v", listed)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/charges/ch_unknown/dispute", ""); status != http.StatusNotFound {
		t.Fatalf("unknown charge: %d", status)
	}
}

// @scenario "An inquiry opens and closes without a chargeback"
func TestInquiryOpensAndClosesWithoutChargeback(t *testing.T) {
	g := newRig(t)
	intent, charge := g.paidPayment()

	status, inquiry := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", `{"inquiry":true}`)
	if status != http.StatusOK || inquiry["status"] != "warning_needs_response" {
		t.Fatalf("inquiry: %d %v", status, inquiry)
	}
	if created := g.eventObject("charge.dispute.created"); created["status"] != "warning_needs_response" || created["payment_intent"] != intent {
		t.Fatalf("created payload %v", created)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", ""); status != http.StatusBadRequest {
		t.Fatalf("a dispute beside an open inquiry: %d", status)
	}
	closePath := "/_sim/api/disputes/" + inquiry["id"].(string) + "/close"
	for _, bad := range []string{`{"status":"won"}`, `{"status":"lost"}`} {
		if status, _ = g.control(http.MethodPost, closePath, bad); status != http.StatusBadRequest {
			t.Fatalf("closing an inquiry with %s: %d", bad, status)
		}
	}
	if status, closed := g.control(http.MethodPost, closePath, `{"status":"warning_closed"}`); status != http.StatusOK || closed["status"] != "warning_closed" {
		t.Fatalf("close: %d %v", status, closed)
	}
	if closed := g.eventObject("charge.dispute.closed"); closed["status"] != "warning_closed" {
		t.Fatalf("closed payload %v", closed)
	}

	_, chargeback := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", "")
	if status, _ = g.control(http.MethodPost, "/_sim/api/disputes/"+chargeback["id"].(string)+"/close", `{"status":"warning_closed"}`); status != http.StatusBadRequest {
		t.Fatalf("closing a chargeback as warning_closed: %d", status)
	}
}

// @scenario "Disputes are listed by payment intent as Stripe lists them"
func TestDisputesAreListedByPaymentIntent(t *testing.T) {
	g := newRig(t)
	disputed, charge := g.paidPayment()
	untouched, _ := g.paidPayment()
	_, dispute := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", "")

	status, listed := g.stripe(http.MethodGet, "/v1/disputes", "payment_intent="+disputed)
	data, _ := listed["data"].([]any)
	if status != http.StatusOK || len(data) != 1 || data[0].(map[string]any)["id"] != dispute["id"] ||
		data[0].(map[string]any)["status"] != "needs_response" {
		t.Fatalf("disputes of %s: %d %v", disputed, status, listed)
	}
	_, none := g.stripe(http.MethodGet, "/v1/disputes", "payment_intent="+untouched)
	if data, _ := none["data"].([]any); len(data) != 0 {
		t.Fatalf("disputes of %s: %v", untouched, none)
	}
}

// @scenario "A refund of a one-off payment announces charge.refunded"
func TestRefundOfAPaymentAnnouncesTheCharge(t *testing.T) {
	g := newRig(t)
	intent, charge := g.paidPayment()

	status, refund := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/refund", `{"amount":300}`)
	if status != http.StatusOK || refund["amount"] != float64(300) || refund["payment_intent"] != intent || refund["charge"] != charge {
		t.Fatalf("partial refund: %d %v", status, refund)
	}
	evt := g.eventObject("charge.refunded")
	if evt["id"] != charge || evt["payment_intent"] != intent || evt["amount_refunded"] != float64(300) || evt["refunded"] != false || evt["amount"] != float64(850) {
		t.Fatalf("charge.refunded payload %v", evt)
	}

	status, rest := g.stripe(http.MethodPost, "/v1/refunds", "payment_intent="+intent)
	if status != http.StatusOK || rest["amount"] != float64(550) {
		t.Fatalf("api refund of the rest: %d %v", status, rest)
	}
	full := g.eventObject("charge.refunded")
	if full["amount_refunded"] != float64(850) || full["refunded"] != true {
		t.Fatalf("fully refunded payload %v", full)
	}
	if status, again := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/refund", ""); status != http.StatusBadRequest {
		t.Fatalf("refunding again: %d %v", status, again)
	}
	_, listed := g.control(http.MethodGet, "/_sim/api/refunds", "")
	if len(listed["refunds"].([]any)) != 2 {
		t.Fatalf("listed %v", listed)
	}
}

// @scenario "A subscription invoice's charge can be disputed and refunded too"
func TestSubscriptionChargeCanBeDisputed(t *testing.T) {
	g := newRig(t)
	_, subID := g.subscribe(1)
	_, sub := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "expand[0]=latest_invoice")
	intent := sub["latest_invoice"].(map[string]any)["payment_intent"].(string)
	charge := "ch_" + strings.TrimPrefix(intent, "pi_")
	status, dispute := g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/dispute", "")
	if status != http.StatusOK || dispute["payment_intent"] != intent {
		t.Fatalf("dispute: %d %v", status, dispute)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/charges/"+charge+"/refund", ""); status != http.StatusOK {
		t.Fatalf("refund: %d", status)
	}
	if got := g.eventObject("charge.refunded"); got["payment_intent"] != intent {
		t.Fatalf("payload %v", got)
	}
}

// get reads a hosted page as text.
func (g *rig) get(target string) string {
	g.t.Helper()
	req, _ := http.NewRequestWithContext(g.t.Context(), http.MethodGet, target, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		g.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return string(raw)
}

// post presses a hosted page's button without following the redirect it answers.
func (g *rig) post(target string) *http.Response {
	g.t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequestWithContext(g.t.Context(), http.MethodPost, target, nil)
	resp, err := client.Do(req)
	if err != nil {
		g.t.Fatal(err)
	}
	_ = resp.Body.Close()
	return resp
}
