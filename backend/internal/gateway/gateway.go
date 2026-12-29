package gateway

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"github.com/noosphere/backend/internal/errors"
	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/workspaces"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/noosphere/backend/internal/gateway/secure"
	"gopkg.in/yaml.v3"
)

type ReportedFeatures struct {
	Vision    string `json:"vision,omitempty" yaml:"vision,omitempty"`
	Tools     string `json:"tools,omitempty" yaml:"tools,omitempty"`
	Reasoning string `json:"reasoning,omitempty" yaml:"reasoning,omitempty"`
}
type ModelMetadata struct {
	Features      ReportedFeatures `json:"features,omitempty" yaml:"features,omitempty"`
	Vendor        string           `json:"vendor,omitempty" yaml:"vendor,omitempty"`
	Family        string           `json:"family,omitempty" yaml:"family,omitempty"`
	Architecture  string           `json:"architecture,omitempty" yaml:"architecture,omitempty"`
	ParameterSize string           `json:"parameter_size,omitempty" yaml:"parameter_size,omitempty"`
	Quantization  string           `json:"quantization,omitempty" yaml:"quantization,omitempty"`
	ContextLength int              `json:"context_length,omitempty" yaml:"context_length,omitempty"`
	Source        string           `json:"source,omitempty" yaml:"source,omitempty"`
}

// ProtocolOptions applies to one deployment. Missing declarations mean unknown.
type ProtocolOptions struct {
	Vision           *bool    `json:"vision,omitempty" yaml:"vision,omitempty"`
	Tools            *bool    `json:"tools,omitempty" yaml:"tools,omitempty"`
	Streaming        *bool    `json:"streaming,omitempty" yaml:"streaming,omitempty"`
	Reasoning        *bool    `json:"reasoning,omitempty" yaml:"reasoning,omitempty"`
	StructuredOutput *bool    `json:"structured_output,omitempty" yaml:"structured_output,omitempty"`
	TopP             *float64 `json:"top_p,omitempty" yaml:"top_p,omitempty"`
}

func validProtocolSettings(temp *float64, opts *ProtocolOptions, tokenField, transport *string) bool {
	if temp != nil && (*temp < 0 || *temp > 2) {
		return false
	}
	if opts != nil && opts.TopP != nil && (*opts.TopP < 0 || *opts.TopP > 1) {
		return false
	}
	if tokenField != nil && *tokenField != "" && *tokenField != "max_tokens" && *tokenField != "max_completion_tokens" {
		return false
	}
	return transport == nil || *transport == "" || *transport == "chat" || *transport == "responses"
}

type ModelConfig struct {
	ProtocolOptions     ProtocolOptions `json:"protocol_options" yaml:"protocol_options,omitempty"`
	ID                  string          `json:"id" yaml:"id"`
	Name                string          `json:"name" yaml:"name"`
	Provider            string          `json:"provider" yaml:"type"`
	BaseURL             string          `json:"base_url" yaml:"base_url"`
	APIKey              string          `json:"-" yaml:"-"`
	ModelName           string          `json:"model_name" yaml:"model"`
	Vendor              string          `json:"vendor,omitempty" yaml:"vendor,omitempty"`
	ModelFamily         string          `json:"model_family,omitempty" yaml:"model_family,omitempty"`
	Deployment          string          `json:"deployment,omitempty" yaml:"deployment,omitempty"`
	ContextLength       int             `json:"context_length,omitempty" yaml:"context_length,omitempty"`
	Metadata            *ModelMetadata  `json:"metadata,omitempty" yaml:"metadata,omitempty"`
	Enabled             bool            `json:"enabled" yaml:"enabled"`
	IsDefault           bool            `json:"is_default" yaml:"is_default"`
	Temperature         *float64        `json:"temperature,omitempty" yaml:"temperature,omitempty"`
	MaxTokens           int             `json:"max_tokens,omitempty" yaml:"max_tokens,omitempty"`
	MaxTokensField      string          `json:"max_tokens_field,omitempty" yaml:"max_tokens_field,omitempty"`
	SupportsTemperature *bool           `json:"supports_temperature,omitempty" yaml:"supports_temperature,omitempty"`
	ToolTransport       string          `json:"tool_transport,omitempty" yaml:"tool_transport,omitempty"`

	Credential       *CredentialStatus `json:"credential,omitempty" yaml:"-"`
	storedCredential string
}

