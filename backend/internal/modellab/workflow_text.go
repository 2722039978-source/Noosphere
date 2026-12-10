package modellab

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/modelstore"
)

const TextDatasetID = "local-text-v1"
const TextWorkflowID = "local.text.v1"
const TextScorerVersion = "host-text-v1.0.0"
const TextPromptVersion = "local-text-prompt-v1.0.0"
const textRunnerVersion = "host-declarative-text-v1"
const textScoringRule = "deterministic_text_v1"

//go:embed benchmarks/local-text-v1/manifest.json
var textDatasetSource []byte

var textScorerSource = benchmarkSource(textWorkflowSource, "benchmark:text_scorer", `package modellab

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

`)

// The complete builder, including the template, is part of the prompt identity.
//
//go:embed workflow_text.go
var textWorkflowSource string

var textContextSource = benchmarkSource(textWorkflowSource, "benchmark:text_context", `package modellab

import (
	"context"
	"encoding/json"
	"strings"
)

`)

type TextRule struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Description string `json:"description"`
}

type SuiteMetadata struct {
	MinimumContext       int64                `json:"minimum_context,omitempty"`
	RecommendedMaxOutput int64                `json:"recommended_max_output,omitempty"`
	MaxOutput            int64                `json:"max_output,omitempty"`
	Coverage             []CapabilityCoverage `json:"capability_coverage,omitempty"`
	TaskType             string               `json:"task_type"`
	Categories           []string             `json:"categories"`
	CaseCount            int                  `json:"case_count"`
	Limitations          []string             `json:"limitations"`
}

type textDatasetManifest struct {
	SchemaVersion int    `json:"schema_version"`
	ID            string `json:"id"`
	Version       string `json:"version"`
	Title         string `json:"title"`
	Description   string `json:"description"`
	Source        string `json:"source"`
	License       string `json:"license"`
	WorkflowID    string `json:"workflow_id"`
	ScorerVersion string `json:"scorer_version"`
	ScorerHash    string `json:"scorer_sha256"`
	PromptVersion string `json:"prompt_version"`
	PromptHash    string `json:"prompt_sha256"`
	Cases         []struct {
		ID             string          `json:"id"`
		Category       string          `json:"category"`
		Task           string          `json:"task"`
		Rules          []TextRule      `json:"rules"`
		ExpectedOutput json.RawMessage `json:"expected_output"`
	} `json:"cases"`
}

func (d *Dataset) isText() bool { return d != nil && d.revision.BenchmarkID == TextDatasetID }
func (d *Dataset) workflowID() string {
	if d.isTools() {
		return NativeToolsWorkflowID
	}
	if d.isReviewer() {
		return ReviewerWorkflowID
	}
	if d.isText() {
		return TextWorkflowID
	}
	return DatasetWorkflowID
}

func loadTextDataset() (*Dataset, error) { return loadTextDatasetBytes(textDatasetSource) }
func loadTextDatasetBytes(raw []byte) (*Dataset, error) {
	var m textDatasetManifest
	if err := strictJSON(raw, &m); err != nil {
		return nil, err
	}
	if m.SchemaVersion != 1 || m.ID != TextDatasetID || m.Version != "1.0.0" || m.Title == "" || m.Source == "" || m.License != "CC0-1.0" || m.WorkflowID != TextWorkflowID || m.ScorerVersion != TextScorerVersion || m.ScorerHash != digest(textScorerSource) || m.PromptVersion != TextPromptVersion || m.PromptHash != digest(textContextSource) || len(m.Cases) != 16 {
		return nil, fmt.Errorf("text dataset manifest/version/contract hash mismatch")
	}
	d := &Dataset{scorerHash: m.ScorerHash}
	d.revision.ID, d.revision.BenchmarkID, d.revision.Version = m.ID+"."+m.Version, m.ID, m.Version
	d.revision.ContentHash, d.revision.ScorerVersion, d.revision.ScorerHash = digest(raw), m.ScorerVersion, m.ScorerHash
	d.revision.SourceRevisionID, d.revision.SourceContentHash = d.revision.ID, d.revision.ContentHash
	d.revision.RunnerVersion, d.revision.PromptTemplateHash = textRunnerVersion, m.PromptHash
	d.revision.License, d.revision.Source = m.License, m.Source
	seen, categories := map[string]bool{}, map[string]int{}
	for _, c := range m.Cases {
		if !caseIDPattern.MatchString(c.ID) || seen[c.ID] || c.Task == "" || len(c.Rules) != 2 {
			return nil, fmt.Errorf("incomplete/duplicate text case: %s", c.ID)
		}
		seen[c.ID] = true
		format, content := "text_format", "exact_text"
		switch c.Category {
		case "chinese_instruction":
			var value string
			if err := strictJSON(c.ExpectedOutput, &value); err != nil || value == "" {
				return nil, fmt.Errorf("invalid expected text: %s", c.ID)
			}
		case "structured_json":
			format, content = "strict_json", "exact_json"
			if _, err := parseTextJSON(c.ExpectedOutput); err != nil {
				return nil, fmt.Errorf("invalid expected JSON: %s: %w", c.ID, err)
			}
		default:
			return nil, fmt.Errorf("unknown text category")
		}
		if c.Rules[0].ID != "format" || c.Rules[0].Kind != format || c.Rules[1].ID != "content" || c.Rules[1].Kind != content || c.Rules[0].Description == "" || c.Rules[1].Description == "" {
			return nil, fmt.Errorf("unknown text rule contract: %s", c.ID)
		}
		categories[c.Category]++
		e := CaseEvidence{ID: c.ID, Version: m.Version, Category: c.Category, Task: c.Task, Rules: c.Rules, ExpectedOutput: c.ExpectedOutput, FixtureHash: digest([]byte(c.Task)), ReferenceHash: digest(c.ExpectedOutput), Faulty: c.Task}
		body, _ := json.Marshal(e)
		e.CaseHash = digest(body)
		d.cases = append(d.cases, e)
		d.revision.Cases = append(d.revision.Cases, textRevisionCase(e))
	}
	if categories["chinese_instruction"] != 8 || categories["structured_json"] != 8 {
		return nil, fmt.Errorf("text category balance mismatch")
	}
	return d, nil
}

