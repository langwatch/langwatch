package paymentsim

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

// Payment is Stripe's payment intent. A one-off checkout stores one from its first attempt:
// requires_payment_method after a decline, processing while a delayed method settles, then
// succeeded. An invoice's is built on the fly from the invoice, paid or failed, so its charge can
// be disputed or refunded too. payment_method is set only when a card was saved or used.
type Payment struct {
	ID               string            `json:"id"`
	Object           string            `json:"object"`
	Amount           int64             `json:"amount"`
	AmountReceived   int64             `json:"amount_received"`
	Created          int64             `json:"created"`
	Currency         string            `json:"currency"`
	Customer         *string           `json:"customer"`
	LastPaymentError *PaymentError     `json:"last_payment_error"`
	LatestCharge     string            `json:"latest_charge"`
	Livemode         bool              `json:"livemode"`
	Metadata         map[string]string `json:"metadata"`
	PaymentMethod    *string           `json:"payment_method"`
	SetupFutureUsage *string           `json:"setup_future_usage"`
	Status           string            `json:"status"`

	invoice     *string
	fromInvoice bool
}

// PaymentError is a payment intent's last_payment_error: why its latest attempt failed.
type PaymentError struct {
	Charge        string         `json:"charge,omitempty"`
	Code          string         `json:"code"`
	DeclineCode   string         `json:"decline_code,omitempty"`
	DocURL        string         `json:"doc_url"`
	Message       string         `json:"message"`
	PaymentMethod *PaymentMethod `json:"payment_method,omitempty"`
	Type          string         `json:"type"`
}

const (
	intentSucceeded      = "succeeded"
	intentProcessing     = "processing"
	intentNeedsMethod    = "requires_payment_method"
	intentRequiresAction = "requires_action"
)

// attemptFailure is the last_payment_error a card fault leaves on the intent, and the
// error the hosted page and the control call answer with; nil for any other kind. A card
// error names its charge once the intent has one (completePayment).
func attemptFailure(kind string) (*PaymentError, *apiError) {
	e := &PaymentError{Type: "card_error", Code: "card_declined"}
	switch kind {
	case faultDecline:
		e.DeclineCode, e.Message = "generic_decline", "Your card was declined."
	case faultInsufficientFunds:
		e.DeclineCode, e.Message = "insufficient_funds", "Your card has insufficient funds."
	case faultRequiresAction:
		e = &PaymentError{
			Type: "invalid_request_error", Code: "payment_intent_authentication_failure",
			Message: "The provided PaymentMethod has failed authentication. You can provide payment_method_data or a new PaymentMethod to attempt to fulfill this PaymentIntent again.",
		}
	default:
		return nil, nil
	}
	e.DocURL = "https://stripe.com/docs/error-codes/" + strings.ReplaceAll(e.Code, "_", "-")
	return e, &apiError{status: http.StatusPaymentRequired, errType: e.Type, code: e.Code, declineCode: e.DeclineCode, message: e.Message}
}

// asyncFailure is the last_payment_error of a delayed debit the bank returned unpaid.
func asyncFailure(charge string) *PaymentError {
	return &PaymentError{
		Charge: charge, Type: "invalid_request_error", Code: "payment_intent_payment_attempt_failed",
		DocURL:  "https://stripe.com/docs/error-codes/payment-intent-payment-attempt-failed",
		Message: "The latest payment attempt for the PaymentIntent has failed.",
	}
}

// notCharged refuses a refund or a dispute on a payment intent that never succeeded.
func notCharged(pay *Payment) *apiError {
	if pay.Status == intentSucceeded {
		return nil
	}
	return &apiError{status: http.StatusBadRequest, errType: "invalid_request_error", message: fmt.Sprintf("This PaymentIntent (%s) does not have a successful charge to refund.", pay.ID)}
}

// Charge is Stripe's charge for a payment: ch_ for the pi_.
type Charge struct {
	ID             string            `json:"id"`
	Object         string            `json:"object"`
	Amount         int64             `json:"amount"`
	AmountCaptured int64             `json:"amount_captured"`
	AmountRefunded int64             `json:"amount_refunded"`
	Created        int64             `json:"created"`
	Currency       string            `json:"currency"`
	Customer       *string           `json:"customer"`
	Disputed       bool              `json:"disputed"`
	Invoice        *string           `json:"invoice"`
	Livemode       bool              `json:"livemode"`
	Metadata       map[string]string `json:"metadata"`
	Paid           bool              `json:"paid"`
	PaymentIntent  string            `json:"payment_intent"`
	Refunded       bool              `json:"refunded"`
	Status         string            `json:"status"`
}