func (m ModelConfig) TemperatureEnabled() bool {
	return m.SupportsTemperature == nil || *m.SupportsTemperature
}

func (m ModelConfig) chatOptions(temp float64, maxTokens int, system string) providers.ChatOptions {
	if m.Temperature != nil {
		temp = *m.Temperature
	}
	return providers.ChatOptions{Temperature: temp, ExplicitTemperature: m.Temperature != nil, SystemPrompt: system, MaxTokens: maxTokens,
		MaxTokensField: m.MaxTokensKey(), OmitTemperature: !m.TemperatureEnabled(), TemperatureSupportDeclared: m.SupportsTemperature != nil, ToolTransport: m.ToolTransport, TopP: m.ProtocolOptions.TopP, Reasoning: m.ProtocolOptions.Reasoning}
}

func (m ModelConfig) requestOptions(temp *float64, maxTokens int, system string) providers.ChatOptions {
	value := 0.1
	if temp != nil {
		value = *temp
	}
	opts := m.chatOptions(value, maxTokens, system)
	opts.ExplicitTemperature = opts.ExplicitTemperature || temp != nil
	return opts
}

func (m ModelConfig) OutputTokens(requested int) int {
	if m.MaxTokens > 0 {
		requested = m.MaxTokens
	}
	if requested <= 0 {
		if m.ContextLength > 0 {
			// Leave room for the prompt on small, explicitly sized models.
			return min(providers.DefaultOutputTokens, max(1, m.ContextLength/2))
		}
		return providers.DefaultOutputTokens
	}
	return min(requested, providers.MaxOutputTokens)
}

func (m ModelConfig) MaxTokensKey() string { return strings.TrimSpace(m.MaxTokensField) }

type GatewayConfig struct {
	DefaultModel string        `yaml:"default_model"`
	Models       []ModelConfig `yaml:"providers"`
}

type CallLog struct {
	ID              string  `json:"id"`
	ModelID         string  `json:"model_id"`
	Provider        string  `json:"provider"`
	Project         string  `json:"project"`
	RequestPreview  string  `json:"request_preview"`
	ResponsePreview string  `json:"response_preview"`
	TokensIn        int     `json:"tokens_in"`
	TokensOut       int     `json:"tokens_out"`
	UsageKnown      bool    `json:"usage_known"`
	Attempts        int     `json:"attempts"`
	ReportedModel   string  `json:"reported_model,omitempty"`
	LatencyMs       float64 `json:"latency_ms"`
	Status          string  `json:"status"`
	Error           string  `json:"error,omitempty"`
	Timestamp       string  `json:"timestamp"`
}

type Gateway struct {
	admission        inferenceAdmission
	roles            roleAdmission
	workspaceManager *workspaces.Manager
	mu               sync.RWMutex
	providerMu       sync.Mutex
	sem              chan struct{}
	configPath       string
	config           *GatewayConfig
	encKey           []byte
	secretStore      secure.SecretStore
	logs             []CallLog
	stats            map[string]*ModelStats
	providers        map[string]providers.LLMProvider
}

type ModelStats struct {
	Calls  int `json:"calls"`
	Tokens int `json:"tokens"`
}

func New(configPath string) *Gateway {
	return NewWithSecretStore(configPath, secure.SystemStore())
}

// NewWithSecretStore binds the gateway to an explicit credential store.
// Desktop and server entry points use New and the operating system store.
func NewWithSecretStore(configPath string, store secure.SecretStore) *Gateway {
	g := &Gateway{
		configPath:  configPath,
		secretStore: store,
		sem:         make(chan struct{}, 10),
		providers:   make(map[string]providers.LLMProvider),
		logs:        make([]CallLog, 0),
		stats:       make(map[string]*ModelStats),
	}
	g.loadConfig()
	return g
}

