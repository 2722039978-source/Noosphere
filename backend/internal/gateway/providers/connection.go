package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// UpstreamHTTPError keeps HTTP status separate from provider-specific error text.
// Diagnostics summarize the failure without returning the upstream text.
type UpstreamHTTPError struct {
	Status int
	Detail string
}

func (e *UpstreamHTTPError) Error() string { return fmt.Sprintf("upstream %d: %s", e.Status, e.Detail) }

// stream callers own their context and reset their idle deadline on content.
func streamingClient(base *http.Client) *http.Client {
	client := *base
	client.Timeout = 0
	return &client
}

func sendChatRequest(client *http.Client, req *http.Request) (*http.Response, error) {
	// Keep normal inference on the same endpoint validated by the connection
	// probe. Redirects could forward provider-specific headers and prompts.
	direct := *client
	direct.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// A local role may use a localhost spelling. Pin the dial to loopback
	// without changing its TLS server name or bypassing the GGUF lease.
	if req.Context().Value(beforeSendKey{}) != nil && strings.EqualFold(req.URL.Hostname(), "localhost") {
		transport := direct.Transport
		if transport == nil {
			transport = http.DefaultTransport
		}
		t, ok := transport.(*http.Transport)
		if !ok {
			return nil, fmt.Errorf("无法验证本地服务连接")
		}
		local := t.Clone()
		local.Proxy = nil
		local.DisableKeepAlives = true
		dial := local.DialContext
		if dial == nil {
			dial = (&net.Dialer{}).DialContext
		}
		local.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
			_, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			conn, err := dial(ctx, network, net.JoinHostPort("127.0.0.1", port))
			if err != nil && ctx.Err() == nil && port != "18789" {
				return dial(ctx, network, net.JoinHostPort("::1", port))
			}
			return conn, err
		}
		direct.Transport = local
	}
	if err := beginAttempt(req.Context()); err != nil {
		return nil, err
	}
	return direct.Do(req)
}

// RedactCredential removes echoed credentials and a partial credential at the
// end of a bounded response body. Call before truncating for display.
func RedactCredential(message, apiKey string) string {
	if apiKey == "" {
		return message
	}
	message = strings.ReplaceAll(message, apiKey, "[redacted]")
	for size := min(len(apiKey)-1, len(message)); size > 0; size-- {
		if strings.HasSuffix(message, apiKey[:size]) {
			return message[:len(message)-size] + "[redacted]"
		}
	}
	return message
}

// Ollama's compatibility API uses /v1, including when the user provided
// the address of the native API. Preserve explicitly configured proxy paths.
func OllamaCompatibilityBase(base string) string {
	base = strings.TrimRight(base, "/")
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		return base
	}
	if u.Path == "" {
		return base + "/v1"
	}
	if strings.HasSuffix(u.EscapedPath(), "/api") {
		return strings.TrimSuffix(base, "/api") + "/v1"
	}
	return base
}

func GeminiGenerateURL(base, model string) string {
	return strings.TrimRight(base, "/") + "/models/" + url.PathEscape(strings.TrimPrefix(model, "models/")) + ":generateContent"
}

const managedAddress = "127.0.0.1:18789"

func (p *OpenAIProvider) SetLibraryDirectory(directory string) { p.libraryDirectory = directory }

func managedHost(baseURL, model string) string {
	if !strings.HasPrefix(model, "gguf-") {
		return ""
	}
	endpoint, err := url.Parse(baseURL)
	if err != nil || endpoint.Port() != "18789" {
		return ""
	}
	host := strings.TrimSuffix(endpoint.Hostname(), ".")
	if strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback() {
		return host
	}
	return ""
}

// IsManagedGGUF identifies the reserved desktop engine endpoint and catalog alias.
func IsManagedGGUF(baseURL, model string) bool { return managedHost(baseURL, model) != "" }

// Pin the newly connected socket before the HTTP transport can send headers or user data.
// Read the current lease on each dial so a queued request cannot follow a model switch.
func (p *OpenAIProvider) completionClient(model string, needsVision bool) *http.Client {
	host := managedHost(p.baseURL, model)
	if host == "" {
		return p.client
	}
	transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		if !strings.EqualFold(host, "localhost") && !net.ParseIP(host).Equal(net.IPv4(127, 0, 0, 1)) {
			return nil, fmt.Errorf("此受管模型使用 127.0.0.1:18789，请核对连接地址")
		}
		if p.libraryDirectory == "" {
			return nil, fmt.Errorf("无法验证本地模型进程，请从本地模型中心启动")
		}
		lock, err := holdManagedRequest(p.libraryDirectory)
		if err != nil {
			return nil, fmt.Errorf("模型正在切换或已停止，请等待就绪后重试: %w", err)
		}
		conn, err := (&net.Dialer{}).DialContext(ctx, "tcp4", managedAddress)
		if err != nil {
			lock.Close()
			return nil, err
		}
		clientPort := conn.LocalAddr().(*net.TCPAddr).Port
		serverPort := conn.RemoteAddr().(*net.TCPAddr).Port
		if err := verifyModelListener(ctx, p.libraryDirectory, model, serverPort, clientPort, needsVision); err != nil {
			conn.Close()
			lock.Close()
			return nil, err
		}
		return &managedConn{Conn: conn, lock: lock}, nil
	}}
	return &http.Client{Transport: transport, Timeout: p.client.Timeout}
}

type managedConn struct {
	net.Conn
	lock *os.File
}

func (c *managedConn) Close() error {
	err := c.Conn.Close()
	_ = c.lock.Close()
	return err
}

func holdManagedRequest(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, "local-engines", "custom-requests.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = lockManagedRequest(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func verifyModelListener(ctx context.Context, dir, model string, serverPort, clientPort int, needsVision bool) error {
	denied := fmt.Errorf("此 GGUF 的受管进程已退出或已切换，请从本地模型中心重新启动")
	f, err := os.Open(filepath.Join(dir, "local-engines", "custom-listener.json"))
	if err != nil {
		return denied
	}
	defer f.Close()
	var owner struct {
		Desktop int    `json:"desktop_pid"`
		PID     uint32 `json:"pid"`
		Group   uint32 `json:"group_pid"`
		Model   string `json:"model"`
		Vision  bool   `json:"vision"`
	}
	if json.NewDecoder(io.LimitReader(f, 4096)).Decode(&owner) != nil || owner.Desktop != os.Getppid() || owner.PID == 0 || owner.Group == 0 || owner.Model != model {
		return denied
	}
	if needsVision && !owner.Vision {
		return fmt.Errorf("当前运行的模型未确认支持图像。请检查视觉投影器并重新加载，或移除图像附件")
	}
	// The kernel may complete connect before the server's accept installs a
	// descriptor. Pin that exact established peer, not a subsequent listener.
	probe, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	for {
		if managedPeerMatches(probe, owner.PID, serverPort, clientPort) && managedGroup(owner.PID) == owner.Group {
			return nil
		}
		select {
		case <-probe.Done():
			return denied
		case <-time.After(20 * time.Millisecond):
		}
	}
}
