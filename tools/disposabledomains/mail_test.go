package disposabledomains_test

import (
	"context"
	"errors"
	"net"
	"slices"
	"sync/atomic"
	"testing"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/langwatch/langwatch/tools/disposabledomains"
)

// dnsStub is a local resolver that answers every MX question with one rcode and these hosts.
type dnsStub struct {
	address string
	asked   atomic.Int32
}

func serveDNS(t *testing.T, rcode dnsmessage.RCode, hosts ...string) *dnsStub {
	t.Helper()
	conn, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	stub := &dnsStub{address: conn.LocalAddr().String()}
	go func() {
		buffer := make([]byte, 1500)
		for {
			n, from, err := conn.ReadFrom(buffer)
			if err != nil {
				return
			}
			stub.asked.Add(1)
			if reply := answer(buffer[:n], rcode, hosts); reply != nil {
				_, _ = conn.WriteTo(reply, from)
			}
		}
	}()
	return stub
}

func answer(query []byte, rcode dnsmessage.RCode, hosts []string) []byte {
	var parser dnsmessage.Parser
	header, err := parser.Start(query)
	if err != nil {
		return nil
	}
	question, err := parser.Question()
	if err != nil {
		return nil
	}
	builder := dnsmessage.NewBuilder(nil, dnsmessage.Header{
		ID: header.ID, Response: true, RecursionDesired: header.RecursionDesired, RecursionAvailable: true, RCode: rcode,
	})
	_ = builder.StartQuestions()
	_ = builder.Question(question)
	_ = builder.StartAnswers()
	for _, host := range hosts {
		_ = builder.MXResource(
			dnsmessage.ResourceHeader{Name: question.Name, Class: dnsmessage.ClassINET, TTL: 60},
			dnsmessage.MXResource{Pref: 10, MX: dnsmessage.MustNewName(host)},
		)
	}
	reply, err := builder.Finish()
	if err != nil {
		return nil
	}
	return reply
}

func TestPublicMailServersReturnsTheMailServersAResolverAnswers(t *testing.T) {
	stub := serveDNS(t, dnsmessage.RCodeSuccess, "aspmx.l.google.com.")
	hosts, err := disposabledomains.MailServersVia(t, stub.address)(context.Background(), "acme.example")
	if err != nil || !slices.Equal(hosts, []string{"aspmx.l.google.com."}) {
		t.Fatalf("got %v, %v; want the one mail server", hosts, err)
	}
}

func TestPublicMailServersTreatsADomainThatDoesNotExistOrHasNoMailAsNoMail(t *testing.T) {
	for name, stub := range map[string]*dnsStub{
		"NXDOMAIN":     serveDNS(t, dnsmessage.RCodeNameError),
		"empty answer": serveDNS(t, dnsmessage.RCodeSuccess),
	} {
		_, err := disposabledomains.MailServersVia(t, stub.address)(context.Background(), "gone.example")
		if !errors.Is(err, disposabledomains.ErrNoMail) {
			t.Errorf("%s: err %v, want ErrNoMail", name, err)
		}
	}
}

func TestPublicMailServersAsksTheNextResolverWhenOneFails(t *testing.T) {
	failing := serveDNS(t, dnsmessage.RCodeServerFailure)
	working := serveDNS(t, dnsmessage.RCodeSuccess, "mx.zoho.eu.")
	// "ok.example" has an even length, so the first of the two resolvers is asked first.
	hosts, err := disposabledomains.MailServersVia(t, failing.address, working.address)(context.Background(), "ok.example")
	if err != nil || !slices.Equal(hosts, []string{"mx.zoho.eu."}) {
		t.Fatalf("got %v, %v; want the working resolver's answer", hosts, err)
	}
	if failing.asked.Load() == 0 {
		t.Fatal("the failing resolver was never asked")
	}
}

func TestPublicMailServersReturnsTheErrorWhenEveryResolverFails(t *testing.T) {
	failing := serveDNS(t, dnsmessage.RCodeServerFailure)
	_, err := disposabledomains.MailServersVia(t, failing.address)(context.Background(), "ok.example")
	if err == nil || errors.Is(err, disposabledomains.ErrNoMail) {
		t.Fatalf("err %v, want a lookup failure that is not ErrNoMail", err)
	}
}
