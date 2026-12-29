package workspaces

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/noosphere/backend/internal/collab"
)

const collaborationSchema = `CREATE TABLE IF NOT EXISTS collaborations(run_id TEXT PRIMARY KEY REFERENCES agent_sessions(run_id),body BLOB NOT NULL)`

// Retrying the original submission is a receipt lookup, not a request to
// reopen a connection. submit repeats the uniqueness check under the insert
// lock to cover concurrent first submissions.
func (m *Manager) collaborationReceipt(ws string, input json.RawMessage) (Run, bool, error) {
	var header struct {
		RequestID string          `json:"request_id"`
		Config    json.RawMessage `json:"collaboration"`
	}
	if json.Unmarshal(input, &header) != nil || len(header.Config) == 0 || !safeID.MatchString(header.RequestID) {
		return Run{}, false, nil
	}
	if ws == "" {
		ws = "local"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Run{}, false, ErrClosed
	}
	run, err := m.run(agentSubmissionID(ws, header.RequestID))
	if errors.Is(err, ErrNotFound) {
		return Run{}, false, nil
	}
	if err != nil {
		return Run{}, false, err
	}
	var raw []byte
	if err = m.db.QueryRow("SELECT input FROM agent_sessions WHERE run_id=?", run.ID).Scan(&raw); err != nil {
		return Run{}, false, err
	}
	if run.CollaborationMode == "" || !sameSubmission(input, raw) {
		return Run{}, false, fmt.Errorf("%w: 提交标识已绑定到不同任务", ErrConflict)
	}
	return run, true, nil
}

func (m *Manager) CheckCollaboration(ctx context.Context, ws string, instruction int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	id := RunID(ctx)
	s, err := m.agentStateLocked(id, ws)
	if err != nil {
		return err
	}
	gen, _ := ctx.Value(agentGenerationKey{}).(int64)
	if s.Run.CollaborationMode == "" || s.Run.Generation != gen || s.Run.Status != "running" {
		return ErrConflict
	}
	if err = m.validateSessionLocked(s); err != nil {
		return err
	}
	var latest int64
	if err = m.db.QueryRow("SELECT COALESCE(MAX(seq),0) FROM agent_controls WHERE run_id=? AND action='steer'", id).Scan(&latest); err != nil {
		return err
	}
	if latest != instruction {
		return ErrAgentControlPending
	}
	return nil
}

// Verify the saved attachment identity without re-extracting or uploading it.
func (m *Manager) CheckCollaborationAttachment(ctx context.Context, ws, session, id, hash string) error {
	_, records, err := m.attachmentSnapshots(ctx, attachmentScope{WorkspaceID: ws, SessionID: session}, []string{id}, false)
	if err != nil {
		return err
	}
	var ref AttachmentRef
	if json.Unmarshal(records[0].metadata, &ref) != nil || ref.SourceHash != hash || ref.ID != id {
		return ErrConflict
	}
	return nil
}

func (m *Manager) SetRoleResolver(resolve collab.Resolve) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.roleResolver = resolve
}

func (r Run) readOnlyTeam() bool {
	return r.CollaborationMode == "research" || r.CollaborationMode == "writing"
}

func resolveCollaboration(ws string, input json.RawMessage, resolve collab.Resolve) (*collab.State, string, error) {
	var in struct {
		Version  int             `json:"engine_version"`
		Request  string          `json:"request_id"`
		Session  string          `json:"session_id"`
		Primary  string          `json:"model_id"`
		Reviewed bool            `json:"reviewed_actions"`
		Budget   collab.Limits   `json:"budget"`
		Config   json.RawMessage `json:"collaboration"`
		Turn     AttachmentTurn  `json:"attachment_turn"`
	}
	if err := json.Unmarshal(input, &in); err != nil {
		return nil, "", err
	}
	if len(in.Config) == 0 {
		return nil, "", nil
	}
	if resolve == nil || in.Version != 2 || in.Request == "" || in.Session == "" || in.Reviewed {
		return nil, "", fmt.Errorf("协作需要 v2 会话、请求标识与可用的模型网关")
	}
	var cfg collab.Config
	decoder := json.NewDecoder(bytes.NewReader(in.Config))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&cfg); err != nil {
		return nil, "", fmt.Errorf("协作配置无效")
	}
	if in.Turn.OCRPurpose != "" && (cfg.Mode != "code" || cfg.LocalOnly) {
		return nil, "", fmt.Errorf("此分工不允许外部 OCR")
	}
	state, err := collab.New(ws, in.Primary, cfg, in.Budget, resolve)
	return state, cfg.Binding, err
}