// Dispute is Stripe's dispute: needs_response until it closes won or lost; an inquiry is
// warning_needs_response until it closes warning_closed.
type Dispute struct {
	ID                 string            `json:"id"`
	Object             string            `json:"object"`
	Amount             int64             `json:"amount"`
	Charge             string            `json:"charge"`
	Created            int64             `json:"created"`
	Currency           string            `json:"currency"`
	EvidenceDetails    map[string]any    `json:"evidence_details"`
	IsChargeRefundable bool              `json:"is_charge_refundable"`
	Livemode           bool              `json:"livemode"`
	Metadata           map[string]string `json:"metadata"`
	PaymentIntent      string            `json:"payment_intent"`
	Reason             string            `json:"reason"`
	Status             string            `json:"status"`
}

const (
	disputeOpen = "needs_response"
	inquiryOpen = "warning_needs_response"
)

// isOpen is whether a dispute or an inquiry still waits to close.
func (d *Dispute) isOpen() bool { return d.Status == disputeOpen || d.Status == inquiryOpen }

func chargeIDOf(intent string) string { return "ch_" + strings.TrimPrefix(intent, "pi_") }

// paymentLine is one validated line of a payment-mode session.
type paymentLine struct {
	price    *Price
	name     string
	currency string
	unit     int64
	quantity int64
}

// paymentLines reads line_items[n] as price_data (currency, unit_amount, product_data[name])
// or an existing one-time price, each with a quantity; it creates nothing until all are valid.
func (s *Server) paymentLines(specs []params) ([]paymentLine, error) {
	out := make([]paymentLine, 0, len(specs))
	for i, spec := range specs {
		line, err := s.paymentLine(fmt.Sprintf("line_items[%d]", i), spec)
		if err != nil {
			return nil, err
		}
		if len(out) > 0 && line.currency != out[0].currency {
			return nil, invalid("line_items", "You cannot combine currencies on a single customer. This customer has had a %s charge, but you are attempting to add a %s charge.", out[0].currency, line.currency)
		}
		out = append(out, line)
	}
	return out, nil
}

func (s *Server) paymentLine(at string, spec params) (paymentLine, error) {
	if !spec.has("quantity") {
		return paymentLine{}, missingParam(at + "[quantity]")
	}
	quantity, ok := spec.integer("quantity")
	if !ok || quantity < 1 {
		return paymentLine{}, invalid(at+"[quantity]", "Invalid positive integer: %s", spec.str("quantity"))
	}
	if id := spec.str("price"); id != "" {
		return s.existingPriceLine(at, id, quantity)
	}
	data := spec.sub("price_data")
	for _, key := range []string{"currency", "unit_amount"} {
		if data.str(key) == "" {
			return paymentLine{}, missingParam(at + "[price_data][" + key + "]")
		}
	}
	name := data.sub("product_data").str("name")
	if name == "" {
		return paymentLine{}, missingParam(at + "[price_data][product_data][name]")
	}
	unit, ok := data.integer("unit_amount")
	if !ok || unit < 1 {
		return paymentLine{}, invalid(at+"[price_data][unit_amount]", "Invalid positive integer: %s", data.str("unit_amount"))
	}
	return paymentLine{name: name, currency: strings.ToLower(data.str("currency")), unit: unit, quantity: quantity}, nil
}

func (s *Server) existingPriceLine(at, id string, quantity int64) (paymentLine, error) {
	pr := s.st.price(id)
	if pr == nil {
		return paymentLine{}, noSuch("price", id)
	}
	// Stripe refuses a payment checkout with nothing to charge; a zero total would leave no intent.
	if pr.Recurring != nil || pr.UnitAmount == nil || *pr.UnitAmount < 1 {
		return paymentLine{}, invalid(at+"[price]", "paymentsim fakes payment checkout for one-time prices with a positive unit amount only.")
	}
	line := paymentLine{price: pr, currency: pr.Currency, unit: *pr.UnitAmount, quantity: quantity}
	if prod := s.st.products[pr.productID]; prod != nil {
		line.name = prod.Name
	}
	return line, nil
}

