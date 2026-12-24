//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/net/proxy"
	"golang.org/x/sys/unix"
)

const (
	defaultStateDir    = "/var/lib/tailscale"
	defaultStateFile   = "/var/lib/tailscale/tailscaled.state"
	defaultSocketPath  = "/var/run/tailscale/tailscaled.sock"
	defaultHTTPProxy   = "127.0.0.1:1055"
	defaultSOCKS5Proxy = "127.0.0.1:1056"
	pathB1Mark         = 0x52
	pathB1Table        = "52"
	pathB1TunName      = "tailscale1"
)

type KernelCapabilities struct {
	KernelRelease     string `json:"kernelRelease"`
	Arch              string `json:"arch"`
	HasDevNetTun      bool   `json:"hasDevNetTun"`
	HasIPRule         bool   `json:"hasIpRule"`
	HasNetNS          bool   `json:"hasNetNs"`
	HasAFVsock        bool   `json:"hasAfVsock"`
	TailscaledVersion string `json:"tailscaledVersion"`
	OuterIPs          string `json:"outerIps"`
	DNSOk             bool   `json:"dnsOk"`
	RecommendedPath   string `json:"recommendedPath"`
	Notes             string `json:"notes,omitempty"`
}

type InnerStartParams struct {
	Strategy   string `json:"strategy"` // "auto" | "path-a-http" | "path-a-socks5" | "path-b1-tun" | "path-b2-netns"
	AuthKey    string `json:"authKey,omitempty"`
	ControlURL string `json:"controlUrl,omitempty"`
	Hostname   string `json:"hostname,omitempty"`
	StateB64   string `json:"stateB64,omitempty"`
	CACertPEM  string `json:"caCertPem,omitempty"`
}

type InnerStatus struct {
	Strategy      string   `json:"strategy"`
	BackendState  string   `json:"backendState"`
	AuthURL       string   `json:"authUrl,omitempty"`
	SelfIPs       []string `json:"selfIps,omitempty"`
	HostName      string   `json:"hostName,omitempty"`
	TailnetName   string   `json:"tailnetName,omitempty"`
	PeerCount     int      `json:"peerCount"`
	Quad100Ok     bool     `json:"quad100Ok"`
	Quad100Status int      `json:"quad100Status,omitempty"`
	Quad100Error  string   `json:"quad100Error,omitempty"`
	LastError     string   `json:"lastError,omitempty"`
	StateB64      string   `json:"stateB64,omitempty"`
}

type ControlRequest struct {
	ID     string          `json:"id"`
	Op     string          `json:"op"`
	Params json.RawMessage `json:"params,omitempty"`
}

type ControlResponse struct {
	ID    string `json:"id,omitempty"`
	Op    string `json:"op"`
	Ok    bool   `json:"ok"`
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

type TailscaledSupervisor struct {
	mu           sync.Mutex
	cmd          *exec.Cmd
	upCancel     context.CancelFunc
	strategy     string
	httpClient   *http.Client
	lastAuthURL  string
	lastError    string
	lastStateRaw []byte
	peerCache    map[string]string
	peerCacheAt  time.Time
}

func NewTailscaledSupervisor() *TailscaledSupervisor {
	return &TailscaledSupervisor{
		strategy:   "path-a-http",
		httpClient: &http.Client{Timeout: 0},
	}
}

func (ts *TailscaledSupervisor) HTTPClient() *http.Client {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if ts.httpClient != nil {
		return ts.httpClient
	}
	return http.DefaultClient
}

// PeerAPIURL resolves an IPv4 PeerAPI origin (http://100.x.y.z:<port>) for a tailnet machine.
// Used as a transparent fallback when Tailscale's compositedav hits the Headscale/IPv6-less
// empty-scheme 502 quirk.
func (ts *TailscaledSupervisor) PeerAPIURL(machine string) string {
	key := strings.ToLower(strings.TrimSpace(machine))
	if key == "" {
		return ""
	}
	ts.mu.Lock()
	if ts.peerCache != nil && time.Since(ts.peerCacheAt) < 10*time.Second {
		if u, ok := ts.peerCache[key]; ok {
			ts.mu.Unlock()
			return u
		}
	}
	ts.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "tailscale", "--socket="+defaultSocketPath, "status", "--json").Output()
	if err != nil {
		return ""
	}
	var raw struct {
		Peer map[string]struct {
			HostName   string   `json:"HostName"`
			DNSName    string   `json:"DNSName"`
			PeerAPIURL []string `json:"PeerAPIURL"`
		} `json:"Peer"`
	}
	if err := json.Unmarshal(out, &raw); err != nil {
		return ""
	}
	cache := make(map[string]string, len(raw.Peer)*2)
	for _, p := range raw.Peer {
		var ipv4URL string
		for _, candidate := range p.PeerAPIURL {
			if strings.HasPrefix(candidate, "http://100.") {
				ipv4URL = strings.TrimRight(candidate, "/")
				break
			}
		}
		if ipv4URL == "" {
			continue
		}
		if p.HostName != "" {
			cache[strings.ToLower(p.HostName)] = ipv4URL
		}
		if p.DNSName != "" {
			firstLabel := strings.Split(strings.TrimSuffix(p.DNSName, "."), ".")[0]
			if firstLabel != "" {
				cache[strings.ToLower(firstLabel)] = ipv4URL
			}
		}
	}
	ts.mu.Lock()
	ts.peerCache = cache
	ts.peerCacheAt = time.Now()
	ts.mu.Unlock()
	return cache[key]
}

