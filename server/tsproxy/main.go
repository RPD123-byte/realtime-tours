// Dedicated Tailscale virtual node (`realtime-tours.<tailnet>.ts.net`) that terminates
// automatic Tailscale HTTPS/WSS and proxies to the local Bun server on 127.0.0.1:8787.
// Because it runs as its own tsnet node, the host Mac keeps its own Tailscale hostname.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"tailscale.com/tsnet"
)

func main() {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatalf("resolve home dir: %v", err)
	}
	hostname := flag.String("hostname", "realtime-tours", "Tailscale MagicDNS hostname for the virtual node")
	stateDir := flag.String("state-dir", filepath.Join(home, ".config", "realtime-tours", "tsnet"), "Persistent tsnet state directory")
	target := flag.String("target", "http://127.0.0.1:8787", "Local HTTP/WS server URL to proxy to")
	loginOnly := flag.Bool("login-only", false, "Authenticate/bring up the node, write its DNS name, and exit")
	flag.Parse()

	if err := os.MkdirAll(*stateDir, 0o700); err != nil {
		log.Fatalf("create state dir: %v", err)
	}
	targetURL, err := url.Parse(*target)
	if err != nil {
		log.Fatalf("invalid target URL %q: %v", *target, err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	srv := &tsnet.Server{
		Hostname: *hostname,
		Dir:      *stateDir,
		UserLogf: func(format string, args ...any) {
			fmt.Fprintf(os.Stderr, format+"\n", args...)
		},
	}
	defer srv.Close()

	st, err := srv.Up(ctx)
	if err != nil {
		log.Fatalf("tsnet up: %v", err)
	}

	dnsName := strings.TrimSuffix(st.Self.DNSName, ".")
	if dnsName == "" {
		log.Fatalf("tsnet node started without a MagicDNS name — enable MagicDNS and HTTPS Certificates at https://login.tailscale.com/admin/dns")
	}
	if len(st.CertDomains) == 0 {
		log.Fatalf("HTTPS Certificates are not enabled on your tailnet — enable them at https://login.tailscale.com/admin/dns")
	}
	dnsFile := filepath.Join(*stateDir, "dns-name")
	if err := os.WriteFile(dnsFile, []byte(dnsName+"\n"), 0o600); err != nil {
		log.Printf("warning: could not write %s: %v", dnsFile, err)
	}
	fmt.Printf("tsnet ready: https://%s (wss://%s/ws)\n", dnsName, dnsName)

	if *loginOnly {
		return
	}

	ln, err := srv.ListenTLS("tcp", ":443")
	if err != nil {
		log.Fatalf("listen TLS :443: %v", err)
	}
	defer ln.Close()

	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(targetURL)
			pr.SetXForwarded()
			pr.Out.Header.Set("X-Forwarded-Proto", "https")
			pr.Out.Header.Set("X-Forwarded-Host", dnsName)
		},
		FlushInterval: -1,
	}

	httpSrv := &http.Server{
		Handler:           proxy,
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutCtx)
	}()

	log.Printf("proxying https://%s -> %s", dnsName, targetURL)
	if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("serve: %v", err)
	}
}