func textSuiteMetadata() *SuiteMetadata {
	return &SuiteMetadata{TaskType: "local_text", Categories: []string{"chinese_instruction", "structured_json"}, CaseCount: 16, Limitations: []string{
		"原创公开小样本，仅测量本套件中的中文约束指令和 JSON 结构及内容正确性；不构成通用模型排名。",
		"不评测开放式对话质量、事实知识、工具调用或安全能力；规则评分不调用模型裁判，也不执行模型输出。",
		"中文答案仅规范 CRLF 换行和首尾 ASCII 空白；JSON 对象键顺序和等值数字写法不影响结果，数组顺序、字段类型、额外字段及重复键均参与判定。",
	}}
}

func caseExpected(e CaseEvidence) string {
	var raw []byte
	if len(e.Rules) > 0 {
		raw, _ = json.Marshal(struct {
			Task           string          `json:"task"`
			Rules          []TextRule      `json:"rules"`
			ExpectedOutput json.RawMessage `json:"expected_output"`
			Reviewer       *ReviewerCase   `json:"reviewer,omitempty"`
			NativeTools    *NativeToolCase `json:"native_tools,omitempty"`
		}{e.Task, e.Rules, e.ExpectedOutput, e.Reviewer, e.NativeTools})
	} else {
		raw, _ = json.Marshal(e.Assertions)
	}
	return string(raw)
}

func textRevisionCase(e CaseEvidence) modelstore.Case {
	return modelstore.Case{ID: e.ID, Category: e.Category, FixtureHash: e.FixtureHash, Expected: caseExpected(e)}
}

// benchmark:text_context begin
const textPromptTemplate = "请完成下面的中文任务。只输出题目要求的最终答案，不要输出推理过程、Markdown 代码围栏、解释或额外字段。\n"

func buildTextPrompt(e CaseEvidence) string {
	var out strings.Builder
	out.WriteString(textPromptTemplate)
	out.WriteString("任务 ID：" + e.ID + "\n任务：" + e.Task + "\n判定规则：\n")
	for _, rule := range e.Rules {
		out.WriteString("- " + rule.Description + "\n")
	}
	return out.String()
}

func buildTextContext(ctx context.Context, d *Dataset, ref CaseRef) (FrozenContext, error) {
	if err := ctx.Err(); err != nil {
		return FrozenContext{}, err
	}
	e, err := d.Evidence(ref)
	if err != nil {
		return FrozenContext{}, err
	}
	public := PublicContext{File: "cases/" + e.ID + "/prompt.txt", Language: "text", Lines: strings.Count(e.Task, "\n") + 1, SizeBytes: len(e.Task), Parser: "not_applicable", HostFixtureHash: e.FixtureHash}
	raw, _ := json.Marshal(public)
	prompt := buildTextPrompt(e)
	// Explicit nulls retain the frozen-input wire shape without inventing
	// CodeLens observations for a task that does not use that service.
	return FrozenContext{Public: public, ContextHash: digest(raw), Prompt: prompt, PromptHash: digest([]byte(prompt)), PromptVersion: TextPromptVersion, PromptTemplateHash: d.revision.PromptTemplateHash, DatasetHash: d.revision.ContentHash, CaseHash: e.CaseHash, AnalysisResponse: json.RawMessage("null"), HealthResponse: json.RawMessage("null"), AnalysisResponseHash: digest([]byte("null")), HealthResponseHash: digest([]byte("null"))}, nil
}