// paymentSession opens a payment-mode session: priced lines, the invoice and tax switches, the
// metadata the paid invoice and payment intent will carry.
func (s *Server) paymentSession(sess *Session, specs []params, p params) (*Session, error) {
	lines, err := s.paymentLines(specs)
	if err != nil {
		return nil, err
	}
	for _, l := range lines {
		pr := l.price
		if pr == nil {
			product := s.st.id("prod")
			s.st.products[product] = &Product{ID: product, Object: "product", Active: true, Created: sess.Created, Metadata: map[string]string{}, Name: l.name}
			pr = &Price{
				ID: s.st.id("price"), Object: "price", BillingScheme: "per_unit", Created: sess.Created, Currency: l.currency,
				Metadata: map[string]string{}, Type: "one_time", UnitAmount: ptr(l.unit), productID: product,
			}
		}
		line := sessionLine{
			ID: s.st.id("li"), Object: "item", Price: s.st.render(pr, false, false), Quantity: ptr(l.quantity),
			Currency: l.currency, Description: l.name, AmountTotal: l.unit * l.quantity,
		}
		sess.AmountTotal += line.AmountTotal
		sess.lines = append(sess.lines, line)
	}
	sess.Currency = ptr(lines[0].currency)
	sess.AmountSubtotal = sess.AmountTotal
	sess.TotalDetails = &TotalDetails{}
	sess.setupUsage = p.sub("payment_intent_data").str("setup_future_usage")
	sess.submitText = p.sub("custom_text").sub("submit").str("message")
	if sess.submitText != "" {
		sess.CustomText = &CustomText{Submit: &CustomTextMessage{Message: sess.submitText}}
	}
	sess.updateAddress = p.sub("customer_update").str("address") == "auto"
	sess.AutomaticTax = &AutomaticTax{Enabled: p.sub("automatic_tax").boolean("enabled")}
	sess.InvoiceCreation = &InvoiceCreation{Enabled: p.sub("invoice_creation").boolean("enabled")}
	sess.invoiceMeta, sess.intentMeta = p.sub("invoice_creation").sub("invoice_data").metadata(), p.sub("payment_intent_data").metadata()
	sess.URL = ptr(s.cfg.PublicURL + "/checkout/" + sess.ID)
	s.st.sessions[sess.ID] = sess
	return sess, nil
}

// lineLabel is a session line on the hosted page: its product name when it has one.
func lineLabel(l sessionLine) string {
	if l.Description != "" {
		return fmt.Sprintf("%s × %d", l.Description, orZero(l.Quantity))
	}
	return fmt.Sprintf("%s × %d", l.Price.ID, orZero(l.Quantity))
}

// completePayment runs one attempt at a payment-mode session under the fault kind taken for it
// ("" pays). A card fault leaves the session open and its intent requires_payment_method, with
// payment_intent.payment_failed; a delayed method completes it unpaid with the intent processing;
// otherwise it is paid. The intent is the one an earlier attempt made, as Stripe reuses it, and it
// is for the total with the tax of the buyer's country, which the session takes once it completes.
func (s *Server) completePayment(sess *Session, kind string) *apiError {
	pay := s.sessionPayment(sess)
	tax, country := s.sessionTax(sess)
	pay.Amount = sess.AmountSubtotal + tax
	if lastErr, refused := attemptFailure(kind); refused != nil {
		s.track(sess, pay)
		if lastErr.Type == "card_error" {
			lastErr.Charge = pay.LatestCharge
		}
		pay.Status, pay.AmountReceived, pay.LastPaymentError = intentNeedsMethod, 0, lastErr
		s.emit("payment_intent.payment_failed", pay, nil)
		return refused
	}
	if sess.CustomerDetails == nil {
		sess.CustomerDetails = &CustomerDetails{Email: optional(sess.customerEmail)}
	}
	s.takeTax(sess, country, tax)
	if kind == faultDelayed {
		s.track(sess, pay)
		pay.Status, pay.LastPaymentError = intentProcessing, nil
	} else {
		s.collect(sess, pay)
	}
	sess.Status = "complete"
	if sess.AutomaticTax != nil && sess.AutomaticTax.Enabled {
		sess.AutomaticTax.Status = ptr("complete")
	}
	s.emit("checkout.session.completed", sess, nil)
	return nil
}

