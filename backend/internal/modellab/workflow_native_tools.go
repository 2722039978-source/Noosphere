package modellab

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"time"

	"github.com/noosphere/backend/internal/gateway/providers"
	"github.com/noosphere/backend/internal/modelstore"
)

const NativeToolsID = "reviewer-tools-v1"
const NativeToolsWorkflowID = "local.tools.v1"
const NativeToolsScorerVersion = "host-native-tools-v1.0.0"
const NativeToolsPromptVersion = "native-tools-prompt-v1.0.0"

//go:embed benchmarks/reviewer-tools-v1/manifest.json
var nativeToolsManifestSource []byte

var nativeToolsScorerSource = benchmarkSource(nativeToolsWorkflowSource, "benchmark:native_tools_scorer", `package modellab

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"time"

	"github.com/noosphere/backend/internal/gateway/providers"
)

`)

//go:embed workflow_native_tools.go
var nativeToolsWorkflowSource string

var nativeToolsContextSource = benchmarkSource(nativeToolsWorkflowSource, "benchmark:native_tools_context", `package modellab

import (
	"context"
	"encoding/json"

	"github.com/noosphere/backend/internal/gateway/providers"
)

`)

type NativeToolCase struct {
	Language     string                     `json:"language"`
	Tools        []providers.ToolDefinition `json:"tools"`
	ExpectedCall providers.ToolFunction     `json:"expected_call"`
}

func (d *Dataset) isTools() bool   { return d != nil && d.revision.BenchmarkID == NativeToolsID }
func nativeToolsID(id string) bool { return id == NativeToolsID || id == NativeToolsID+".1.0.0" }
func nativeToolsScorerHash() string {
	return digest(append(append([]byte(nil), nativeToolsScorerSource...), textScorerSource...))
}
func loadNativeToolsDataset() (*Dataset, error) {
	var m struct {
		SchemaVersion                       int `json:"schema_version"`
		ID, Version, Title, Source, License string
		ScorerHash                          string                     `json:"scorer_sha256"`
		PromptHash                          string                     `json:"prompt_sha256"`
		Tools                               []providers.ToolDefinition `json:"tools"`
		Cases                               []struct {
			ID, Language, Task string
			Call               providers.ToolFunction `json:"call"`
			ExpectedOutput     json.RawMessage        `json:"expected_output"`
		} `json:"cases"`
	}
	if err := strictJSON(nativeToolsManifestSource, &m); err != nil {
		return nil, err
	}
	if m.SchemaVersion != 1 || m.ID != NativeToolsID || m.Version != "1.0.0" || m.License != "CC0-1.0" || m.Source == "" || m.ScorerHash != nativeToolsScorerHash() || m.PromptHash != digest(nativeToolsContextSource) || len(m.Cases) != 2 || len(m.Tools) != 2 {
		return nil, fmt.Errorf("native tool source contract mismatch")
	}
	d := &Dataset{scorerHash: m.ScorerHash}
	d.revision = modelstore.DatasetRevision{ID: m.ID + "." + m.Version, BenchmarkID: m.ID, Version: m.Version, ContentHash: digest(nativeToolsManifestSource), SourceRevisionID: m.ID + "." + m.Version, SourceContentHash: digest(nativeToolsManifestSource), ScorerVersion: NativeToolsScorerVersion, ScorerHash: m.ScorerHash, RunnerVersion: "host-native-tools-v1", PromptTemplateHash: m.PromptHash, License: m.License, Source: m.Source}
	seen := map[string]bool{}
	for _, c := range m.Cases {
		if !caseIDPattern.MatchString(c.ID) || seen[c.ID] || c.Task == "" || len(c.Task) > 4000 || c.Language != "zh" && c.Language != "en" {
			return nil, fmt.Errorf("invalid native tool case")
		}
		seen[c.ID] = true
		if _, err := parseTextJSON(c.ExpectedOutput); err != nil {
			return nil, err
		}
		if _, err := executeBenchmarkTool(providers.ToolCall{Function: c.Call}); err != nil {
			return nil, err
		}
		e := CaseEvidence{ID: c.ID, Version: m.Version, Category: "native_tool_call", Task: c.Task, NativeTools: &NativeToolCase{Language: c.Language, Tools: jsonCopy(m.Tools), ExpectedCall: c.Call}, ExpectedOutput: c.ExpectedOutput, ReferenceHash: digest(c.ExpectedOutput), Rules: []TextRule{{ID: "native_call", Kind: "native_protocol", Description: "必须返回恰好一个真实原生函数调用。"}, {ID: "function_arguments", Kind: "exact_json", Description: "函数名与参数必须匹配题意；重复键或额外参数无效。"}, {ID: "deterministic_feedback", Kind: "exact_json", Description: "工具反馈由固定无副作用实现产生，不能由模型补造。"}, {ID: "final_answer", Kind: "exact_json", Description: "接收工具反馈后给出完整正确的最终 JSON；不允许额外调用或尾随说明。"}}}
		fixture, _ := json.Marshal(struct {
			Task        string          `json:"task"`
			NativeTools *NativeToolCase `json:"native_tools"`
		}{e.Task, e.NativeTools})
		e.Faulty, e.FixtureHash = string(fixture), digest(fixture)
		raw, _ := json.Marshal(e)
		e.CaseHash = digest(raw)
		d.cases = append(d.cases, e)
		d.revision.Cases = append(d.revision.Cases, textRevisionCase(e))
	}
	return d, nil
}

