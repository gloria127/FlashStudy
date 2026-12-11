package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type savedAuthority struct {
	Cert []byte
	Key  []byte
}

type authority struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
}

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	value, err := rand.Int(rand.Reader, limit)
	if err == nil && value.Sign() == 0 {
		return big.NewInt(1), nil
	}
	return value, err
}

func parseAuthority(file savedAuthority) (*authority, error) {
	cert, err := x509.ParseCertificate(file.Cert)
	if err != nil {
		return nil, err
	}
	key, err := x509.ParseECPrivateKey(file.Key)
	if err != nil {
		return nil, err
	}
	public, ok := cert.PublicKey.(*ecdsa.PublicKey)
	if !ok || !key.PublicKey.Equal(public) || !cert.IsCA {
		return nil, errors.New("повреждён локальный сертификат установщика")
	}
	if time.Until(cert.NotAfter) < 24*time.Hour {
		return nil, errors.New("срок действия локального сертификата истёк")
	}
	return &authority{cert, key}, nil
}

func getAuthority(dir string) (*authority, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "local-authority.json")
	if existing, err := os.ReadFile(path); err == nil {
		var file savedAuthority
		if err = json.Unmarshal(existing, &file); err != nil {
			return nil, err
		}
		return parseAuthority(file)
	} else if !os.IsNotExist(err) {
		return nil, err
	}

	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := randomSerial()
	if err != nil {
		return nil, err
	}
	serialLabel := fmt.Sprintf("%032x", serial)[:8]
	now := time.Now()
	// These name constraints limit the private CA to IPv4 addresses on home
	// networks and the loopback address in validators that honor root constraints.
	var localRanges []*net.IPNet
	for _, rangeText := range []string{"127.0.0.1/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"} {
		_, ipRange, _ := net.ParseCIDR(rangeText)
		localRanges = append(localRanges, ipRange)
	}
	template := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "FlashStudy iPad " + strings.ToUpper(serialLabel)},
		NotBefore:    now.Add(-time.Hour), NotAfter: now.AddDate(5, 0, 0),
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		IsCA:     true, BasicConstraintsValid: true, MaxPathLenZero: true,
		PermittedDNSDomainsCritical: true, PermittedDNSDomains: []string{"localhost"},
		PermittedIPRanges: localRanges,
	}
	cert, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	rawKey, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, err
	}
	info := savedAuthority{cert, rawKey}
	payload, err := json.Marshal(info)
	if err != nil {
		return nil, err
	}
	temporary, err := os.CreateTemp(dir, "authority-*.part")
	if err != nil {
		return nil, err
	}
	defer os.Remove(temporary.Name())
	if _, err = temporary.Write(payload); err != nil {
		temporary.Close()
		return nil, err
	}
	if err = temporary.Close(); err != nil {
		return nil, err
	}
	if err = os.Rename(temporary.Name(), path); err != nil {
		return nil, err
	}
	return parseAuthority(info)
}

func (a *authority) fingerprint() string {
	digest := sha256.Sum256(a.cert.Raw)
	return strings.ToUpper(hex.EncodeToString(digest[:]))
}

func (a *authority) issue(ips []net.IP) (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	serial, err := randomSerial()
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	until := now.AddDate(0, 5, 0)
	if a.cert.NotAfter.Before(until) {
		until = a.cert.NotAfter
	}
	template := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: "FlashStudy iPad (local)"},
		NotBefore: now.Add(-time.Hour), NotAfter: until,
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IPAddresses: ips, DNSNames: []string{"localhost"},
	}
	cert, err := x509.CreateCertificate(rand.Reader, template, a.cert, &key.PublicKey, a.key)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{cert, a.cert.Raw}, PrivateKey: key}, nil
}
