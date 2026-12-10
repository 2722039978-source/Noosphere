package codelens

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/noosphere/backend/internal/ownedprocess"
)

type Adapter struct {
	cmdArgs        []string
	port           int
	process        *ownedprocess.Process
	proxy          *httputil.ReverseProxy
	done           chan struct{}
	waitErr        error // written before done closes
	ModifyResponse func(*http.Response) error
	TraceDirectory string
	token          string
}

// NewAdapter creates a CodeLens adapter with a resolved Python executable and
// optional interpreter arguments.
func NewAdapter(cmdArgs []string, scriptPath string, port int) *Adapter {
	return &Adapter{
		cmdArgs: append(cmdArgs, scriptPath),
		port:    port,
		token:   rand.Text(),
	}
}

func (a *Adapter) Start() (err error) {
	return a.StartContext(context.Background())
}

func (a *Adapter) StartContext(parent context.Context) (err error) {
	if len(a.cmdArgs) < 2 || a.cmdArgs[0] == "" {
		return fmt.Errorf("codelens Python command is empty")
	}
	if a.port != 0 {
		probe, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", a.port))
		if err != nil {
			return fmt.Errorf("codelens port %d is occupied: %w", a.port, err)
		}
		probe.Close()
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	cmd := exec.Command(a.cmdArgs[0], a.cmdArgs[1:]...)
	if script := a.cmdArgs[len(a.cmdArgs)-1]; filepath.IsAbs(script) {
		cmd.Dir = filepath.Dir(script)
	}
	cmd.Env = append(ownedprocess.BaseEnv(),
		fmt.Sprintf("NOOSPHERE_CODELENS_PORT=%d", a.port),
		"NOOSPHERE_CODELENS_TOKEN="+a.token, "NOOSPHERE_CODELENS_TRACE_DIR="+a.TraceDirectory,
		"PYTHONDONTWRITEBYTECODE=1", "PYTHONNOUSERSITE=1", "PYTHONUTF8=1", "PYTHONUNBUFFERED=1")
	cmd.Stderr = log.Writer()
	cmd.Stdout = log.Writer()
	reported := make(chan int, 1)
	drained := make(chan struct{})
	var writer *io.PipeWriter
	if a.port == 0 {
		stdout, pipe := io.Pipe()
		writer = pipe
		cmd.Stdout = writer
		go readWorkerOutput(stdout, reported, drained)
	} else {
		close(drained)
	}
	log.Printf("[codelens] starting Python worker: %v", a.cmdArgs)
	a.process, err = ownedprocess.Start(parent, cmd, nil)
	if err != nil {
		if writer != nil {
			_ = writer.Close()
		}
		return fmt.Errorf("start codelens: %w", err)
	}
	a.done = make(chan struct{})
	go func() {
		a.waitErr = a.process.Wait()
		if writer != nil {
			_ = writer.Close()
		}
		<-drained
		close(a.done)
	}()
	defer func() {
		if err != nil {
			a.Stop()
		}
	}()
	if a.port == 0 {
		select {
		case a.port = <-reported:
		case <-a.done:
			return fmt.Errorf("codelens Python worker exited before ready: %v", a.waitErr)
		case <-ctx.Done():
			return fmt.Errorf("waiting for CodeLens listener: %w", ctx.Err())
		}
	}
	client := newHealthClient()
	addr := fmt.Sprintf("http://127.0.0.1:%d/api/v1/health", a.port)
	for ctx.Err() == nil {
		select {
		case <-a.done:
			return fmt.Errorf("codelens Python worker exited before ready: %v", a.waitErr)
		default:
		}
		req, _ := http.NewRequestWithContext(ctx, "GET", addr, nil)
		req.Header.Set("Authorization", "Bearer "+a.token)
		resp, err := client.Do(req)
		if err == nil {
			resp.Body.Close()
		}
		if err == nil && resp.StatusCode == http.StatusOK {
			target, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", a.port))
			a.proxy = &httputil.ReverseProxy{
				Transport:      &http.Transport{DisableKeepAlives: true},
				ModifyResponse: a.ModifyResponse,
				Rewrite: func(pr *httputil.ProxyRequest) {
					pr.Out.URL.Scheme = target.Scheme
					pr.Out.URL.Host = target.Host
					pr.Out.URL.Path = strings.Replace(pr.In.URL.Path, "/api/v1/codelens", "/api/v1", 1)
					pr.Out.Host = target.Host
					pr.Out.Header.Set("Authorization", "Bearer "+a.token)
				},
			}
			log.Printf("[codelens] worker ready on :%d", a.port)
			return nil
		}
		select {
		case <-a.done:
			return fmt.Errorf("codelens Python worker exited before ready: %v", a.waitErr)
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}
	return fmt.Errorf("codelens worker not ready: %w", ctx.Err())
}

func readWorkerOutput(stdout io.ReadCloser, reported chan<- int, drained chan<- struct{}) {
	defer close(drained)
	defer stdout.Close()
	scanner := bufio.NewScanner(stdout)
	sent := false
	for scanner.Scan() {
		line := scanner.Text()
		if value, ok := strings.CutPrefix(line, "NOOSPHERE_CODELENS_READY "); ok && !sent {
			if port, err := strconv.ParseUint(value, 10, 16); err == nil && port > 0 {
				reported <- int(port)
				sent = true
				continue
			}
		}
		log.Printf("[codelens] %s", line)
	}
	if err := scanner.Err(); err != nil {
		log.Printf("[codelens] worker stdout: %v", err)
		_, _ = io.Copy(io.Discard, stdout)
	}
}

func newHealthClient() *http.Client {
	return &http.Client{
		Timeout:       500 * time.Millisecond,
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (a *Adapter) Stop() {
	if a.process != nil && a.done != nil {
		a.process.Stop()
		<-a.done
		log.Println("[codelens] worker stopped")
	}
}

func (a *Adapter) WaitForExit(ctx context.Context) error {
	if a.done == nil {
		return fmt.Errorf("CodeLens 源码服务尚未启动")
	}
	interval := time.NewTicker(5 * time.Second)
	defer interval.Stop()
	consecutiveFailures := 0
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-a.done:
			if a.waitErr != nil {
				return fmt.Errorf("CodeLens 源码服务已退出: %w", a.waitErr)
			}
			return fmt.Errorf("CodeLens 源码服务已退出")
		case <-interval.C:
			if a.Healthy() {
				consecutiveFailures = 0
			} else {
				consecutiveFailures++
				if consecutiveFailures == 3 {
					return fmt.Errorf("CodeLens 源码服务健康检查连续失败")
				}
			}
		}
	}
}

func (a *Adapter) Healthy() bool {
	if a.proxy == nil {
		return false
	}
	addr := fmt.Sprintf("http://127.0.0.1:%d/api/v1/health", a.port)
	req, _ := http.NewRequest("GET", addr, nil)
	req.Header.Set("Authorization", "Bearer "+a.token)
	resp, err := newHealthClient().Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == 200
}

func (a *Adapter) Proxy() http.Handler {
	return a.proxy
}

var ErrTraceIndexRequired = errors.New("请先更新项目索引")

type TraceLocation struct {
	Symbol     string `json:"symbol"`
	File       string `json:"file"`
	StartLine  int    `json:"start_line"`
	EndLine    int    `json:"end_line"`
	SourceHash string `json:"source_hash"`
}

type TraceRelation struct {
	Kind       string          `json:"kind"`
	Source     TraceLocation   `json:"source"`
	Target     *TraceLocation  `json:"target,omitempty"`
	Candidates []TraceLocation `json:"candidates,omitempty"`
	Status     string          `json:"status"`
	Reason     string          `json:"reason,omitempty"`
}

type TraceResult struct {
	Revision  string          `json:"revision"`
	Matches   []TraceLocation `json:"matches"`
	Relations []TraceRelation `json:"relations"`
	Warnings  []string        `json:"warnings"`
}

func (a *Adapter) Trace(ctx context.Context, root, query, revision string) (TraceResult, error) {
	var result TraceResult
	_, err := a.workerJSON(ctx, http.MethodPost, "trace", struct {
		Root     string `json:"project_path"`
		Query    string `json:"query"`
		Revision string `json:"revision"`
	}{root, query, revision}, &result)
	if err == nil && result.Revision != revision {
		return TraceResult{}, errors.New("源码追踪结果版本不匹配")
	}
	return result, err
}

// Analysis is the actual analyze/file protocol. The service does not attest a
// source hash or parse validity; consumers must bind controlled source bytes.
type Analysis struct {
	File      string            `json:"file"`
	Language  string            `json:"language"`
	Lines     int               `json:"lines"`
	Entities  []Entity          `json:"entities"`
	Imports   []json.RawMessage `json:"imports"`
	Calls     []json.RawMessage `json:"calls"`
	SizeBytes int               `json:"size_bytes"`
}
type Entity struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Line      int    `json:"line"`
	EndLine   int    `json:"end_line"`
	StartByte int    `json:"start_byte"`
	EndByte   int    `json:"end_byte"`
	Scope     string `json:"scope"`
}
type HealthEvidence struct {
	Status    string   `json:"status"`
	Service   string   `json:"service"`
	Version   string   `json:"version"`
	Parser    string   `json:"parser"`
	Languages []string `json:"languages"`
}

// workerJSON is deliberately independent of the indexing proxy and its
// ModifyResponse hook. It reuses only this Adapter's private worker lifecycle
// and bearer credential, with a bounded response and a cancellable timeout.
func (a *Adapter) workerJSON(ctx context.Context, method, path string, body any, out any) ([]byte, error) {
	if a.proxy == nil || a.done == nil {
		return nil, fmt.Errorf("CodeLens worker unavailable")
	}
	select {
	case <-a.done:
		return nil, fmt.Errorf("CodeLens worker exited")
	default:
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, fmt.Sprintf("http://127.0.0.1:%d/api/v1/%s", a.port, path), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+a.token)
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if path == "trace" && resp.StatusCode == http.StatusConflict {
			return nil, ErrTraceIndexRequired
		}
		return nil, fmt.Errorf("CodeLens %s HTTP %d", path, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (256<<10)+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > 256<<10 {
		return nil, fmt.Errorf("CodeLens response exceeds bound")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err = dec.Decode(out); err != nil {
		return nil, fmt.Errorf("CodeLens JSON: %w", err)
	}
	if err = dec.Decode(new(any)); err != io.EOF {
		return nil, fmt.Errorf("CodeLens trailing JSON")
	}
	return raw, nil
}
func (a *Adapter) AnalyzeFile(ctx context.Context, root, file string) (Analysis, []byte, error) {
	var result Analysis
	raw, err := a.workerJSON(ctx, http.MethodPost, "analyze/file", struct {
		Root string `json:"project_path"`
		File string `json:"file"`
	}{root, file}, &result)
	return result, raw, err
}
func (a *Adapter) HealthEvidence(ctx context.Context) (HealthEvidence, []byte, error) {
	var result HealthEvidence
	raw, err := a.workerJSON(ctx, http.MethodGet, "health", nil, &result)
	return result, raw, err
}
