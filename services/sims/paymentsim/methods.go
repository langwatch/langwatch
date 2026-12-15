package paymentsim

import (
	"fmt"
	"net/http"
)

// newCard saves a Visa 4242 on customer, expiring three years from the clock.
func (s *Server) newCard(customer string) *PaymentMethod {
	m := &PaymentMethod{
		ID: s.st.id("pm"), Object: "payment_method", Created: s.now().Unix(), Customer: ptr(customer),
		Card:     &Card{Brand: "visa", ExpMonth: 12, ExpYear: s.now().Year() + 3, Last4: "4242"},
		Metadata: map[string]string{}, Type: "card",
	}
	s.st.methods = append(s.st.methods, m)
	return m
}

func (s *Server) getPaymentMethod(r *http.Request, _ params) (any, error) {
	m := s.st.method(r.PathValue("id"))
	if m == nil {
		return nil, noSuch("payment_method", r.PathValue("id"))
	}
	return m, nil
}

// detachPaymentMethod frees a card from its customer; a second detach is refused as Stripe refuses it.
func (s *Server) detachPaymentMethod(r *http.Request, _ params) (any, error) {
	m := s.st.method(r.PathValue("id"))
	if m == nil {
		return nil, noSuch("payment_method", r.PathValue("id"))
	}
	if m.Customer == nil {
		return nil, &apiError{status: http.StatusBadRequest, errType: "invalid_request_error", message: "The payment method you provided is not attached to a customer so detachment is impossible."}
	}
	m.Customer = nil
	return m, nil
}

// usableMethod is the card id names for customer: it must exist and still belong to them.
func (s *Server) usableMethod(id, customer string) (*PaymentMethod, error) {
	m := s.st.method(id)
	if m == nil {
		return nil, noSuch("payment_method", id)
	}
	if deref(m.Customer) != customer {
		return nil, &apiError{
			status: http.StatusBadRequest, errType: "invalid_request_error", param: "payment_method",
			message: fmt.Sprintf("The PaymentMethod %s does not belong to the Customer %s.", id, customer),
		}
	}
	return m, nil
}

// handlePaymentMethods lists the cards saved on a customer, newest first.
func (s *Server) handlePaymentMethods(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []PaymentMethod{}
	for _, m := range s.st.methods {
		if m.Customer != nil {
			out = append(out, *m)
		}
	}
	out = newestFirst(out, func(m PaymentMethod) int64 { return m.Created }, func(m PaymentMethod) string { return m.ID })
	writeJSON(w, http.StatusOK, map[string]any{"payment_methods": out})
}