func (g *Gateway) loadConfig() {
	g.mu.Lock()
	defer g.mu.Unlock()
	data, err := os.ReadFile(g.configPath)
	if err != nil {
		log.Printf("[gateway] config read error: %v (using empty)", err)
		g.config = &GatewayConfig{DefaultModel: "", Models: []ModelConfig{}}
		return
	}
	var raw persistedGatewayConfig
	if err := yaml.Unmarshal(data, &raw); err != nil {
		log.Printf("[gateway] model configuration could not be parsed")
		g.config = &GatewayConfig{DefaultModel: "", Models: []ModelConfig{}}
		return
	}
	var key []byte
	var failure *secure.StoreError
	provider := "unavailable"
	if g.secretStore != nil {
		provider = g.secretStore.Provider()
	}
	for _, model := range raw.Models {
		if model.savedCredential() != "" {
			key, failure = g.loadCredentialKey()
			break
		}
	}
	defer clear(key)
	config := &GatewayConfig{DefaultModel: raw.DefaultModel, Models: make([]ModelConfig, len(raw.Models))}
	for i, record := range raw.Models {
		model := record.ModelConfig
		model.IsDefault = model.ID == raw.DefaultModel
		model.decodeCredential(record.savedCredential(), key, provider, failure)
		config.Models[i] = model
	}
	g.config = config
}

func (g *Gateway) saveConfig() error {
	encrypted := persistedGatewayConfig{
		DefaultModel: g.config.DefaultModel,
		Models:       make([]persistedModelConfig, len(g.config.Models)),
	}
	var key []byte
	defer func() { clear(key) }()
	for i, m := range g.config.Models {
		encrypted.Models[i] = persistedModelConfig{ModelConfig: m, EncryptedAPIKey: m.storedCredential}
		if m.APIKey != "" && m.storedCredential == "" {
			if key == nil {
				var err error
				key, err = g.keyForNewCredential()
				if err != nil {
					return err
				}
			}
			enc, err := secure.Encrypt(key, m.APIKey)
			if err != nil {
				return fmt.Errorf("encrypt model credential: %w", err)
			}
			encrypted.Models[i].EncryptedAPIKey = credentialPrefix + enc
		}
	}
	data, err := yaml.Marshal(&encrypted)
	if err != nil {
		return err
	}
	// Replace only after a complete write; a failed save must leave the last
	// usable configuration on disk intact.
	file, err := os.CreateTemp(filepath.Dir(g.configPath), ".models-*.yaml")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err = file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if err := replaceModelConfigFile(name, g.configPath); err != nil {
		return err
	}
	for i, m := range encrypted.Models {
		g.config.Models[i].storedCredential = m.EncryptedAPIKey
	}
	return nil
}

func maskModels(models []ModelConfig) []ModelConfig {
	result := make([]ModelConfig, len(models))
	copy(result, models)
	for i := range result {
		result[i].APIKey = ""
	}
	return result
}

// ReloadConfig reloads models.yaml at runtime.
func (g *Gateway) ReloadConfig() {
	log.Printf("[gateway] reloading config: %s", g.configPath)
	g.loadConfig()
}

// HandleReload handles POST /api/gateway/reload
func (g *Gateway) HandleReload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusMethodNotAllowed)
		w.Write([]byte(`{"error":"method not allowed"}`))
		return
	}
	g.ReloadConfig()
	g.mu.RLock()
	defer g.mu.RUnlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"status": "ok",
		"models": len(g.config.Models),
	})
}

func (g *Gateway) HandleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{
		"status": "ok", "service": "ai-gateway", "embedded": "true",
	})
}