// sessionPayment is the intent an earlier attempt at sess made, or a new one not yet stored.
func (s *Server) sessionPayment(sess *Session) *Payment {
	if sess.PaymentIntent != nil {
		if i := slices.IndexFunc(s.st.payments, func(p *Payment) bool { return p.ID == *sess.PaymentIntent }); i >= 0 {
			return s.st.payments[i]
		}
	}
	return &Payment{
		Object: "payment_intent", Amount: sess.AmountTotal, Created: s.now().Unix(), Currency: deref(sess.Currency),
		Customer: sess.Customer, Metadata: orEmpty(sess.intentMeta), SetupFutureUsage: optional(sess.setupUsage),
	}
}

// sessionTax is the tax a session adds for its buyer, and the buyer's country: the one the
// complete call named, else NL. A session without automatic tax adds none.
func (s *Server) sessionTax(sess *Session) (int64, string) {
	country := strings.ToUpper(cmp.Or(sess.buyerCountry, defaultBuyerCountry))
	if sess.AutomaticTax == nil || !sess.AutomaticTax.Enabled {
		return 0, country
	}
	return s.taxFor(country, sess.AmountSubtotal), country
}

// takeTax puts the tax on a completing session and the buyer's country where Stripe records it:
// on the session's customer details, and on the customer when it asked to be updated.
func (s *Server) takeTax(sess *Session, country string, tax int64) {
	sess.TotalDetails, sess.AmountTotal = &TotalDetails{AmountTax: tax}, sess.AmountSubtotal+tax
	if sess.AutomaticTax != nil && sess.AutomaticTax.Enabled || sess.buyerCountry != "" {
		sess.CustomerDetails.Address = &Address{Country: country}
	}
	if c := s.st.customers[deref(sess.Customer)]; c != nil && sess.updateAddress {
		c.Address = &Address{Country: country}
	}
}

// saveCard saves the card a payment-mode checkout paid with on its customer when the session asked
// to keep it (setup_future_usage). Without that no card is saved and the intent has no payment_method.
func (s *Server) saveCard(sess *Session, pay *Payment) {
	if sess.setupUsage == "" || sess.Customer == nil || pay.PaymentMethod != nil {
		return
	}
	pay.PaymentMethod = ptr(s.newCard(*sess.Customer).ID)
}

// renderPayment is pay as answered: payment_method is the card's id, or the card when expanded.
func (s *Server) renderPayment(pay *Payment, expandMethod bool) any {
	if !expandMethod || pay.PaymentMethod == nil || s.st.method(*pay.PaymentMethod) == nil {
		return pay
	}
	out := fields(pay)
	out["payment_method"] = s.st.method(*pay.PaymentMethod)
	return out
}

// track stores a new intent under its own id and names it on the session.
func (s *Server) track(sess *Session, pay *Payment) {
	if pay.ID != "" {
		return
	}
	pay.ID = "pi_" + s.st.id("pay")
	pay.LatestCharge = chargeIDOf(pay.ID)
	s.st.payments = append(s.st.payments, pay)
	sess.PaymentIntent = &pay.ID
}

// collect succeeds the intent and marks the session paid, with a paid invoice when the session
// asked for one.
func (s *Server) collect(sess *Session, pay *Payment) {
	s.saveCard(sess, pay)
	if sess.InvoiceCreation != nil && sess.InvoiceCreation.Enabled {
		s.invoiceSession(sess, pay)
	}
	s.track(sess, pay)
	pay.Status, pay.AmountReceived, pay.LastPaymentError = intentSucceeded, pay.Amount, nil
	sess.PaymentStatus = "paid"
}