func ProbeCapabilities() KernelCapabilities {
	var caps KernelCapabilities
	if out, err := exec.Command("uname", "-r").Output(); err == nil {
		caps.KernelRelease = strings.TrimSpace(string(out))
	}
	if out, err := exec.Command("uname", "-m").Output(); err == nil {
		caps.Arch = strings.TrimSpace(string(out))
	}
	if st, err := os.Stat("/dev/net/tun"); err == nil && !st.IsDir() {
		caps.HasDevNetTun = true
	}
	if err := exec.Command("ip", "rule", "show").Run(); err == nil {
		caps.HasIPRule = true
	}
	if err := exec.Command("unshare", "-n", "true").Run(); err == nil {
		caps.HasNetNS = true
	}
	if fd, err := unix.Socket(unix.AF_VSOCK, unix.SOCK_STREAM, 0); err == nil {
		caps.HasAFVsock = true
		_ = unix.Close(fd)
	}
	if out, err := exec.Command("tailscaled", "--version").Output(); err == nil {
		lines := strings.Split(strings.TrimSpace(string(out)), "\n")
		if len(lines) > 0 {
			caps.TailscaledVersion = strings.TrimSpace(lines[0])
		}
	}
	if out, err := exec.Command("ip", "-4", "-o", "addr", "show").Output(); err == nil {
		caps.OuterIPs = strings.TrimSpace(string(out))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := net.DefaultResolver.LookupHost(ctx, "controlplane.tailscale.com"); err == nil {
		caps.DNSOk = true
	}
	caps.RecommendedPath = "path-b1-tun"
	return caps
}

func (ts *TailscaledSupervisor) buildHTTPClient(strategy string) (*http.Client, error) {
	switch strategy {
	case "path-a-http", "auto", "":
		proxyURL, err := url.Parse("http://" + defaultHTTPProxy)
		if err != nil {
			return nil, err
		}
		tr := &http.Transport{
			Proxy: http.ProxyURL(proxyURL),
			DialContext: (&net.Dialer{
				Timeout:   15 * time.Second,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			MaxIdleConns:          32,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			DisableCompression:    true,
		}
		return &http.Client{Transport: tr}, nil

	case "path-a-socks5":
		dialer, err := proxy.SOCKS5("tcp", defaultSOCKS5Proxy, nil, proxy.Direct)
		if err != nil {
			return nil, err
		}
		contextDialer, ok := dialer.(proxy.ContextDialer)
		if !ok {
			return nil, fmt.Errorf("socks5 dialer does not support ContextDialer")
		}
		tr := &http.Transport{
			DialContext:           contextDialer.DialContext,
			MaxIdleConns:          32,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			DisableCompression:    true,
		}
		return &http.Client{Transport: tr}, nil

	case "path-b1-tun":
		d := &net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
			Control: func(_, _ string, c syscall.RawConn) error {
				var sockErr error
				err := c.Control(func(fd uintptr) {
					if e := unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_MARK, pathB1Mark); e != nil {
						sockErr = e
						return
					}
					_ = unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, pathB1TunName)
				})
				if err != nil {
					return err
				}
				return sockErr
			},
		}
		tr := &http.Transport{
			DialContext:           d.DialContext,
			DisableKeepAlives:     true,
			ResponseHeaderTimeout: 45 * time.Second,
			DisableCompression:    true,
		}
		return &http.Client{Transport: tr}, nil

	default:
		return nil, fmt.Errorf("unsupported strategy: %s", strategy)
	}
}