// benchmark:text_context end

// benchmark:text_scorer begin
const maxTextOutputBytes = 64 << 10

type TextRuleResult struct {
	TextRule
	Passed bool   `json:"passed"`
	Reason string `json:"reason,omitempty"`
}

// TextScoreResult has no compiler or static-code fields. The assertion counters
// are shared by readers, but each assertion is a declared text rule.
type TextScoreResult struct {
	TaskType         string           `json:"task_type"`
	CaseID           string           `json:"case_id"`
	CaseVersion      string           `json:"case_version"`
	CaseHash         string           `json:"case_hash"`
	FixtureHash      string           `json:"fixture_hash"`
	DatasetID        string           `json:"dataset_id"`
	DatasetVersion   string           `json:"dataset_version"`
	DatasetHash      string           `json:"dataset_hash"`
	ScorerVersion    string           `json:"scorer_version"`
	ScorerHash       string           `json:"scorer_hash"`
	RunnerVersion    string           `json:"runner_version"`
	RawOutputHash    string           `json:"raw_output_hash"`
	Passed           bool             `json:"passed"`
	PassedAssertions int              `json:"passed_assertions"`
	TotalAssertions  int              `json:"total_assertions"`
	Rules            []TextRuleResult `json:"rules"`
	Status           string           `json:"status"`
	ErrorStage       string           `json:"error_stage,omitempty"`
	ErrorCode        string           `json:"error_code,omitempty"`
	Reason           string           `json:"reason,omitempty"`
	TotalDuration    time.Duration    `json:"total_duration_ns"`
}

func scoreText(ctx context.Context, ref CaseRef, output string) (result TextScoreResult, err error) {
	start := time.Now()
	defer func() { result.TotalDuration = time.Since(start) }()
	d, e, err := authoritative(ref)
	if err != nil {
		return result, err
	}
	if !d.isText() {
		return result, fmt.Errorf("text scorer requires trusted text case")
	}
	result = TextScoreResult{TaskType: "local_text", CaseID: e.ID, CaseVersion: e.Version, CaseHash: e.CaseHash, FixtureHash: e.FixtureHash, DatasetID: d.revision.BenchmarkID, DatasetVersion: d.revision.Version, DatasetHash: d.revision.ContentHash, ScorerVersion: d.revision.ScorerVersion, ScorerHash: d.scorerHash, RunnerVersion: d.revision.RunnerVersion, RawOutputHash: digest([]byte(output)), TotalAssertions: len(e.Rules), Status: "failed", Rules: []TextRuleResult{}}
	if err = ctx.Err(); err != nil {
		result.Status, result.ErrorStage, result.ErrorCode, result.Reason = "cancelled", "scoring", "USER_CANCELLED", "text scoring cancelled"
		return result, err
	}
	formatErr := validateTextOutput(output)
	var actual, expected any
	if formatErr == nil && e.Category == "structured_json" {
		actual, formatErr = parseTextJSON([]byte(output))
	}
	contentOK := false
	if formatErr == nil {
		if e.Category == "structured_json" {
			expected, err = parseTextJSON(e.ExpectedOutput)
			if err != nil {
				return result, fmt.Errorf("trusted expected JSON invalid: %w", err)
			}
			contentOK = equalTextJSON(actual, expected)
		} else {
			var answer string
			if err = json.Unmarshal(e.ExpectedOutput, &answer); err != nil {
				return result, err
			}
			contentOK = normalizeTextAnswer(output) == normalizeTextAnswer(answer)
		}
	}
	for i, rule := range e.Rules {
		verdict := TextRuleResult{TextRule: rule, Passed: formatErr == nil && (i == 0 || contentOK)}
		if !verdict.Passed {
			if formatErr != nil {
				verdict.Reason = formatErr.Error()
			} else {
				verdict.Reason = "输出内容、类型、字段集合或顺序不符合本题确定答案"
			}
		} else {
			result.PassedAssertions++
		}
		result.Rules = append(result.Rules, verdict)
	}
	result.Passed = result.PassedAssertions == result.TotalAssertions
	switch {
	case result.Passed:
		result.Status = "passed"
	case formatErr != nil:
		result.ErrorStage, result.ErrorCode, result.Reason = "output", "INVALID_OUTPUT", formatErr.Error()
	default:
		result.ErrorStage, result.ErrorCode, result.Reason = "assertion", "WRONG_ANSWER", "输出内容、类型、字段集合或顺序不符合本题确定答案"
	}
	return result, nil
}