func writeCollaboration(tx sqlWriter, id string, s *collab.State) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO collaborations(run_id,body) VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET body=excluded.body", id, raw)
	return err
}
func (m *Manager) collaborationLocked(id string) (*collab.State, error) {
	var raw []byte
	if err := m.db.QueryRow("SELECT body FROM collaborations WHERE run_id=?", id).Scan(&raw); err != nil {
		return nil, err
	}
	var s collab.State
	if json.Unmarshal(raw, &s) != nil || s.Version != 1 || len(s.Roles) < 2 || len(s.Roles) > 3 {
		return nil, ErrInvalid
	}
	return &s, nil
}

func (m *Manager) validateSessionLocked(s AgentState) error {
	r := s.Run
	if !r.readOnlyTeam() {
		return m.validateAgentLocked(s)
	}
	if s.History || r.Project == nil || r.Project.Path != s.Workspace.ProjectPath || s.Binding != s.Workspace.ProjectBindingID || r.Project.ID != s.Workspace.ProjectID {
		return fmt.Errorf("%w: 工作区已变化或任务来自备份", ErrConflict)
	}
	return nil
}

func (m *Manager) reselectLocked(id, ws string, generation int64, value string) (*collab.State, error) {
	var selection collab.Reselect
	if json.Unmarshal([]byte(value), &selection) != nil || selection.ID == "" || m.roleResolver == nil {
		return nil, ErrInvalid
	}
	team, err := m.collaborationLocked(id)
	if err != nil {
		return nil, err
	}
	var digest string
	if err = m.db.QueryRow("SELECT COALESCE(json_extract(checkpoint, '$.PublishingDigest'),'') FROM agent_sessions WHERE run_id=?", id).Scan(&digest); err != nil {
		return nil, err
	}
	if digest != "" {
		return nil, fmt.Errorf("%w: 请先核对发布状态", ErrConflict)
	}
	revision, resolve := team.Revision, m.roleResolver
	// The gateway takes its own locks and reads workspace storage. Check the
	// generation and immutable role revision again before committing the control.
	m.mu.Unlock()
	err = team.Rebind(ws, selection, resolve)
	m.mu.Lock()
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if m.closed {
		return nil, ErrClosed
	}
	current, err := m.agentStateLocked(id, ws)
	if err != nil {
		return nil, err
	}
	if current.Run.Generation != generation || current.Run.Status != "paused" || m.validateSessionLocked(current) != nil {
		return nil, ErrConflict
	}
	existing, err := m.collaborationLocked(id)
	if err != nil || existing.Revision != revision {
		return nil, ErrConflict
	}
	return team, nil
}

// SaveCollaboration commits an attempt and its bounded event together. Input
// text, files and model completions never go into these observation events.
func (m *Manager) SaveCollaboration(ctx context.Context, ws string, state *collab.State, phase string, step *collab.Step) error {
	id := RunID(ctx)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s, err := m.agentStateLocked(id, ws)
	if err != nil {
		return err
	}
	r := s.Run
	gen, _ := ctx.Value(agentGenerationKey{}).(int64)
	if state.Mode == "" || state.Mode != r.CollaborationMode || s.ModelHash != state.Roles[0].Fingerprint || r.Status != "running" || r.Generation != gen {
		return ErrConflict
	}
	if err = m.validateSessionLocked(s); err != nil {
		return err
	}
	bound, ok, err := m.sessionModel(ws, r.SessionID)
	if err != nil || !ok || bound != r.ModelID {
		return fmt.Errorf("%w: 请恢复原会话模型后继续", ErrConflict)
	}
	var latest int64
	if err = m.db.QueryRow("SELECT COALESCE(MAX(seq),0) FROM agent_controls WHERE run_id=? AND action='steer'", id).Scan(&latest); err != nil {
		return err
	}
	if latest != state.Instruction {
		return ErrAgentControlPending
	}
	tx, err := m.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = writeCollaboration(tx, id, state); err != nil {
		return err
	}
	r.UpdatedAt = now()
	r.Phase = phase
	data := map[string]any{"model_calls": state.Calls, "http_attempts": state.Attempts, "tokens": state.Tokens, "estimated_tokens": state.Estimated, "active_ms": state.Active, "revision": state.Revision}
	message := "已核对协作分工与材料范围"
	if step != nil {
		data["step"], data["role"], data["attempt"], data["status"] = step.ID, step.Role, step.Attempt, step.Status
		message = state.Roles[step.Role].Duty + " · " + map[string]string{"running": "进行中", "completed": "已完成", "failed": "未完成", "unknown": "结果未知"}[step.Status]
	}
	if err = writeRun(tx, r); err != nil {
		return err
	}
	raw, _ := json.Marshal(data)
	if err = writeEvent(tx, id, phase, message, raw); err != nil {
		return err
	}
	return tx.Commit()
}