func (ts *TailscaledSupervisor) Start(params InnerStartParams, emit func(ControlResponse)) (InnerStatus, error) {
	ts.Stop()

	strategy := params.Strategy
	if strategy == "" || strategy == "auto" {
		strategy = "path-b1-tun"
	}

	if err := os.MkdirAll(defaultStateDir, 0o700); err != nil {
		return InnerStatus{}, err
	}
	if err := os.MkdirAll(filepath.Dir(defaultSocketPath), 0o755); err != nil {
		return InnerStatus{}, err
	}

	if params.StateB64 != "" {
		raw, err := base64.StdEncoding.DecodeString(params.StateB64)
		if err != nil {
			return InnerStatus{}, fmt.Errorf("invalid stateB64: %w", err)
		}
		if err := os.WriteFile(defaultStateFile, raw, 0o600); err != nil {
			return InnerStatus{}, err
		}
	}

	client, err := ts.buildHTTPClient(strategy)
	if err != nil {
		return InnerStatus{}, err
	}

	args := []string{
		"--state=" + defaultStateFile,
		"--socket=" + defaultSocketPath,
	}
	switch strategy {
	case "path-a-http", "path-a-socks5":
		args = append(args,
			"--tun=userspace-networking",
			"--outbound-http-proxy-listen="+defaultHTTPProxy,
			"--socks5-server="+defaultSOCKS5Proxy,
		)
	case "path-b1-tun":
		args = append(args, "--tun="+pathB1TunName)
	default:
		return InnerStatus{}, fmt.Errorf("strategy %s requires external netns setup", strategy)
	}

	cmd := exec.Command("tailscaled", args...)
	if params.CACertPEM != "" {
		caFile := filepath.Join(defaultStateDir, "test-ca.crt")
		if err := os.WriteFile(caFile, []byte(params.CACertPEM), 0o600); err == nil {
			cmd.Env = append(os.Environ(), "SSL_CERT_FILE="+caFile)
		}
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf
	cmd.Stdout = &stderrBuf
	if err := cmd.Start(); err != nil {
		return InnerStatus{}, fmt.Errorf("failed to launch tailscaled: %w", err)
	}

	ts.mu.Lock()
	ts.cmd = cmd
	ts.strategy = strategy
	ts.httpClient = client
	ts.lastAuthURL = ""
	ts.lastError = ""
	ts.mu.Unlock()

	// Wait briefly for local API socket.
	socketReady := false
	for i := 0; i < 60; i++ {
		if _, err := os.Stat(defaultSocketPath); err == nil {
			socketReady = true
			break
		}
		if cmd.ProcessState != nil {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if !socketReady {
		ts.Stop()
		return InnerStatus{}, fmt.Errorf("tailscaled socket did not appear: %s", stderrBuf.String())
	}

	if strategy == "path-b1-tun" {
		_ = exec.Command("ip", "rule", "del", "fwmark", fmt.Sprintf("0x%x", pathB1Mark), "table", pathB1Table).Run()
		_ = exec.Command("ip", "route", "replace", "100.100.100.100/32", "dev", pathB1TunName, "table", pathB1Table).Run()
		_ = exec.Command("ip", "rule", "add", "fwmark", fmt.Sprintf("0x%x", pathB1Mark), "table", pathB1Table).Run()
	}

	upArgs := []string{
		"--socket=" + defaultSocketPath,
		"up",
		"--accept-routes=false",
		"--accept-dns=false",
	}
	if params.ControlURL != "" {
		upArgs = append(upArgs, "--login-server="+params.ControlURL)
	}
	if params.Hostname != "" {
		upArgs = append(upArgs, "--hostname="+params.Hostname)
	}
	if params.AuthKey != "" {
		upArgs = append(upArgs, "--auth-key="+params.AuthKey)
	} else {
		upArgs = append(upArgs, "--timeout=5s")
	}

	upCtx, upCancel := context.WithCancel(context.Background())
	ts.mu.Lock()
	ts.upCancel = upCancel
	ts.mu.Unlock()

	go func() {
		upCmd := exec.CommandContext(upCtx, "tailscale", upArgs...)
		var out bytes.Buffer
		upCmd.Stdout = &out
		upCmd.Stderr = &out
		err := upCmd.Run()
		combined := out.String()
		for _, line := range strings.Split(combined, "\n") {
			trimmed := strings.TrimSpace(line)
			if strings.Contains(trimmed, "https://") || strings.Contains(trimmed, "http://") {
				for _, tok := range strings.Fields(trimmed) {
					if strings.HasPrefix(tok, "https://") || strings.HasPrefix(tok, "http://") {
						ts.mu.Lock()
						ts.lastAuthURL = tok
						ts.mu.Unlock()
					}
				}
			}
		}
		if err != nil && upCtx.Err() == nil && params.AuthKey != "" {
			ts.mu.Lock()
			ts.lastError = strings.TrimSpace(combined)
			ts.mu.Unlock()
		}
		if emit != nil {
			emit(ControlResponse{
				Op:   "CTRL_INNER_STATUS",
				Ok:   true,
				Data: ts.Status(false),
			})
		}
	}()

	time.Sleep(400 * time.Millisecond)
	return ts.Status(false), nil
}

func (ts *TailscaledSupervisor) Status(includeState bool) InnerStatus {
	ts.mu.Lock()
	strategy := ts.strategy
	authURL := ts.lastAuthURL
	lastErr := ts.lastError
	client := ts.httpClient
	ts.mu.Unlock()

	st := InnerStatus{
		Strategy:     strategy,
		BackendState: "Stopped",
		AuthURL:      authURL,
		LastError:    lastErr,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "tailscale", "--socket="+defaultSocketPath, "status", "--json").Output()
	if err != nil {
		if st.LastError == "" {
			st.LastError = err.Error()
		}
		return st
	}

	var raw struct {
		BackendState string   `json:"BackendState"`
		AuthURL      string   `json:"AuthURL"`
		TailscaleIPs []string `json:"TailscaleIPs"`
		Self         struct {
			HostName string `json:"HostName"`
			DNSName  string `json:"DNSName"`
		} `json:"Self"`
		CurrentTailnet struct {
			Name string `json:"Name"`
		} `json:"CurrentTailnet"`
		Peer map[string]json.RawMessage `json:"Peer"`
	}
	if err := json.Unmarshal(out, &raw); err == nil {
		st.BackendState = raw.BackendState
		if raw.AuthURL != "" {
			st.AuthURL = raw.AuthURL
		}
		st.SelfIPs = raw.TailscaleIPs
		st.HostName = raw.Self.HostName
		st.TailnetName = raw.CurrentTailnet.Name
		st.PeerCount = len(raw.Peer)
	}

	if st.BackendState == "Running" && client != nil {
		probeCtx, probeCancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer probeCancel()
		req, err := http.NewRequestWithContext(probeCtx, "PROPFIND", DefaultQuad100Base+"/", nil)
		if err == nil {
			req.Header.Set("Depth", "1")
			resp, err := client.Do(req)
			if err != nil {
				st.Quad100Error = err.Error()
			} else {
				_ = resp.Body.Close()
				st.Quad100Status = resp.StatusCode
				st.Quad100Ok = resp.StatusCode == 200 || resp.StatusCode == 207
			}
		}
	}

	if includeState {
		if b64, err := ts.ExportStateB64(); err == nil {
			st.StateB64 = b64
		}
	}
	return st
}

func (ts *TailscaledSupervisor) ExportStateB64() (string, error) {
	b, err := os.ReadFile(defaultStateFile)
	if err != nil {
		return "", err
	}
	ts.mu.Lock()
	ts.lastStateRaw = b
	ts.mu.Unlock()
	return base64.StdEncoding.EncodeToString(b), nil
}

func (ts *TailscaledSupervisor) LogoutAndWipe() error {
	_ = exec.Command("tailscale", "--socket="+defaultSocketPath, "logout").Run()
	ts.Stop()
	_ = os.Remove(defaultStateFile)
	_ = os.RemoveAll(defaultStateDir)
	ts.mu.Lock()
	ts.lastAuthURL = ""
	ts.lastError = ""
	ts.lastStateRaw = nil
	ts.mu.Unlock()
	return nil
}

func (ts *TailscaledSupervisor) Stop() {
	ts.mu.Lock()
	upCancel := ts.upCancel
	ts.upCancel = nil
	cmd := ts.cmd
	ts.cmd = nil
	ts.mu.Unlock()

	if upCancel != nil {
		upCancel()
	}
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		done := make(chan struct{})
		go func() {
			_ = cmd.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
	}
	_ = os.Remove(defaultSocketPath)
}