func normalizeTextAnswer(s string) string {
	return strings.Trim(strings.ReplaceAll(s, "\r\n", "\n"), " \t\r\n")
}
func validateTextOutput(s string) error {
	if len(s) > maxTextOutputBytes {
		return fmt.Errorf("输出超过 65536 字节上限")
	}
	if !utf8.ValidString(s) {
		return fmt.Errorf("输出不是有效 UTF-8")
	}
	if normalizeTextAnswer(s) == "" {
		return fmt.Errorf("输出为空，缺少最终答案")
	}
	return nil
}

// parseTextJSON reads tokens rather than unmarshalling into a map, so duplicate
// keys (including escaped aliases) cannot be silently overwritten. All depth,
// numeric and byte bounds are host-defined; model text is never executed.
func parseTextJSON(raw []byte) (any, error) {
	if err := validateTextOutput(string(raw)); err != nil {
		return nil, err
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	v, err := readTextJSONValue(d, 0)
	if err != nil {
		return nil, err
	}
	if _, err = d.Token(); err != io.EOF {
		return nil, fmt.Errorf("JSON 后存在额外内容或多个值")
	}
	return v, nil
}

func readTextJSONValue(d *json.Decoder, depth int) (any, error) {
	if depth > 64 {
		return nil, fmt.Errorf("JSON 嵌套超过 64 层")
	}
	token, err := d.Token()
	if err != nil {
		return nil, fmt.Errorf("JSON 格式不完整或无效")
	}
	switch t := token.(type) {
	case json.Delim:
		switch t {
		case '{':
			out := map[string]any{}
			for d.More() {
				key, err := d.Token()
				if err != nil {
					return nil, fmt.Errorf("JSON 对象键无效")
				}
				name, ok := key.(string)
				if !ok {
					return nil, fmt.Errorf("JSON 对象键必须是字符串")
				}
				if _, exists := out[name]; exists {
					return nil, fmt.Errorf("JSON 包含重复键")
				}
				value, err := readTextJSONValue(d, depth+1)
				if err != nil {
					return nil, err
				}
				out[name] = value
			}
			end, err := d.Token()
			if err != nil || end != json.Delim('}') {
				return nil, fmt.Errorf("JSON 对象未闭合")
			}
			return out, nil
		case '[':
			out := []any{}
			for d.More() {
				value, err := readTextJSONValue(d, depth+1)
				if err != nil {
					return nil, err
				}
				out = append(out, value)
			}
			end, err := d.Token()
			if err != nil || end != json.Delim(']') {
				return nil, fmt.Errorf("JSON 数组未闭合")
			}
			return out, nil
		default:
			return nil, fmt.Errorf("意外 JSON 分隔符")
		}
	case json.Number:
		if len(t) > 128 {
			return nil, fmt.Errorf("JSON 数字超过 128 字符")
		}
		if i := strings.IndexAny(string(t), "eE"); i >= 0 {
			exponent, err := strconv.Atoi(string(t)[i+1:])
			if err != nil || exponent < -308 || exponent > 308 {
				return nil, fmt.Errorf("JSON 数字指数超出 -308..308")
			}
		}
		v, ok := new(big.Rat).SetString(string(t))
		if !ok {
			return nil, fmt.Errorf("JSON 数字无效")
		}
		return v, nil
	default:
		return t, nil
	}
}

func equalTextJSON(a, b any) bool {
	switch expected := b.(type) {
	case map[string]any:
		actual, ok := a.(map[string]any)
		if !ok || len(actual) != len(expected) {
			return false
		}
		for key, value := range expected {
			other, exists := actual[key]
			if !exists || !equalTextJSON(other, value) {
				return false
			}
		}
		return true
	case []any:
		actual, ok := a.([]any)
		if !ok || len(actual) != len(expected) {
			return false
		}
		for i := range expected {
			if !equalTextJSON(actual[i], expected[i]) {
				return false
			}
		}
		return true
	case *big.Rat:
		actual, ok := a.(*big.Rat)
		return ok && actual.Cmp(expected) == 0
	case string:
		actual, ok := a.(string)
		return ok && actual == expected
	case bool:
		actual, ok := a.(bool)
		return ok && actual == expected
	default:
		return a == nil && b == nil
	}
}

// benchmark:text_scorer end
