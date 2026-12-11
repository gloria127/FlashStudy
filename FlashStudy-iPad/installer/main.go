package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"embed"
	"errors"
	"flag"
	"fmt"
	"html/template"
	"io"
	"io/fs"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed web/*
var contents embed.FS

//go:embed setup.html
var setupHTML string

const name = "FlashStudy для iPad"

type networkAddress struct {
	Name string
	IP   net.IP
	Net  *net.IPNet
}

func networkAddresses() []networkAddress {
	interfaces, _ := net.Interfaces()
	var result []networkAddress
	used := make(map[string]bool)
	for _, item := range interfaces {
		if item.Flags&net.FlagUp == 0 || item.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, _ := item.Addrs()
		for _, address := range addresses {
			ipRange, ok := address.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipRange.IP.To4()
			if ip == nil || !ip.IsPrivate() || used[ip.String()] {
				continue
			}
			used[ip.String()] = true
			result = append(result, networkAddress{item.Name, ip, ipRange})
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		priority := func(item networkAddress) int {
			name := strings.ToLower(item.Name)
			if strings.Contains(name, "wi-fi") || strings.Contains(name, "wireless") || strings.Contains(name, "беспровод") {
				return 0
			}
			if strings.Contains(name, "vethernet") || strings.Contains(name, "virtual") || strings.Contains(name, "vpn") {
				return 2
			}
			return 1
		}
		return priority(result[i]) < priority(result[j])
	})
	return result
}

type config struct {
	httpPort, httpsPort     int
	state                   string
	noBrowser, loopbackOnly bool
}

type installer struct {
	addr              []networkAddress
	keys              *authority
	code              string
	httpPort, tlsPort int
	shell             fs.FS
	stop              func()
	template          *template.Template
}

type setupView struct {
	Title, App, Fingerprint, Cert, Code string
	Local, BadLink, Stopped             bool
	Links                               []struct{ Name, URL string }
}

func split(address string) string {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return address
	}
	return host
}

func (s *installer) allowed(request *http.Request) bool {
	remote := net.ParseIP(split(request.RemoteAddr))
	if remote == nil {
		return false
	}
	host := split(request.Host)
	if remote.IsLoopback() && (host == "127.0.0.1" || host == "localhost") {
		return true
	}
	var ownHost, onLAN bool
	for _, item := range s.addr {
		ownHost = ownHost || host == item.IP.String()
		onLAN = onLAN || item.Net.Contains(remote)
	}
	return ownHost && (remote.IsLoopback() || remote.IsPrivate() && onLAN)
}

func (s *installer) panel(w http.ResponseWriter, view setupView) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	view.Title = name
	if err := s.template.Execute(w, view); err != nil {
		log.Print(err)
	}
}

func (s *installer) httpSetup(w http.ResponseWriter, r *http.Request) {
	if !s.allowed(r) {
		http.Error(w, "Установщик доступен только в домашней сети.", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	local := net.ParseIP(split(r.RemoteAddr)).IsLoopback()
	if r.Method == http.MethodPost && local && r.URL.Path == "/finish" {
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if r.ParseForm() != nil || r.PostForm.Get("code") != s.code {
			http.Error(w, "Сеанс установки изменился.", http.StatusForbidden)
			return
		}
		s.panel(w, setupView{Stopped: true})
		s.stop()
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if local && r.URL.Path == "/status" {
		io.WriteString(w, "FlashStudy iPad installer")
		return
	}
	if local && r.URL.Path == "/" {
		view := setupView{Local: true, Code: s.code, Cert: s.keys.cert.Subject.CommonName, Fingerprint: s.keys.fingerprint()}
		for _, a := range s.addr {
			link := fmt.Sprintf("http://%s:%d/start/%s", a.IP, s.httpPort, s.code)
			view.Links = append(view.Links, struct{ Name, URL string }{a.Name, link})
		}
		s.panel(w, view)
		return
	}
	if r.URL.Path == "/cert/"+s.code+"/FlashStudy-iPad.mobileconfig" {
		w.Header().Set("Content-Type", "application/x-apple-aspen-config")
		io.WriteString(w, s.keys.configurationProfile())
		return
	}
	if r.URL.Path == "/start/"+s.code {
		s.panel(w, setupView{
			App:  fmt.Sprintf("https://%s:%d/", split(r.Host), s.tlsPort),
			Cert: s.keys.cert.Subject.CommonName, Fingerprint: s.keys.fingerprint(),
			Code: s.code,
		})
		return
	}
	w.WriteHeader(http.StatusNotFound)
	s.panel(w, setupView{BadLink: true})
}

func (s *installer) app(w http.ResponseWriter, r *http.Request) {
	if !s.allowed(r) {
		http.Error(w, "Приложение доступно только в домашней сети.", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	path := strings.TrimPrefix(r.URL.Path, "/")
	if path == "" {
		path = "index.html"
	}
	content, err := fs.ReadFile(s.shell, path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(path, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	switch filepath.Ext(path) {
	case ".js":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	case ".html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case ".webmanifest":
		w.Header().Set("Content-Type", "application/manifest+json")
	case ".wasm":
		w.Header().Set("Content-Type", "application/wasm")
	}
	http.ServeContent(w, r, path, time.Time{}, strings.NewReader(string(content)))
}

func portOf(listener net.Listener) int {
	return listener.Addr().(*net.TCPAddr).Port
}

func anotherInstance(port int) bool {
	client := http.Client{Timeout: time.Second, Transport: &http.Transport{}}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/status", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	content, err := io.ReadAll(io.LimitReader(resp.Body, 100))
	return err == nil && resp.StatusCode == http.StatusOK && string(content) == "FlashStudy iPad installer"
}

func run(args config) error {
	bind := "0.0.0.0"
	if args.loopbackOnly {
		bind = "127.0.0.1"
	}
	plain, err := net.Listen("tcp4", fmt.Sprintf("%s:%d", bind, args.httpPort))
	if err != nil {
		if !args.noBrowser && anotherInstance(args.httpPort) {
			return openBrowser(fmt.Sprintf("http://127.0.0.1:%d/", args.httpPort))
		}
		return fmt.Errorf("не удалось открыть порт установщика %d: %w", args.httpPort, err)
	}
	defer plain.Close()
	secure, err := net.Listen("tcp4", fmt.Sprintf("%s:%d", bind, args.httpsPort))
	if err != nil {
		return fmt.Errorf("не удалось открыть HTTPS-порт %d: %w", args.httpsPort, err)
	}
	defer secure.Close()
	if args.state == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			dir = local
		}
		args.state = filepath.Join(dir, "FlashStudy-iPad-Installer")
	}
	keys, err := getAuthority(args.state)
	if err != nil {
		return fmt.Errorf("не удалось подготовить локальный сертификат: %w", err)
	}
	ips := []net.IP{net.IPv4(127, 0, 0, 1)}
	var addresses []networkAddress
	if !args.loopbackOnly {
		addresses = networkAddresses()
		for _, a := range addresses {
			ips = append(ips, a.IP)
		}
	}
	cert, err := keys.issue(ips)
	if err != nil {
		return err
	}
	view, err := template.New("setup").Parse(setupHTML)
	if err != nil {
		return err
	}
	files, err := fs.Sub(contents, "web")
	if err != nil {
		return err
	}
	code, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		return err
	}
	done := make(chan struct{})
	var once sync.Once
	s := &installer{
		addr: addresses, keys: keys, code: fmt.Sprintf("%08d", code),
		httpPort: portOf(plain), tlsPort: portOf(secure), shell: files, template: view,
		stop: func() { once.Do(func() { close(done) }) },
	}
	httpServer := &http.Server{Handler: http.HandlerFunc(s.httpSetup), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 20 * time.Second}
	tlsServer := &http.Server{Handler: http.HandlerFunc(s.app), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 20 * time.Second,
		TLSConfig: &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}}
	failed := make(chan error, 2)
	go func() { failed <- httpServer.Serve(plain) }()
	go func() { failed <- tlsServer.ServeTLS(secure, "", "") }()
	if !args.noBrowser {
		if err := openBrowser(fmt.Sprintf("http://127.0.0.1:%d/", s.httpPort)); err != nil {
			return err
		}
	}
	select {
	case err = <-failed:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-done:
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	_ = tlsServer.Shutdown(ctx)
	return nil
}

func main() {
	var args config
	flag.IntVar(&args.httpPort, "http-port", 17442, "порт страницы установки")
	flag.IntVar(&args.httpsPort, "https-port", 17443, "порт приложения HTTPS")
	flag.StringVar(&args.state, "state-dir", "", "папка локального сертификата")
	flag.BoolVar(&args.noBrowser, "no-browser", false, "не открывать окно браузера")
	flag.BoolVar(&args.loopbackOnly, "loopback-only", false, "проверка только на этом компьютере")
	flag.Parse()
	if err := run(args); err != nil {
		if args.noBrowser {
			fmt.Fprintln(os.Stderr, err)
		} else {
			showError(err.Error())
		}
		os.Exit(1)
	}
}
