// Package collab defines the host-owned role graph. No model output may change
// a binding, an edge, an approval or the set of available tools.
package collab

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type Source struct {
	File   string `json:"file"`
	Symbol string `json:"symbol,omitempty"`
	Start  int    `json:"start_line"`
	End    int    `json:"end_line"`
	Hash   string `json:"source_hash,omitempty"`
}

type Config struct {
	Version   int      `json:"version"`
	Mode      string   `json:"mode"`
	LocalOnly bool     `json:"local_only"`
	SameModel bool     `json:"same_model,omitempty"`
	Roles     []Role   `json:"roles"`
	History   string   `json:"history,omitempty"`
	Sources   []Source `json:"sources,omitempty"`
	Binding   string   `json:"project_binding_id,omitempty"`
}

type Role struct {
	Expected    string   `json:"expected_fingerprint,omitempty"`
	ID          string   `json:"model_id"`
	Duty        string   `json:"duty"`
	Preference  string   `json:"preference,omitempty"`
	Materials   []string `json:"materials"`
	Optional    bool     `json:"optional,omitempty"`
	AllowRemote bool     `json:"allow_remote,omitempty"`
}
type Identity struct {
	Model       string `json:"model"`
	Provider    string `json:"provider"`
	Fingerprint string `json:"fingerprint"`
	Local       bool   `json:"local"`
	Vision      bool   `json:"vision"`
	Window      int    `json:"context_window"`
	Output      int    `json:"output_limit"`
}
type Binding struct {
	Role
	Identity
	Revision int `json:"revision"`
}
type Resolve func(workspaceID, modelID string, tools bool) (Identity, error)

func (r Role) Has(name string) bool { return slices.Contains(r.Materials, name) }
func (r Role) Covers(other Role) bool {
	for _, v := range other.Materials {
		if !r.Has(v) {
			return false
		}
	}
	return true
}

func (c Config) Validate(primary string) error {
	if c.Version != 1 || (c.Mode != "writing" && c.Mode != "research" && c.Mode != "code") || len(c.Roles) < 2 || len(c.Roles) > 3 || len(c.History) > 48000 || len(c.Sources) > 8 {
		return fmt.Errorf("不支持的协作版本、模式、角色数或材料长度")
	}
	lead := c.Roles[0]
	if primary == "" || lead.ID != primary {
		return fmt.Errorf("主控必须与本次会话模型一致")
	}
	if (len(c.Sources) > 0 && !lead.Has("sources")) || (c.History != "" && !lead.Has("history")) {
		return fmt.Errorf("请核对前文和选中代码的接收范围")
	}
	seen := map[string]bool{}
	for i, r := range c.Roles {
		if strings.TrimSpace(r.ID) == "" || len(r.ID) > 256 || strings.TrimSpace(r.Duty) == "" || len(r.Duty) > 160 || len(r.Preference) > 1024 || len(r.Materials) > 7 || r.Optional && (i != 2 || c.Mode == "code") {
			return fmt.Errorf("角色 %d 的连接、职责或权限无效", i+1)
		}
		if seen[r.ID] && !c.SameModel {
			return fmt.Errorf("请确认允许同一连接兼任多个角色")
		}
		seen[r.ID] = true
		for j, v := range r.Materials {
			if !slices.Contains([]string{"history", "attachments", "images", "index", "sources", "memory", "draft"}, v) || slices.Contains(r.Materials[:j], v) {
				return fmt.Errorf("未知或重复的资料权限")
			}
		}
		if !lead.Covers(r) || c.Mode == "writing" && i == 2 && !r.Covers(c.Roles[1]) {
			return fmt.Errorf("下游角色没有接收上游材料的权限")
		}
		if r.Has("draft") != (c.Mode == "code") || c.Mode == "code" && !r.Covers(lead) {
			return fmt.Errorf("项目协作需明确授权所有接收方查看同一草稿及来源")
		}
	}
	return nil
}

func (c Config) Bind(ws string, i int, resolve Resolve) (Binding, error) {
	r := c.Roles[i]
	identity, err := resolve(ws, r.ID, c.Mode == "code" && i == 1)
	if err != nil {
		return Binding{}, fmt.Errorf("角色 %d（%s）：%w", i+1, r.Duty, err)
	}
	if !identity.Local && (c.LocalOnly || !r.AllowRemote) {
		return Binding{}, fmt.Errorf("未允许角色 %d 将材料发送到远程连接", i+1)
	}
	if identity.Fingerprint == "" {
		return Binding{}, fmt.Errorf("无法确认模型身份")
	}
	if r.Expected != "" && r.Expected != identity.Fingerprint {
		return Binding{}, fmt.Errorf("角色 %d 连接已变化，请刷新并核对接收方", i+1)
	}
	r.Expected = "" // The resolved binding below is authoritative.
	return Binding{Role: r, Identity: identity, Revision: 1}, nil
}

func Digest(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	} // Internal version keys contain only JSON values.
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

type Limits struct {
	Calls   int `json:"model_calls"`
	Tokens  int `json:"tokens"`
	Seconds int `json:"active_seconds"`
}

func (l Limits) WithDefaults() Limits {
	if l.Calls == 0 {
		l.Calls = 48
	}
	if l.Tokens == 0 {
		l.Tokens = 200000
	}
	if l.Seconds == 0 {
		l.Seconds = 1800
	}
	return l
}

func New(ws, primary string, c Config, limits Limits, resolve Resolve) (*State, error) {
	if err := c.Validate(primary); err != nil {
		return nil, err
	}
	limits = limits.WithDefaults()
	s := &State{Version: 1, Mode: c.Mode, Revision: 1, LocalOnly: c.LocalOnly, Steps: []Step{}, Citations: []Citation{}, MaxCalls: limits.Calls, MaxTokens: limits.Tokens, MaxSeconds: limits.Seconds}
	for i := range c.Roles {
		bound, err := c.Bind(ws, i, resolve)
		if err != nil {
			return nil, err
		}
		s.Roles = append(s.Roles, bound)
	}
	return s, nil
}