// invoiceSession writes the session's lines (and its tax) to a paid invoice. A first attempt's
// intent takes the invoice's pi_ id, as before.
func (s *Server) invoiceSession(sess *Session, pay *Payment) {
	now := s.now().Unix()
	inv := s.draftInvoice(*sess.Customer, deref(sess.Currency), "charge_automatically", nil, sess.invoiceMeta)
	inv.AutoAdvance, inv.Attempted, inv.AttemptCount = false, true, 1
	for _, l := range sess.lines {
		s.addLine(inv, &Line{Amount: l.AmountTotal, Description: optional(l.Description), Period: Period{Start: now, End: now}, Price: l.Price, Quantity: l.Quantity, Type: "invoiceitem"})
	}
	if sess.AutomaticTax != nil && sess.AutomaticTax.Enabled && sess.TotalDetails != nil {
		inv.AutomaticTax = AutomaticTax{Enabled: true, Status: ptr("complete")}
		inv.Tax = ptr(sess.TotalDetails.AmountTax)
		inv.retotal()
	}
	if pay.ID != "" {
		inv.PaymentIntent = ptr(pay.ID)
	}
	s.open(inv)
	s.markPaid(inv, false)
	s.emit("invoice.payment_succeeded", inv, nil)
	pay.invoice, sess.Invoice = &inv.ID, &inv.ID
	if pay.ID == "" {
		pay.ID = *inv.PaymentIntent
		pay.LatestCharge = chargeIDOf(pay.ID)
		s.st.payments = append(s.st.payments, pay)
		sess.PaymentIntent = &pay.ID
	}
}