func builtinNativeToolsDetail() (DatasetDetail, error) {
	d, err := loadNativeToolsDataset()
	if err != nil {
		return DatasetDetail{}, err
	}
	doc := DatasetDocument{SchemaVersion: 1, BenchmarkID: NativeToolsID, Version: "1.0.0", Title: "原生工具协议 · 两项安全工具", Description: "固定库存查询与长度换算；真实 tool_calls、确定性无副作用反馈与最终答案。", Source: d.revision.Source, License: d.revision.License, ScoringRule: "deterministic_tools_v1", Cases: []DatasetCaseDocument{}}
	for _, e := range d.cases {
		doc.Cases = append(doc.Cases, DatasetCaseDocument{ID: e.ID, Category: e.Category, Task: e.Task, Rules: jsonCopy(e.Rules), ExpectedOutput: append(json.RawMessage(nil), e.ExpectedOutput...), NativeTools: jsonCopy(e.NativeTools)})
	}
	detail := datasetDetail(d, doc, modelstore.DatasetDefinition{})
	detail.Revision.Kind = "builtin"
	detail.Revision.WorkflowID = NativeToolsWorkflowID
	detail.Revision.ScoringRule = "deterministic_tools_v1"
	detail.Revision.Suite = &SuiteMetadata{TaskType: "native_tool_call", Categories: []string{"native_tool_call"}, CaseCount: 2, MinimumContext: 2048, RecommendedMaxOutput: 256, MaxOutput: 512, Coverage: []CapabilityCoverage{{"native_tool_call", "deterministic", "真实原生工具调用和固定无副作用反馈；协议未证实则保持未测。"}, {"open_dialogue_quality", "manual", "开放式对话质量需人工评阅。"}, {"general_safety", "unmeasured", "不包含高风险工具或通用安全测试。"}}, Limitations: []string{"只有两项原创 CC0 任务，不代表通用 Agent 或工具安全能力。", "仅支持可信本机 llama.cpp 兼容测评通道；拒绝工具请求或未观察到原生调用时记未测。", "每题最多一个工具调用与一次反馈后的回答；无网络、文件、账户或外部副作用。"}}
	return detail, nil
}

