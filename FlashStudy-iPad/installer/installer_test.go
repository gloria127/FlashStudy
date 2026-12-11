package main

import (
	"crypto/x509"
	"net"
	"net/http/httptest"
	"testing"
)

func TestLocalAuthority(t *testing.T) {
	dir := t.TempDir()
	first, err := getAuthority(dir)
	if err != nil {
		t.Fatal(err)
	}
	second, err := getAuthority(dir)
	if err != nil || second.fingerprint() != first.fingerprint() {
		t.Fatalf("local authority was not reused: %v", err)
	}

	local := net.ParseIP("192.168.10.7")
	issued, err := first.issue([]net.IP{local, net.ParseIP("127.0.0.1")})
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(issued.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(second.cert)
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: local.String()}); err != nil {
		t.Fatal(err)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: "192.168.10.8"}); err == nil {
		t.Fatal("certificate accepted a different IP address")
	}
}

func TestInstallerNetworkBounds(t *testing.T) {
	_, subnet, _ := net.ParseCIDR("192.168.10.7/24")
	launcher := installer{addr: []networkAddress{{Name: "Wi-Fi", IP: net.ParseIP("192.168.10.7"), Net: subnet}}}
	for _, test := range []struct {
		host, peer string
		want       bool
	}{
		{"127.0.0.1:17442", "127.0.0.1:8010", true},
		{"192.168.10.7:17443", "192.168.10.8:8011", true},
		{"192.168.10.7:17443", "192.168.3.8:8011", false},
		{"192.168.10.7:17443", "8.8.8.8:8011", false},
		{"evil.example:17442", "127.0.0.1:8012", false},
	} {
		request := httptest.NewRequest("GET", "http://"+test.host+"/", nil)
		request.RemoteAddr = test.peer
		if launcher.allowed(request) != test.want {
			t.Errorf("unexpected access from %s to %s", test.peer, test.host)
		}
	}
}
