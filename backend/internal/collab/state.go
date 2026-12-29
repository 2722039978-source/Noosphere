package collab

import (
	"fmt"
	"slices"
)

type Citation struct {
	OCR        bool   `json:"ocr,omitempty"`
	Project    string `json:"project_id,omitempty"`
	ID         string `json:"id"`
	Material   string `json:"material"`
	Kind       string `json:"kind"`
	Title      string `json:"title"`
	Excerpt    string `json:"excerpt"`
	Workspace  string `json:"workspace_id"`
	Attachment string `json:"attachment_id,omitempty"`
	MediaType  string `json:"media_type,omitempty"`
	File       string `json:"file,omitempty"`
	Start      int    `json:"start_line,omitempty"`
	End        int    `json:"end_line,omitempty"`
	Page       int    `json:"page,omitempty"`
	Hash       string `json:"source_hash,omitempty"`
	Memory     string `json:"memory_id,omitempty"`
	Revision   int    `json:"revision,omitempty"`
}

type Step struct {
	Received     []string `json:"received,omitempty"`
	ID           string   `json:"id"`
	Role         int      `json:"role"`
	Attempt      int      `json:"attempt"`
	Status       string   `json:"status"`
	Input        string   `json:"input_version"`
	Dependencies []string `json:"dependencies,omitempty"`
	Version      string   `json:"version,omitempty"`
	Content      string   `json:"content,omitempty"`
	Notes        string   `json:"notes,omitempty"`
	Error        string   `json:"error,omitempty"`
	Warning      string   `json:"warning,omitempty"`
	Reported     string   `json:"reported_model,omitempty"`
	ModelID      string   `json:"model_id"`
	Model        string   `json:"model"`
	Elapsed      int64    `json:"elapsed_ms"`
	Attempts     int      `json:"attempts"`
	Evidence     []string `json:"evidence,omitempty"`
	Started      int64    `json:"started_ms,omitempty"`
	Tokens       int      `json:"tokens,omitempty"`
	Estimated    int      `json:"estimated_tokens,omitempty"`
	UsageKnown   bool     `json:"usage_known"`
}

type State struct {
	ExcerptsPerFile int        `json:"excerpts_per_file,omitempty"`
	Accounted       int64      `json:"accounted_ms,omitempty"`
	History         bool       `json:"history,omitempty"`
	ToolMillis      int64      `json:"tool_ms,omitempty"`
	Version         int        `json:"version"`
	Mode            string     `json:"mode"`
	LocalOnly       bool       `json:"local_only"`
	Revision        int        `json:"revision"`
	Roles           []Binding  `json:"roles"`
	Steps           []Step     `json:"steps"`
	Citations       []Citation `json:"citations"`
	Calls           int        `json:"model_calls"`
	Attempts        int        `json:"http_attempts"`
	Tokens          int        `json:"tokens"`
	Estimated       int        `json:"estimated_tokens"`
	Active          int64      `json:"active_ms"`
	MaxCalls        int        `json:"max_model_calls"`
	MaxTokens       int        `json:"max_tokens"`
	MaxSeconds      int        `json:"max_active_seconds"`
	Instruction     int64      `json:"instruction_seq"`
	Cursor          int64      `json:"cursor"`
	MaterialsHash   string     `json:"materials_hash,omitempty"`
}

// Invalidate walks the actual dependency versions in append order. A sibling
// that never consumed the superseded input remains reusable after a retry.
func (s *State) Invalidate(match func(Step) bool) {
	stale := map[string]bool{}
	for i, p := range s.Steps {
		if p.Status != "completed" {
			continue
		}
		if match(p) || slices.ContainsFunc(p.Dependencies, func(v string) bool { return stale[v] }) {
			stale[p.Version] = true
			s.Steps[i].Status = "stale"
		}
	}
}

type Reselect struct {
	Expected    string `json:"expected_fingerprint,omitempty"`
	SameModel   bool   `json:"same_model"`
	Index       int    `json:"index"`
	ID          string `json:"model_id"`
	AllowRemote bool   `json:"allow_remote"`
}

func (s *State) Rebind(ws string, req Reselect, resolve Resolve) error {
	if req.Index < 0 || req.Index >= len(s.Roles) || req.Index == 0 && req.ID != s.Roles[0].ID {
		return fmt.Errorf("请在原会话确认主控连接，或创建新任务")
	}
	c := Config{Version: 1, Mode: s.Mode, LocalOnly: s.LocalOnly, SameModel: req.SameModel || req.ID == s.Roles[req.Index].ID}
	for _, r := range s.Roles {
		c.Roles = append(c.Roles, r.Role)
	}
	c.Roles[req.Index].ID = req.ID
	c.Roles[req.Index].Expected = req.Expected
	c.Roles[req.Index].AllowRemote = req.AllowRemote
	if err := c.Validate(s.Roles[0].ID); err != nil {
		return err
	}
	next, err := c.Bind(ws, req.Index, resolve)
	if err != nil {
		return err
	}
	s.Revision++
	next.Revision = s.Revision
	s.Roles[req.Index] = next
	s.Invalidate(func(p Step) bool {
		return p.Role == req.Index || s.Mode == "code" && (p.ID == "review" || p.ID == "summary")
	})
	return nil
}