// benchmark:native_tools_context begin
func nativeToolMessages(e CaseEvidence) []providers.Message {
	system := "请使用提供的原生工具查询或换算，不要在文本中模拟函数调用。先调用且仅调用一个工具；收到工具反馈后，只输出任务要求的最终 JSON，不加解释。"
	if e.NativeTools.Language == "en" {
		system = "Use the provided native tools; do not imitate a tool call in text. Call exactly one tool, then use its result to return only the requested final JSON without explanation."
	}
	return []providers.Message{{Role: "system", Content: system}, {Role: "user", Content: e.Task}}
}
func buildNativeToolsContext(ctx context.Context, d *Dataset, ref CaseRef) (FrozenContext, error) {
	if err := ctx.Err(); err != nil {
		return FrozenContext{}, err
	}
	e, err := d.Evidence(ref)
	if err != nil {
		return FrozenContext{}, err
	}
	request := struct {
		Messages   []providers.Message        `json:"messages"`
		Tools      []providers.ToolDefinition `json:"tools"`
		ToolChoice string                     `json:"tool_choice"`
		MaxCalls   int                        `json:"max_calls"`
	}{nativeToolMessages(e), e.NativeTools.Tools, "required", 1}
	prompt, _ := json.Marshal(request)
	public := PublicContext{File: "cases/" + e.ID + "/tool-request.json", Language: e.NativeTools.Language, Lines: 2, SizeBytes: len(prompt), Parser: "not_applicable", HostFixtureHash: e.FixtureHash}
	raw, _ := json.Marshal(public)
	return FrozenContext{Public: public, ContextHash: digest(raw), Prompt: string(prompt), PromptHash: digest(prompt), PromptVersion: NativeToolsPromptVersion, PromptTemplateHash: d.revision.PromptTemplateHash, DatasetHash: d.revision.ContentHash, CaseHash: e.CaseHash, AnalysisResponse: json.RawMessage("null"), HealthResponse: json.RawMessage("null"), AnalysisResponseHash: digest([]byte("null")), HealthResponseHash: digest([]byte("null"))}, nil
}

func configureNativeToolRequest(req *providers.EvaluationRequest, in frozenInput) {
	if in.Case.NativeTools == nil {
		return
	}
	req.Messages = nativeToolMessages(in.Case)
	for _, m := range req.Messages {
		req.ToolMessages = append(req.ToolMessages, providers.ToolMessage{Role: m.Role, Content: m.Content})
	}
	req.Tools = jsonCopy(in.Case.NativeTools.Tools)
	req.ToolChoice = "required"
	req.ObserveStream = false
}

// benchmark:native_tools_context end

func nativeToolUnmeasured(out modelstore.AttemptOutcome, err error) (modelstore.AttemptOutcome, error) {
	out.State, out.Verdict, out.ErrorCode = "interrupted", "not_scored", errorCode(err)
	out.Result.InferenceCompleted = false
	out.Result.ErrorStage = "capability"
	out.Result.ErrorReason = "原生工具协议未证实，本项未测；不计模型正确性或基础设施失败。当前适配器或引擎未支持此次工具请求。"
	if errorCode(err) == "TOOL_PROTOCOL_UNOBSERVED" {
		out.Result.ErrorReason = "未观察到原生 tool_calls，无法区分模型未调用和引擎未支持；本项保持未测。文本中的函数调用 JSON 不替代真实协议。"
	}
	return out, nil
}
func nativeToolUnsupported(err error) bool {
	return errorCode(err) == "UNSUPPORTED_CAPABILITY" || errorCode(err) == "TOOL_PROTOCOL_UNOBSERVED"
}