// handleSettle settles a delayed payment ({"outcome":"succeeded"|"failed"}): paid, with
// checkout.session.async_payment_succeeded; or returned, the intent requires_payment_method,
// with payment_intent.payment_failed then checkout.session.async_payment_failed.
func (s *Server) handleSettle(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Outcome string `json:"outcome"`
	}
	if !decode(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sess := s.st.sessions[r.PathValue("id")]
	if sess == nil {
		writeJSON(w, http.StatusNotFound, noSuch("checkout.session", r.PathValue("id")).body())
		return
	}
	pay := s.sessionPayment(sess)
	if sess.Status != "complete" || sess.PaymentStatus != "unpaid" || pay.Status != intentProcessing {
		controlError(w, http.StatusBadRequest, "checkout session %s is not awaiting a delayed payment (status %s, payment_status %s)", sess.ID, sess.Status, sess.PaymentStatus)
		return
	}
	switch in.Outcome {
	case "succeeded":
		s.collect(sess, pay)
		s.emit("checkout.session.async_payment_succeeded", sess, nil)
	case "failed":
		pay.Status, pay.LastPaymentError = intentNeedsMethod, asyncFailure(pay.LatestCharge)
		s.emit("payment_intent.payment_failed", pay, nil)
		s.emit("checkout.session.async_payment_failed", sess, nil)
	default:
		controlError(w, http.StatusBadRequest, `outcome is "succeeded" or "failed", not %q`, in.Outcome)
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

// paymentByRef finds a payment by its pi_ or its ch_ id: one a checkout made, else one a
// paid invoice's payment intent names.
func (s *Server) paymentByRef(ref string) *Payment {
	intent := ref
	if strings.HasPrefix(ref, "ch_") {
		intent = "pi_" + strings.TrimPrefix(ref, "ch_")
	}
	for _, pay := range s.st.payments {
		if pay.ID == intent {
			return pay
		}
	}
	inv := s.invoiceByIntent(intent)
	if inv == nil {
		return nil
	}
	paidAt := cmp.Or(deref64(inv.StatusTransitions.PaidAt), inv.Created)
	pay := &Payment{
		ID: intent, Object: "payment_intent", Amount: inv.AmountPaid, AmountReceived: inv.AmountPaid, Created: paidAt,
		Currency: inv.Currency, Customer: &inv.Customer, LatestCharge: chargeIDOf(intent), Metadata: map[string]string{},
		Status: "succeeded", invoice: &inv.ID, fromInvoice: true,
	}
	if inv.method != nil {
		pay.PaymentMethod = ptr(inv.method.ID)
	}
	if inv.intentError != nil && deref(inv.Status) != "paid" {
		failure := *inv.intentError
		pay.Amount, pay.AmountReceived, pay.Created, pay.Status, pay.LastPaymentError = inv.AmountDue, 0, inv.Created, inv.intentStatus, &failure
	}
	return pay
}

func deref64(n *int64) int64 {
	if n == nil {
		return 0
	}
	return *n
}

// chargeOf is the charge of pay with its refunds and disputes so far.
func (s *Server) chargeOf(pay *Payment) *Charge {
	refunded := s.refundedOn(pay.ID)
	ch := &Charge{
		ID: pay.LatestCharge, Object: "charge", Amount: pay.Amount, AmountCaptured: pay.Amount, AmountRefunded: refunded,
		Created: pay.Created, Currency: pay.Currency, Customer: pay.Customer, Disputed: s.disputeOn(pay.ID) != nil,
		Invoice: pay.invoice, Metadata: pay.Metadata, Paid: true, PaymentIntent: pay.ID, Refunded: refunded >= pay.Amount, Status: "succeeded",
	}
	switch pay.Status {
	case intentProcessing:
		ch.AmountCaptured, ch.Paid, ch.Refunded, ch.Status = 0, false, false, "pending"
	case intentNeedsMethod, intentRequiresAction:
		ch.AmountCaptured, ch.Paid, ch.Refunded, ch.Status = 0, false, false, "failed"
	}
	return ch
}

// disputeOn is the newest dispute raised on the payment intent, or nil.
func (s *Server) disputeOn(intent string) *Dispute {
	for i := len(s.st.disputes) - 1; i >= 0; i-- {
		if s.st.disputes[i].PaymentIntent == intent {
			return s.st.disputes[i]
		}
	}
	return nil
}

// giveBack refunds amount of pay and fires refund.created; the charge's own refunded event
// follows when withCharge is set (a one-off payment, or any refund from the control API).
func (s *Server) giveBack(pay *Payment, amount int64, withCharge bool) *Refund {
	refund := &Refund{
		ID: s.st.id("re"), Object: "refund", Amount: amount, Charge: pay.LatestCharge, Created: s.now().Unix(),
		Currency: pay.Currency, PaymentIntent: pay.ID, Status: "succeeded", Invoice: pay.invoice,
	}
	s.st.refunds = append(s.st.refunds, refund)
	s.emit("refund.created", refund, nil)
	if withCharge {
		s.emit("charge.refunded", s.chargeOf(pay), nil)
	}
	return refund
}

func (s *Server) getSession(r *http.Request, _ params) (any, error) {
	sess := s.st.sessions[r.PathValue("id")]
	if sess == nil {
		return nil, noSuch("checkout.session", r.PathValue("id"))
	}
	return sess, nil
}

func (s *Server) getPaymentIntent(r *http.Request, p params) (any, error) {
	if pay := s.paymentByRef(r.PathValue("id")); pay != nil && strings.HasPrefix(r.PathValue("id"), "pi_") {
		return s.renderPayment(pay, p.expands("payment_method")), nil
	}
	return nil, noSuch("payment_intent", r.PathValue("id"))
}

func (s *Server) getCharge(r *http.Request, _ params) (any, error) {
	if pay := s.paymentByRef(r.PathValue("id")); pay != nil && strings.HasPrefix(r.PathValue("id"), "ch_") {
		return s.chargeOf(pay), nil
	}
	return nil, noSuch("charge", r.PathValue("id"))
}

// handleDispute raises a dispute on a charge ({"reason","amount","inquiry"}, all optional) and
// fires charge.dispute.created; an inquiry opens as warning_needs_response. One is open at a time.
func (s *Server) handleDispute(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Reason  string `json:"reason"`
		Amount  int64  `json:"amount"`
		Inquiry bool   `json:"inquiry"`
	}
	if !decode(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	pay := s.paymentByRef(r.PathValue("id"))
	if pay == nil {
		controlError(w, http.StatusNotFound, "no charge %s", r.PathValue("id"))
		return
	}
	if notCharged(pay) != nil {
		controlError(w, http.StatusBadRequest, "payment %s is %s: there is no successful charge to dispute", pay.ID, pay.Status)
		return
	}
	if open := s.disputeOn(pay.ID); open != nil && open.isOpen() {
		controlError(w, http.StatusBadRequest, "charge %s already has the open dispute %s", pay.LatestCharge, open.ID)
		return
	}
	if in.Amount == 0 {
		in.Amount = pay.Amount
	}
	if in.Amount < 1 || in.Amount > pay.Amount {
		controlError(w, http.StatusBadRequest, "a dispute is for 1 to %d, not %d", pay.Amount, in.Amount)
		return
	}
	now := s.now().Unix()
	dispute := &Dispute{
		ID: s.st.id("dp"), Object: "dispute", Amount: in.Amount, Charge: pay.LatestCharge, Created: now, Currency: pay.Currency,
		EvidenceDetails: map[string]any{"due_by": now + 7*86400, "has_evidence": false, "past_due": false, "submission_count": 0},
		Metadata:        map[string]string{}, PaymentIntent: pay.ID, Reason: cmp.Or(in.Reason, "general"), Status: disputeOpen,
	}
	if in.Inquiry {
		dispute.Status = inquiryOpen
	}
	s.st.disputes = append(s.st.disputes, dispute)
	s.emit("charge.dispute.created", dispute, nil)
	writeJSON(w, http.StatusOK, dispute)
}

// handleCloseDispute closes a dispute as {"status":"won"} or {"status":"lost"}, an inquiry as
// {"status":"warning_closed"}, and fires charge.dispute.closed.
func (s *Server) handleCloseDispute(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Status string `json:"status"`
	}
	if !decode(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.IndexFunc(s.st.disputes, func(d *Dispute) bool { return d.ID == r.PathValue("id") })
	if i < 0 {
		controlError(w, http.StatusNotFound, "no dispute %s", r.PathValue("id"))
		return
	}
	dispute := s.st.disputes[i]
	if !dispute.isOpen() {
		controlError(w, http.StatusBadRequest, "dispute %s is already %s", dispute.ID, dispute.Status)
		return
	}
	if dispute.Status == inquiryOpen && in.Status != "warning_closed" {
		controlError(w, http.StatusBadRequest, `an inquiry closes as "warning_closed", not %q`, in.Status)
		return
	}
	if dispute.Status == disputeOpen && in.Status != "won" && in.Status != "lost" {
		controlError(w, http.StatusBadRequest, `a dispute closes as "won" or "lost", not %q`, in.Status)
		return
	}
	dispute.Status = in.Status
	s.emit("charge.dispute.closed", dispute, nil)
	writeJSON(w, http.StatusOK, dispute)
}

// handleRefund refunds a charge ({"amount"} optional, the rest by default) and fires
// refund.created then charge.refunded.
func (s *Server) handleRefund(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Amount int64 `json:"amount"`
	}
	if !decode(w, r, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	pay := s.paymentByRef(r.PathValue("id"))
	if pay == nil {
		controlError(w, http.StatusNotFound, "no charge %s", r.PathValue("id"))
		return
	}
	if e := notCharged(pay); e != nil {
		writeJSON(w, e.status, e.body())
		return
	}
	given := params{}
	if in.Amount != 0 {
		given["amount"] = fmt.Sprint(in.Amount)
	}
	amount, err := refundAmount(given, pay.ID, pay.Amount-s.refundedOn(pay.ID))
	if err != nil {
		e := asAPIError(err)
		writeJSON(w, e.status, e.body())
		return
	}
	writeJSON(w, http.StatusOK, s.giveBack(pay, amount, true))
}

// listDisputes is Stripe's dispute list, narrowed by payment_intent or charge, newest first.
func (s *Server) listDisputes(_ *http.Request, p params) (any, error) {
	out := []*Dispute{}
	for _, d := range s.st.disputes {
		if (p.str("payment_intent") == "" || d.PaymentIntent == p.str("payment_intent")) &&
			(p.str("charge") == "" || d.Charge == p.str("charge")) {
			out = append(out, d)
		}
	}
	slices.SortFunc(out, func(a, b *Dispute) int {
		return cmp.Or(cmp.Compare(b.Created, a.Created), cmp.Compare(b.ID, a.ID))
	})
	return page(out, func(d *Dispute) string { return d.ID }, p, "/v1/disputes")
}

// handleDisputes lists every dispute raised, newest first.
func (s *Server) handleDisputes(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Dispute, 0, len(s.st.disputes))
	for _, d := range s.st.disputes {
		out = append(out, *d)
	}
	out = newestFirst(out, func(x Dispute) int64 { return x.Created }, func(x Dispute) string { return x.ID })
	writeJSON(w, http.StatusOK, map[string]any{"disputes": out})
}