// HandleListModels handles GET /api/gateway/models — returns all configured
// models with API keys masked.
func (g *Gateway) HandleListModels(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	g.mu.RLock()
	models := append([]ModelConfig(nil), g.config.Models...)
	defaultModel := g.config.DefaultModel
	g.mu.RUnlock()
	views := make([]modelWithCapabilities, 0, len(models))
	ocrAvailable := false
	for _, model := range models {
		ocrAvailable = ocrAvailable || officialDeepSeekOCRKey(model) != ""
		capabilities := connectionCapabilities(model)
		model.APIKey = ""
		views = append(views, modelWithCapabilities{ModelConfig: model, Capabilities: capabilities})
	}
	json.NewEncoder(w).Encode(map[string]interface{}{
		"models":                 views,
		"default_model":          defaultModel,
		"count":                  len(views),
		"deepseek_ocr_available": ocrAvailable,
	})
}

// HandleDeleteModel handles DELETE /api/gateway/models/{id}.
func (g *Gateway) HandleDeleteModel(w http.ResponseWriter, r *http.Request) {
	modelID := r.PathValue("id")
	w.Header().Set("Content-Type", "application/json")

	g.mu.Lock()
	defer g.mu.Unlock()
	previous := g.config
	filtered := make([]ModelConfig, 0, len(previous.Models))
	for _, m := range previous.Models {
		if m.ID != modelID {
			filtered = append(filtered, m)
		}
	}
	if len(filtered) == len(previous.Models) {
		json.NewEncoder(w).Encode(map[string]interface{}{"deleted": modelID})
		return
	}
	next := *previous
	g.config = &next
	g.config.Models = filtered
	if g.config.DefaultModel == modelID {
		g.config.DefaultModel = ""
	}
	if err := g.saveConfig(); err != nil {
		g.config = previous
		errors.WriteHTTP(w, r, modelSaveError(err))
		return
	}
	g.providerMu.Lock()
	g.evictProvider(modelID)
	g.providerMu.Unlock()
	json.NewEncoder(w).Encode(map[string]interface{}{"deleted": modelID})
}