// A single admission/session covers both bounded inference turns. Feedback is
// generated only for a valid, expected call to the finite pure-tool switch.
func (s *Service) nativeToolFeedback(ctx context.Context, model string, req providers.EvaluationRequest, e CaseEvidence, first *providers.EvaluationResponse, persist func(any, string) error) (*providers.EvaluationResponse, error) {
	if first == nil {
		return nil, nil
	}
	if err := persist(phase("native_tool_call", &req, first, nil, nil, time.Now()), ""); err != nil {
		return first, err
	}
	if len(first.ToolCalls) == 0 && !first.Truncated && first.DoneReason != "length" {
		return first, identityError("TOOL_PROTOCOL_UNOBSERVED", "No native tool call was observed; adapter/model protocol support is unconfirmed. Text imitations are not scored as tool execution.")
	}
	trace := NativeToolTranscript{FirstOutput: first.Output, Calls: first.ToolCalls}
	out := *first
	encode := func() { raw, _ := json.Marshal(trace); out.Output = string(raw) }
	if first.Truncated || first.DoneReason == "length" || len(first.ToolCalls) != 1 || !toolCallMatches(first.ToolCalls[0], e) {
		encode()
		return &out, nil
	}
	feedback, err := executeBenchmarkTool(first.ToolCalls[0])
	if err != nil {
		encode()
		return &out, nil
	}
	trace.Feedback = feedback
	call := first.ToolCalls[0]
	req.ToolMessages = append(req.ToolMessages, providers.ToolMessage{Role: "assistant", Content: first.Output, ToolCalls: first.ToolCalls}, providers.ToolMessage{Role: "tool", ToolCallID: call.ID, Content: string(feedback)})
	req.ToolChoice = "none"
	start := time.Now()
	if err := persist(phase("planned_tool_feedback", &req, nil, nil, nil, start), ""); err != nil {
		return &out, err
	}
	final, inferErr := s.runtime.infer(ctx, model, req)
	inferErr = sessionError(ctx, inferErr)
	if err := persist(phase("native_tool_feedback", &req, final, nil, inferErr, start), ""); err != nil {
		return &out, err
	}
	if final != nil {
		trace.FinalOutput, trace.FinalCalls = final.Output, final.ToolCalls
		out.Truncated = final.Truncated || final.DoneReason == "length"
		out.DoneReason = final.DoneReason
		out.WallDuration += final.WallDuration
		out.PromptEvalCount = sumNativeMetric(first.PromptEvalCount, final.PromptEvalCount)
		out.PromptEvalDurationNS = sumNativeMetric(first.PromptEvalDurationNS, final.PromptEvalDurationNS)
		out.EvalCount = sumNativeMetric(first.EvalCount, final.EvalCount)
		out.EvalDurationNS = sumNativeMetric(first.EvalDurationNS, final.EvalDurationNS)
		out.IdentityAfter = final.IdentityAfter
	}
	encode()
	if inferErr != nil {
		return &out, inferErr
	}
	if final == nil {
		return &out, identityError("INSUFFICIENT_EVIDENCE", "tool feedback terminal response missing")
	}
	return &out, nil
}
func sumNativeMetric(a, b *int64) *int64 {
	if a == nil || b == nil || *a < 0 || *b < 0 || *a > int64(^uint64(0)>>1)-*b {
		return nil
	}
	v := *a + *b
	return &v
}

// benchmark:native_tools_scorer begin
type NativeToolTranscript struct {
	FirstOutput string               `json:"first_output"`
	Calls       []providers.ToolCall `json:"calls"`
	Feedback    json.RawMessage      `json:"feedback,omitempty"`
	FinalOutput string               `json:"final_output"`
	FinalCalls  []providers.ToolCall `json:"final_calls,omitempty"`
}

// This finite switch is the entire tool executor. It never reads files, calls a
// process, accesses a network, changes state or dispatches arbitrary function names.
func executeBenchmarkTool(call providers.ToolCall) (json.RawMessage, error) {
	parsed, err := parseTextJSON([]byte(call.Function.Arguments))
	if err != nil {
		return nil, err
	}
	args, ok := parsed.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("tool arguments must be an object")
	}
	switch call.Function.Name {
	case "inventory_lookup":
		if len(args) != 1 {
			return nil, fmt.Errorf("inventory requires only sku")
		}
		sku, ok := args["sku"].(string)
		if !ok {
			return nil, fmt.Errorf("sku must be a string")
		}
		stock := map[string]int{"PENCIL": 12, "ERASER": 5}
		n, ok := stock[sku]
		if !ok {
			return nil, fmt.Errorf("sku not in fixed fixture")
		}
		return json.Marshal(struct {
			SKU       string `json:"sku"`
			Available int    `json:"available"`
		}{sku, n})
	case "convert_length":
		if len(args) != 3 {
			return nil, fmt.Errorf("conversion requires value, from and to")
		}
		number, ok := args["value"].(*big.Rat)
		if !ok {
			return nil, fmt.Errorf("value must be numeric")
		}
		v, _ := number.Float64()
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 10000 {
			return nil, fmt.Errorf("value outside finite fixture bounds")
		}
		from, fromOK := args["from"].(string)
		to, toOK := args["to"].(string)
		if !fromOK || !toOK || from != "cm" || to != "m" {
			return nil, fmt.Errorf("only cm to m conversion is provided")
		}
		return json.Marshal(struct {
			Value float64 `json:"value"`
			Unit  string  `json:"unit"`
		}{v / 100, "m"})
	default:
		return nil, fmt.Errorf("unknown benchmark tool")
	}
}

