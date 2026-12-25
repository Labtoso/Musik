// streyn-net: Streyn's own Tailscale connection.
//
// The apps start it when the server cannot be reached directly and no Tailscale app on the
// device is connected. It joins the tailnet as a node of its own (userspace networking: no VPN
// profile, no admin rights, no tun device) and serves the Streyn server on a loopback address,
// so the app opens http://127.0.0.1:<port>/ and everything (page, songs, live updates) goes
// through Tailscale.
//
// Settings come from the environment:
//
//	STREYN_NET_DIR     folder for the node state (login is kept there)
//	STREYN_NET_TARGET  the server's address in the tailnet, e.g. http://100.101.102.103:8484
//	STREYN_NET_LISTEN  loopback address to serve on, e.g. 127.0.0.1:8486
//	STREYN_NET_NAME    device name in the tailnet, e.g. streyn-pixel-9
//	STREYN_NET_SECRET  random value per start; /.streyn-net/status echoes it, so the app knows it
//	                   talks to its own helper and not to another program on the same port
//	TS_AUTHKEY         one-time key, only needed for the first login
//
// It ends when its standard input closes (the app quit or was killed), so it never outlives
// the app. Exit code 3 means the node is not logged in (no key, or the key was refused).
//
// Only pages of the app itself may use it: requests from other websites (an Origin header that is
// not this address) and other host names (DNS rebinding) are turned away.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

const statusPath = "/.streyn-net/status"

// exitNeedsLogin tells the app to get a new key from the server.
const exitNeedsLogin = 3

func env(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func main() {
	log.SetFlags(log.LstdFlags)
	dir := env("STREYN_NET_DIR", "")
	target := env("STREYN_NET_TARGET", "")
	listen := env("STREYN_NET_LISTEN", "127.0.0.1:8486")
	name := env("STREYN_NET_NAME", "streyn-app")
	secret := os.Getenv("STREYN_NET_SECRET")
	authKey := os.Getenv("TS_AUTHKEY")
	// not passed on to the backend, which would read them by itself
	os.Unsetenv("TS_AUTHKEY")
	os.Unsetenv("STREYN_NET_SECRET")
	if dir == "" || target == "" {
		log.Fatal("STREYN_NET_DIR and STREYN_NET_TARGET are required")
	}
	tu, err := url.Parse(target)
	if err != nil || (tu.Scheme != "http" && tu.Scheme != "https") || tu.Host == "" {
		log.Fatalf("bad STREYN_NET_TARGET %q", target)
	}
	// only ever on this device
	if h, _, err := net.SplitHostPort(listen); err != nil || !net.ParseIP(h).IsLoopback() {
		log.Fatalf("STREYN_NET_LISTEN must be a loopback address, got %q", listen)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		log.Fatal(err)
	}

	// the app holds our standard input; when it goes away, so do we
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		log.Print("app gone, stopping")
		os.Exit(0)
	}()

	srv := &tsnet.Server{
		Dir:       dir,
		Hostname:  name,
		AuthKey:   authKey,
		Ephemeral: false,
		Logf:      func(string, ...any) {}, // the backend is very chatty
		UserLogf:  log.Printf,
	}
	defer srv.Close()

	var state atomic.Value
	state.Store("starting")

	ln, err := net.Listen("tcp", listen)
	if err != nil {
		log.Fatalf("listen %s: %v", listen, err)
	}

	tr := &http.Transport{
		DialContext:           srv.Dial,
		ForceAttemptHTTP2:     false,
		MaxIdleConns:          32,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 0, // songs stream for minutes
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(tu)
			r.Out.Host = tu.Host
			r.SetXForwarded()
		},
		Transport:     tr,
		FlushInterval: -1, // pass audio and live updates through at once
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if !errors.Is(err, context.Canceled) {
				log.Printf("proxy %s: %v", r.URL.Path, err)
			}
			http.Error(w, "Streyn server not reachable over Tailscale", http.StatusBadGateway)
		},
	}
	self := "http://" + listen
	mux := http.NewServeMux()
	mux.HandleFunc(statusPath, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{"state": state.Load(), "secret": secret})
	})
	mux.Handle("/", proxy)
	guard := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != listen {
			http.Error(w, "wrong host", http.StatusMisdirectedRequest)
			return
		}
		if o := r.Header.Get("Origin"); o != "" && o != self {
			http.Error(w, "not allowed", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
	hs := &http.Server{Handler: guard, ReadHeaderTimeout: 15 * time.Second}
	go func() {
		if err := hs.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	// first login without a key would print a login link: not wanted, the app asks the server instead
	lc, err := srv.LocalClient()
	if err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if err := waitRunning(ctx, lc, authKey != ""); err != nil {
		if errors.Is(err, errNeedsLogin) {
			state.Store("needs-login")
			log.Print("not logged in to Tailscale and no key given")
			time.Sleep(300 * time.Millisecond) // let the app read the state once
			os.Exit(exitNeedsLogin)
		}
		log.Fatalf("tailscale: %v", err)
	}
	cancel()
	state.Store("running")
	log.Printf("connected, serving %s on http://%s", target, listen)
	select {}
}

var errNeedsLogin = errors.New("needs login")

// refused tells a key Tailscale turned down from trouble on the way there.
func refused(msg string) bool {
	m := strings.ToLower(msg)
	for _, w := range []string{"invalid key", "key expired", "expired", "not valid", "auth key", "authkey", "tag", "unauthorized", "forbidden"} {
		if strings.Contains(m, w) {
			return true
		}
	}
	return false
}

func waitRunning(ctx context.Context, lc *local.Client, withKey bool) error {
	w, err := lc.WatchIPNBus(ctx, ipn.NotifyInitialState)
	if err != nil {
		return err
	}
	defer w.Close()
	for {
		n, err := w.Next()
		if err != nil {
			return err
		}
		if n.ErrMessage != nil {
			// with a key, only a refused key ends it (exit 3: the app asks for a new one); network
			// trouble on the way to Tailscale is waited out until the timeout
			if withKey {
				if refused(*n.ErrMessage) {
					log.Printf("login refused: %s", *n.ErrMessage)
					return errNeedsLogin
				}
				log.Printf("tailscale: %s (still trying)", *n.ErrMessage)
				continue
			}
			return fmt.Errorf("backend: %s", *n.ErrMessage)
		}
		if n.BrowseToURL != nil && *n.BrowseToURL != "" {
			return errNeedsLogin
		}
		if st := n.State; st != nil {
			switch *st {
			case ipn.Running:
				return nil
			case ipn.NeedsLogin:
				if !withKey {
					return errNeedsLogin
				}
			}
		}
	}
}