// HandleAddModel handles POST /api/gateway/models — adds or updates a model
// (matched by ID).
func (g *Gateway) HandleAddModel(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID                      string           `json:"id"`
		Name                    string           `json:"name"`
		Provider                string           `json:"provider"`
		BaseURL                 string           `json:"base_url"`
		APIKey                  string           `json:"api_key"`
		ModelName               string           `json:"model_name"`
		Vendor                  string           `json:"vendor"`
		ModelFamily             string           `json:"model_family"`
		Deployment              string           `json:"deployment"`
		ContextLength           int              `json:"context_length"`
		Metadata                *ModelMetadata   `json:"metadata"`
		IsDefault               bool             `json:"is_default"`
		ProtocolOptions         *ProtocolOptions `json:"protocol_options"`
		SupportsTemperature     *bool            `json:"supports_temperature"`
		Temperature             *float64         `json:"temperature"`
		MaxTokens               *int             `json:"max_tokens"`
		ResetTemperatureSupport bool             `json:"reset_temperature_support"`
		MaxTokensField          *string          `json:"max_tokens_field"`
		ToolTransport           *string          `json:"tool_transport"`
		Enabled                 *bool            `json:"enabled"`
		StrictCredentialOrigin  bool             `json:"strict_credential_origin"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "invalid request body"))
		return
	}
	if body.MaxTokens != nil && (*body.MaxTokens < 0 || *body.MaxTokens > providers.MaxOutputTokens) || !validProtocolSettings(body.Temperature, body.ProtocolOptions, body.MaxTokensField, body.ToolTransport) {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "模型协议参数无效，请检查 top_p、令牌预算字段或工具协议"))
		return
	}
	body.ID = strings.TrimSpace(body.ID)
	if body.ID == "" {
		body.ID = strings.TrimSpace(body.Name)
	}
	body.Provider = strings.TrimSpace(body.Provider)
	body.ModelName = strings.TrimSpace(body.ModelName)
	if body.ID == "" || body.Provider == "" || body.ModelName == "" {
		errors.WriteHTTP(w, r, errors.InvalidInput(errors.CatGateway, "model id, provider and model_name are required"))
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	previous := g.config
	next := *previous
	next.Models = append([]ModelConfig(nil), previous.Models...)
	g.config = &next
	found := false
	for i, m := range g.config.Models {
		if m.ID == body.ID {
			preserveCredential := body.APIKey == "" && reuseModelCredential(&m, &ModelConfig{Provider: body.Provider, BaseURL: body.BaseURL}, !body.StrictCredentialOrigin)
			if preserveCredential {
				body.APIKey = m.APIKey
			} else if body.APIKey == "" && m.Credential != nil {
				g.config = previous
				errors.WriteHTTP(w, r, errors.New(errors.ErrConflict, errors.CatGateway, "保存的凭证无法读取。更改连接地址前，请重新输入此连接的凭证。"))
				return
			}
			identityChanged := !sameModelDeployment(&m, body.Provider, body.BaseURL, body.ModelName)
			if identityChanged && (body.Metadata == nil || (m.Metadata != nil && *body.Metadata == *m.Metadata)) {
				// Metadata belongs to its deployment. An ordinary edit must not
				// carry the previous model's discovered identity to a new target.
				body.Metadata = nil
			} else if body.Metadata == nil {
				body.Metadata = m.Metadata
			}
			if identityChanged && body.ContextLength == m.ContextLength {
				body.ContextLength = 0
			} else if !identityChanged && body.ContextLength == 0 {
				body.ContextLength = m.ContextLength
			}
			saved := ModelConfig{
				ID: body.ID, Name: body.Name, Provider: body.Provider,
				BaseURL: body.BaseURL, APIKey: body.APIKey, ModelName: body.ModelName,
				Vendor: body.Vendor, ModelFamily: body.ModelFamily, Deployment: body.Deployment,
				ContextLength: body.ContextLength, Metadata: body.Metadata,
				Enabled: m.Enabled, IsDefault: body.IsDefault,
				Temperature: m.Temperature, MaxTokens: m.MaxTokens,
			}
			if !identityChanged {
				saved.ProtocolOptions = m.ProtocolOptions
				saved.MaxTokensField = m.MaxTokensField
				saved.SupportsTemperature = m.SupportsTemperature
				saved.ToolTransport = m.ToolTransport
			}
			if preserveCredential {
				saved.storedCredential = m.storedCredential
				saved.Credential = m.Credential
			}
			g.config.Models[i] = saved
			found = true
			break
		}
	}
	if !found {
		g.config.Models = append(g.config.Models, ModelConfig{
			ID: body.ID, Name: body.Name, Provider: body.Provider,
			BaseURL: body.BaseURL, APIKey: body.APIKey, ModelName: body.ModelName,
			Vendor: body.Vendor, ModelFamily: body.ModelFamily, Deployment: body.Deployment,
			ContextLength: body.ContextLength, Metadata: body.Metadata,
			Enabled: true, IsDefault: body.IsDefault,
		})
	}
	if body.IsDefault {
		g.config.DefaultModel = body.ID
	}
	for i := range g.config.Models {
		record := &g.config.Models[i]
		record.IsDefault = record.ID == g.config.DefaultModel
		if record.ID == body.ID {
			if body.Enabled != nil {
				record.Enabled = *body.Enabled
			}
			if body.MaxTokens != nil {
				record.MaxTokens = *body.MaxTokens
			}
			if body.Temperature != nil {
				record.Temperature = body.Temperature
			}
			if body.ProtocolOptions != nil {
				record.ProtocolOptions = *body.ProtocolOptions
			}
			if body.ResetTemperatureSupport || body.SupportsTemperature != nil {
				record.SupportsTemperature = body.SupportsTemperature
			}
			if body.MaxTokensField != nil {
				record.MaxTokensField = *body.MaxTokensField
			}
			if body.ToolTransport != nil {
				record.ToolTransport = *body.ToolTransport
			}
		}
	}
	if err := g.saveConfig(); err != nil {
		g.config = previous
		errors.WriteHTTP(w, r, modelSaveError(err))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	for _, saved := range g.config.Models {
		if saved.ID == body.ID {
			json.NewEncoder(w).Encode(map[string]interface{}{"added": saved, "status": "ok"})
			return
		}
	}
}

func (g *Gateway) HandleStats(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	g.mu.RLock()
	defer g.mu.RUnlock()
	projectStats := make(map[string]int)
	var attempts, unknown int
	for _, l := range g.logs {
		projectStats[l.Project]++
		attempts += l.Attempts
		if !l.UsageKnown {
			unknown++
		}
	}
	reported := g.totalTokens()
	var total any
	if unknown == 0 {
		total = reported
	}
	json.NewEncoder(w).Encode(map[string]interface{}{
		"total_models": len(g.config.Models), "total_calls": len(g.logs),
		"total_tokens": total, "total_logs": len(g.logs),
		"reported_tokens": reported, "unknown_usage_calls": unknown, "http_attempts": attempts,
		"by_project": projectStats,
	})
}

func (g *Gateway) HandleLogs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	g.mu.RLock()
	defer g.mu.RUnlock()
	json.NewEncoder(w).Encode(map[string]interface{}{"logs": g.logs, "count": len(g.logs)})
}

func (g *Gateway) callLLM(model *ModelConfig, messages []map[string]string, sysPrompt string, temp float64, maxTokens int) (string, int, int, error) {
	return g.callLLMContext(context.Background(), model, messages, sysPrompt, temp, maxTokens)
}

func (g *Gateway) callLLMContext(parent context.Context, model *ModelConfig, messages []map[string]string, sysPrompt string, temp float64, maxTokens int, images ...string) (string, int, int, error) {
	if model == nil {
		return "", 0, 0, errors.InvalidInput(errors.CatGateway, "模型连接不可用")
	}
	ctx, cancel := context.WithTimeout(parent, 120*time.Second)
	defer cancel()
	opts := model.requestOptions(&temp, model.OutputTokens(maxTokens), sysPrompt)
	response, err := g.requestChat(ctx, model, modelMessages(messages, images), opts)
	if response == nil {
		return "", 0, 0, err
	}
	return response.Content, response.TokensIn, response.TokensOut, err
}

func (g *Gateway) requestChat(ctx context.Context, model *ModelConfig, msgs []providers.Message, opts providers.ChatOptions) (*providers.ChatResponse, error) {
	if err := model.credentialError(); err != nil {
		return nil, err
	}
	foregroundDone, err := g.beginInteractive(ctx)
	if err != nil {
		return nil, err
	}
	defer foregroundDone()
	if err := g.acquireCall(ctx); err != nil {
		return nil, err
	}
	defer func() { <-g.sem }()
	provider, err := g.getOrCreateProvider(model)
	if err != nil {
		return nil, errors.Wrap(err, errors.ErrInternal, errors.CatGateway, "provider init failed")
	}
	ctx, attempts := providers.WithAttempts(ctx)
	for retry := 0; ; retry++ {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		finishInference := g.countInference(false)
		resp, err := provider.Chat(ctx, model.ModelName, msgs, opts)
		finishInference()
		if ctx.Err() != nil {
			return resp, ctx.Err()
		}
		if resp == nil && err != nil && attempts.Count() < providers.MaxRequestAttempts && (model.ProtocolOptions.Streaming == nil || *model.ProtocolOptions.Streaming) && connectionProblem(err, false).code == "STREAM_REQUIRED" {
			defer g.countInference(false)()
			return readStreamingAnswer(ctx, provider, model.ModelName, msgs, opts)
		}
		if err == nil {
			if resp == nil || strings.TrimSpace(resp.Content) == "" {
				return resp, &providers.IncompleteError{Reason: "empty"}
			}
			return resp, nil
		}
		if resp != nil || !isRetryable(err) || attempts.Count() >= providers.MaxRequestAttempts || retry >= 2 {
			return resp, errors.Wrap(err, errors.ErrUnavailable, errors.CatGateway, "provider chat failed")
		}
		select {
		case <-time.After(time.Second << retry):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

func (g *Gateway) totalTokens() int {
	total := 0
	for _, l := range g.logs {
		total += l.TokensIn + l.TokensOut
	}
	return total
}

func (g *Gateway) preview(msgs []map[string]string) string {
	if len(msgs) == 0 {
		return ""
	}
	return previewText(msgs[len(msgs)-1]["content"])
}

// GetFirstModel returns the first enabled model, or nil.
func (g *Gateway) GetFirstModel() *ModelConfig {
	return g.findModel("")
}

// Chat sends a chat request and returns the content.
func (g *Gateway) Chat(model *ModelConfig, messages []map[string]string, sysPrompt string, temp float64, maxT int) (string, int, int, error) {
	return g.callLLM(model, messages, sysPrompt, temp, maxT)
}

func (g *Gateway) ChatContext(ctx context.Context, model *ModelConfig, messages []map[string]string, sysPrompt string, temp float64, maxT int) (string, int, int, error) {
	return g.callLLMContext(ctx, model, messages, sysPrompt, temp, maxT)
}

// ResolveEmbeddingKey looks up an API key for embedding from the first enabled
// model matching the given provider type (openai, openai_compatible, etc.).
// Returns apiKey, baseURL, and a found flag.
func (g *Gateway) ResolveEmbeddingKey(providerType string) (string, string, bool) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	for _, m := range g.config.Models {
		if !m.Enabled {
			continue
		}
		if strings.EqualFold(m.Provider, providerType) ||
			(providerType == "openai" && strings.EqualFold(m.Provider, "openai_compatible")) {
			if m.APIKey != "" {
				return m.APIKey, m.BaseURL, true
			}
		}
	}
	return "", "", false
}

// getOrCreateProvider returns a cached provider or creates a new one from model config.
func providerCacheKey(model *ModelConfig) string {
	digest := sha256.Sum256([]byte(model.Provider + "\x00" + model.BaseURL + "\x00" + model.APIKey))
	return fmt.Sprintf("%s:%x", model.ID, digest)
}

func (g *Gateway) libraryDirectory() string {
	if dir := os.Getenv("NOOSPHERE_MODEL_LIBRARY_DIR"); filepath.IsAbs(dir) && os.Getenv("NOOSPHERE_DESKTOP_MANAGED") == "1" {
		return dir
	}
	return filepath.Dir(g.configPath)
}

func (g *Gateway) getOrCreateProvider(model *ModelConfig) (providers.LLMProvider, error) {
	if err := model.credentialError(); err != nil {
		return nil, err
	}
	g.providerMu.Lock()
	defer g.providerMu.Unlock()

	// Cache per configuration and credential revision. Two accounts can share an
	// endpoint; switching or rotating a key must never reuse the old Authorization.
	key := providerCacheKey(model)
	if p, ok := g.providers[key]; ok {
		return p, nil
	}

	factory, _ := chatProviderFactory(model.Provider)
	if factory == nil {
		return nil, fmt.Errorf("no provider factory for: %s", model.Provider)
	}

	base, _, code := connectionBase(model)
	if code != "" {
		return nil, fmt.Errorf("%s", connectionConfigurationProblem(code).message)
	}
	p, err := factory(base, model.APIKey)
	if err != nil {
		return nil, err
	}

	if local, ok := p.(interface{ SetLibraryDirectory(string) }); ok {
		local.SetLibraryDirectory(g.libraryDirectory())
	}
	g.evictProvider(model.ID)
	g.providers[key] = p
	return p, nil
}

// evictProvider is called with providerMu held. Restrict eviction to the exact
// id so that ids containing colons cannot evict a different model.
func (g *Gateway) evictProvider(id string) {
	for key := range g.providers {
		if at := strings.LastIndexByte(key, ':'); at >= 0 && key[:at] == id {
			delete(g.providers, key)
		}
	}
}

// A known rejection or failed dial is safe to retry. Missing or damaged
// responses, including timeouts and 5xx from proxies, may already be billed.
func isRetryable(err error) bool {
	if err == nil || stderrors.Is(err, context.Canceled) || stderrors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var upstream *providers.UpstreamHTTPError
	if stderrors.As(err, &upstream) {
		return upstream.Status == http.StatusTooManyRequests
	}
	return stderrors.Is(err, syscall.ECONNREFUSED)
}