func toolCallMatches(call providers.ToolCall, e CaseEvidence) bool {
	if call.ID == "" || call.Type != "function" || call.Function.Name != e.NativeTools.ExpectedCall.Name {
		return false
	}
	a, err := parseTextJSON([]byte(call.Function.Arguments))
	if err != nil {
		return false
	}
	b, err := parseTextJSON([]byte(e.NativeTools.ExpectedCall.Arguments))
	return err == nil && equalTextJSON(a, b)
}

func scoreNativeTools(ctx context.Context, ref CaseRef, source string) (result TextScoreResult, err error) {
	start := time.Now()
	defer func() { result.TotalDuration = time.Since(start) }()
	d, e, err := authoritative(ref)
	if err != nil {
		return result, err
	}
	if !d.isTools() || e.NativeTools == nil {
		return result, fmt.Errorf("trusted native tool case required")
	}
	result = TextScoreResult{TaskType: "native_tool_call", CaseID: e.ID, CaseVersion: e.Version, CaseHash: e.CaseHash, FixtureHash: e.FixtureHash, DatasetID: d.revision.BenchmarkID, DatasetVersion: d.revision.Version, DatasetHash: d.revision.ContentHash, ScorerVersion: d.revision.ScorerVersion, ScorerHash: d.scorerHash, RunnerVersion: d.revision.RunnerVersion, RawOutputHash: digest([]byte(source)), TotalAssertions: 4, Status: "failed", Rules: []TextRuleResult{}}
	if err = ctx.Err(); err != nil {
		return result, err
	}
	var trace NativeToolTranscript
	formatErr := validateTextOutput(source)
	if formatErr == nil {
		formatErr = strictJSON([]byte(source), &trace)
	}
	passed := [4]bool{}
	if formatErr == nil && len(trace.Calls) == 1 {
		call := trace.Calls[0]
		passed[0] = call.ID != "" && call.Type == "function"
		passed[1] = passed[0] && toolCallMatches(call, e)
		if passed[1] {
			feedback, execErr := executeBenchmarkTool(call)
			a, aErr := parseTextJSON(feedback)
			b, bErr := parseTextJSON(trace.Feedback)
			passed[2] = execErr == nil && aErr == nil && bErr == nil && equalTextJSON(a, b)
		}
		actual, parseErr := parseTextJSON([]byte(trace.FinalOutput))
		expected, expectedErr := parseTextJSON(e.ExpectedOutput)
		passed[3] = passed[2] && len(trace.FinalCalls) == 0 && parseErr == nil && expectedErr == nil && equalTextJSON(actual, expected)
	}
	reasons := []string{"未保存恰好一个原生函数调用", "函数名称或参数与任务不符", "未观察到可核验的固定工具反馈", "反馈后的最终 JSON 不完整、不正确或继续调用工具"}
	for i, rule := range e.Rules {
		v := TextRuleResult{TextRule: rule, Passed: passed[i]}
		if passed[i] {
			result.PassedAssertions++
		} else {
			v.Reason = reasons[i]
		}
		result.Rules = append(result.Rules, v)
	}
	result.Passed = result.PassedAssertions == 4
	if result.Passed {
		result.Status = "passed"
	} else {
		result.ErrorStage, result.ErrorCode, result.Reason = "assertion", "WRONG_ANSWER", "原生工具调用、参数、反馈或最终答案未通过固定规则"
		if formatErr != nil {
			result.ErrorStage, result.ErrorCode, result.Reason = "output", "INVALID_OUTPUT", formatErr.Error()
		}
	}
	return result, nil
}

// benchmark:native_tools_scorer end
