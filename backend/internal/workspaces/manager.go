// Package workspaces owns durable workspace identities and local task execution.
package workspaces

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/agent/contract"
	"github.com/noosphere/backend/internal/attachmentfile"
	"github.com/noosphere/backend/internal/collab"
	_ "modernc.org/sqlite"
)

var (
	ErrNotFound                = errors.New("not found")
	ErrInvalid                 = errors.New("invalid request")
	ErrConflict                = errors.New("conflict")
	ErrBusy                    = errors.New("task capacity exhausted")
	ErrClosed                  = errors.New("workspace manager closed")
	ErrCancellationUnavailable = errors.New("task cancellation unavailable")
)

const maxResultBytes = 2 * 1024 * 1024
const maxEventBytes = 64 * 1024

var safeID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

type Workspace struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	ProjectPath      string `json:"project_path"`
	ProjectID        string `json:"project_id"`
	ProjectBindingID string `json:"project_binding_id,omitempty"`
	DefaultModelID   string `json:"default_model_id"`
	CreatedAt        string `json:"created_at"`
	UpdatedAt        string `json:"updated_at"`
}
type Run struct {
	CollaborationMode   string          `json:"collaboration_mode,omitempty"`
	Collaboration       *collab.State   `json:"collaboration,omitempty"`
	EngineVersion       int             `json:"engine_version,omitempty"`
	Generation          int64           `json:"generation,omitempty"`
	ID                  string          `json:"id"`
	WorkspaceID         string          `json:"workspace_id"`
	SessionID           string          `json:"session_id"`
	Kind                string          `json:"kind"`
	Title               string          `json:"title"`
	Goal                string          `json:"goal,omitempty"`
	Project             *RunProject     `json:"project,omitempty"`
	Status              string          `json:"status"`
	Phase               string          `json:"phase"`
	Error               string          `json:"error"`
	ModelID             string          `json:"model_id"`
	ReferenceID         string          `json:"reference_id,omitempty"`
	ReferenceGeneration int64           `json:"reference_generation,omitempty"`
	CreatedAt           string          `json:"created_at"`
	UpdatedAt           string          `json:"updated_at"`
	Result              json.RawMessage `json:"result"`
}
type RunProject struct {
	Path string `json:"path"`
	ID   string `json:"id"`
}
type Event struct {
	Seq       int64           `json:"seq"`
	RunID     string          `json:"run_id"`
	Phase     string          `json:"phase"`
	Message   string          `json:"message"`
	Data      json.RawMessage `json:"data"`
	CreatedAt string          `json:"created_at"`
}
type Handler func(context.Context, Workspace, json.RawMessage, func(string, string, any)) (any, error)

// TaskReference is the immutable domain dispatch snapshot belonging to one Run.
// Generation is not updated when the domain grants or revokes a lease.
type TaskReference struct {
	ID         string
	Generation int64
}
type Cancellation struct {
	RunID       string
	WorkspaceID string
	Kind        string
	Reference   TaskReference
}
type CancellationHook func(context.Context, Cancellation) error
type registration struct {
	lane    string
	handler Handler
	cancel  CancellationHook
}
type cancellationOperation struct{ done chan struct{} }
type job struct {
	run       Run
	ws        Workspace
	input     json.RawMessage
	handler   Handler
	withModel func(context.Context) context.Context
}
type Manager struct {
	roleResolver      collab.Resolve
	dataDir           string
	grantIdentity     func(string) (string, error)
	publications      map[string]string // workspace -> run holding the binding across a real filesystem commit
	modelResolver     func(workspaceID, sessionID, modelID string) (string, func(context.Context) context.Context, error)
	mu                sync.Mutex
	db                *sql.DB
	closed            bool
	ctx               context.Context
	cancel            context.CancelFunc
	registrations     map[string]registration
	executions        map[string]*Execution
	queues            map[string]chan job
	slots             map[string]chan struct{}
	workers           sync.WaitGroup
	operations        sync.WaitGroup
	pending           map[string]*cancellationOperation
	closeDone         chan struct{}
	closeErr          error
	attachmentDir     string
	attachmentUploads map[uploadKey]pendingAttachment
}
type Execution struct {
	ID        string
	manager   *Manager
	ctx       context.Context
	cancel    context.CancelFunc
	stopWatch func() bool
	release   func()
	once      sync.Once
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func newID() string {
	var b [16]byte
	if _, e := rand.Read(b[:]); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b[:])
}
func terminal(s string) bool {
	return s == "completed" || s == "failed" || s == "cancelled" || s == "interrupted"
}
func bounded(s string, n int) string {
	if n <= 0 {
		return ""
	}
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func Open(path string) (*Manager, error) {
	if path == "" {
		return nil, fmt.Errorf("%w: database path required", ErrInvalid)
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace database: %w", err)
	}
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return nil, e
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	fail := func(e error) (*Manager, error) { db.Close(); return nil, e }
	for _, q := range []string{
		`PRAGMA busy_timeout=5000`, `PRAGMA journal_mode=WAL`, `PRAGMA foreign_keys=ON`,
		`CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, root_key TEXT NOT NULL, body BLOB NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS session_models (workspace_id TEXT NOT NULL REFERENCES workspaces(id), session_id TEXT NOT NULL, model_id TEXT NOT NULL, PRIMARY KEY(workspace_id,session_id))`,
		`CREATE UNIQUE INDEX IF NOT EXISTS unique_workspace_root ON workspaces(root_key) WHERE root_key<>''`,
		`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), status TEXT NOT NULL, created_at TEXT NOT NULL, body BLOB NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS workspace_runs ON runs(workspace_id,created_at DESC)`,
		taskActivityIndex, taskHistoryIndex,
		`CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), phase TEXT NOT NULL, message TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS run_events ON events(run_id,seq)`,
		agentGrantSchema, agentSessionSchema, agentControlSchema, agentArtifactSchema, agentTranscriptSchema, serviceEffectsSchema, collaborationSchema,
		`UPDATE agent_service_effects SET status='unknown' WHERE status IN ('applying','restoring')`,
		chatAttachmentSchema,
		`CREATE INDEX IF NOT EXISTS chat_attachments_session ON chat_attachments(workspace_id, session_id)`,
	} {
		if _, e = db.Exec(q); e != nil {
			return fail(e)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{dataDir: filepath.Dir(path), db: db, ctx: ctx, cancel: cancel, registrations: map[string]registration{}, executions: map[string]*Execution{}, queues: map[string]chan job{}, slots: map[string]chan struct{}{}, pending: map[string]*cancellationOperation{}, closeDone: make(chan struct{})}
	m.attachmentDir = filepath.Join(filepath.Dir(path), attachmentfile.StorageDirectory)
	m.attachmentUploads = make(map[uploadKey]pendingAttachment)
	if err := m.expireAttachmentDrafts(); err != nil {
		cancel()
		return fail(err)
	}
	if err := m.recoverAttachmentStorage(); err != nil {
		cancel()
		return fail(err)
	}
	if err := m.clearRestoredGrants(); err != nil {
		cancel()
		return fail(err)
	}
	stamp := now()
	local := Workspace{ID: "local", Name: "本地工作区", CreatedAt: stamp, UpdatedAt: stamp}
	body, _ := json.Marshal(local)
	if _, e = db.Exec(`INSERT OR IGNORE INTO workspaces(id,root_key,body) VALUES('local','',?)`, body); e != nil {
		cancel()
		return fail(e)
	}
	if e = m.recover(); e != nil {
		cancel()
		return fail(e)
	}
	for lane, n := range map[string]int{"interactive": 2, "background": 1} {
		m.queues[lane] = make(chan job, 32)
		m.slots[lane] = make(chan struct{}, n)
	}
	// Finish constructing the maps before workers begin reading them.
	m.slots["chat"] = make(chan struct{}, 2)
	for lane, n := range map[string]int{"interactive": 2, "background": 1} {
		for i := 0; i < n; i++ {
			m.workers.Add(1)
			go m.worker(lane)
		}
	}
	// External chat has reserved capacity; queued diagnostics cannot starve it.
	return m, nil
}

func (m *Manager) recover() error {
	rows, e := m.db.Query(`SELECT body FROM runs WHERE status IN ('queued','running')`)
	if e != nil {
		return e
	}
	var runs []Run
	for rows.Next() {
		var body []byte
		var r Run
		if e = rows.Scan(&body); e == nil {
			e = json.Unmarshal(body, &r)
		}
		if e != nil {
			rows.Close()
			return fmt.Errorf("read unfinished run: %w", e)
		}
		runs = append(runs, r)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return e
	}
	tx, e := m.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	for _, r := range runs {
		r.Status = "interrupted"
		if r.EngineVersion == 2 {
			r.Status = "paused"
		}
		r.Phase = r.Status
		r.Error = "Process stopped before task completion"
		r.UpdatedAt = now()
		if e = writeRun(tx, r); e != nil {
			return e
		}
		if e = writeEvent(tx, r.ID, r.Phase, r.Error, json.RawMessage("null")); e != nil {
			return e
		}
	}
	return tx.Commit()
}
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		done := m.closeDone
		m.mu.Unlock()
		<-done
		return m.closeErr
	}
	m.closed = true
	m.cancel()
	for key := range m.attachmentUploads {
		m.removePendingAttachment(key)
	}
	for _, ex := range m.executions {
		ex.cancel()
	}
	m.mu.Unlock()
	// Hooks and handlers may need Manager.mu to unwind. Keep dependencies alive
	// until all owned workers and already admitted cancellation operations exit.
	m.operations.Wait()
	m.workers.Wait()
	m.mu.Lock()
	defer m.mu.Unlock()
	// Mark work interrupted before closing; startup recovery covers abrupt termination.
	e := m.recover()
	closeErr := m.db.Close()
	m.closeErr = errors.Join(e, closeErr)
	close(m.closeDone)
	return m.closeErr
}

func canonicalRoot(path string) (string, string, error) {
	if strings.TrimSpace(path) == "" {
		return "", "", nil
	}
	p, e := filepath.Abs(path)
	if e != nil {
		return "", "", fmt.Errorf("%w: project path", ErrInvalid)
	}
	p, e = filepath.EvalSymlinks(p)
	if e != nil {
		return "", "", fmt.Errorf("%w: project directory does not exist", ErrInvalid)
	}
	info, e := os.Stat(p)
	if e != nil || !info.IsDir() {
		return "", "", fmt.Errorf("%w: project path must be a directory", ErrInvalid)
	}
	p = filepath.Clean(p)
	key := p
	if runtime.GOOS == "windows" {
		key = strings.ToLower(key)
	}
	return p, key, nil
}
func (m *Manager) workspace(id string) (Workspace, error) {
	var w Workspace
	var b []byte
	e := m.db.QueryRow(`SELECT body FROM workspaces WHERE id=?`, id).Scan(&b)
	if errors.Is(e, sql.ErrNoRows) {
		return w, ErrNotFound
	}
	if e != nil {
		return w, e
	}
	if e = json.Unmarshal(b, &w); e != nil {
		return w, fmt.Errorf("decode workspace: %w", e)
	}
	return w, nil
}
func (m *Manager) Workspace(id string) (Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Workspace{}, ErrClosed
	}
	return m.workspace(id)
}
func (m *Manager) Workspaces() ([]Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrClosed
	}
	rows, e := m.db.Query(`SELECT body FROM workspaces ORDER BY CASE WHEN id='local' THEN 0 ELSE 1 END,id`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []Workspace{}
	for rows.Next() {
		var b []byte
		var w Workspace
		if e = rows.Scan(&b); e != nil {
			return nil, e
		}
		if e = json.Unmarshal(b, &w); e != nil {
			return nil, e
		}
		out = append(out, w)
	}
	return out, rows.Err()
}
func (m *Manager) SaveWorkspace(w Workspace) (Workspace, error) {
	w.Name = strings.TrimSpace(w.Name)
	if w.Name == "" || len(w.Name) > 256 || len(w.DefaultModelID) > 256 {
		return Workspace{}, fmt.Errorf("%w: workspace name/model", ErrInvalid)
	}
	path, key, e := canonicalRoot(w.ProjectPath)
	if e != nil {
		return Workspace{}, e
	}
	w.ProjectPath = path
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Workspace{}, ErrClosed
	}
	return m.saveWorkspace(w, key)
}

// OpenProject resolves aliases to the same workspace and keeps its existing data.
func (m *Manager) OpenProject(path string) (Workspace, error) {
	if !filepath.IsAbs(path) || len(path) > 32768 {
		return Workspace{}, fmt.Errorf("%w: 请选择本机项目文件夹", ErrInvalid)
	}
	root, key, err := canonicalRoot(path)
	if err != nil {
		return Workspace{}, fmt.Errorf("%w: 无法访问所选文件夹，请确认路径和权限", ErrInvalid)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Workspace{}, ErrClosed
	}
	var id string
	err = m.db.QueryRow(`SELECT id FROM workspaces WHERE root_key=?`, key).Scan(&id)
	if err == nil {
		return m.workspace(id)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Workspace{}, err
	}
	name := filepath.Base(root)
	if name == string(filepath.Separator) {
		name = filepath.VolumeName(root) + string(filepath.Separator)
	}
	return m.saveWorkspace(Workspace{Name: name, ProjectPath: root}, key)
}

// Caller holds m.mu and has already canonicalized ProjectPath.
func (m *Manager) saveWorkspace(w Workspace, key string) (Workspace, error) {
	stamp := now()
	if w.ID == "" {
		w.ID = newID()
		w.CreatedAt = stamp
		w.ProjectID = ""
		w.ProjectBindingID = newID()
	} else {
		if !safeID.MatchString(w.ID) {
			return Workspace{}, ErrInvalid
		}
		old, e := m.workspace(w.ID)
		if e != nil {
			return Workspace{}, e
		}
		w.CreatedAt = old.CreatedAt
		w.ProjectID = ""
		w.ProjectBindingID = old.ProjectBindingID
		if old.ProjectPath == w.ProjectPath {
			w.ProjectID = old.ProjectID
		} else {
			if m.publications[w.ID] != "" {
				return Workspace{}, fmt.Errorf("%w: 项目正在提交工作区改动", ErrBusy)
			}
			w.ProjectBindingID = newID()
		}
	}
	var occupied string
	e := m.db.QueryRow(`SELECT id FROM workspaces WHERE root_key=? AND root_key<>'' AND id<>?`, key, w.ID).Scan(&occupied)
	if e == nil {
		return Workspace{}, fmt.Errorf("%w: project already belongs to a workspace", ErrConflict)
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return Workspace{}, e
	}
	w.UpdatedAt = stamp
	b, e := json.Marshal(w)
	if e != nil {
		return Workspace{}, e
	}
	_, e = m.db.Exec(`INSERT INTO workspaces(id,root_key,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET root_key=excluded.root_key,body=excluded.body`, w.ID, key, b)
	return w, e
}
func (m *Manager) BindProject(workspaceID, expectedPath, projectID string) error {
	if projectID == "" || len(projectID) > 256 {
		return ErrInvalid
	}
	path, _, e := canonicalRoot(expectedPath)
	if e != nil {
		return e
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ErrClosed
	}
	w, e := m.workspace(workspaceID)
	if e != nil {
		return e
	}
	if w.ProjectPath != path {
		return fmt.Errorf("%w: workspace root changed", ErrConflict)
	}
	w.ProjectID = projectID
	w.UpdatedAt = now()
	b, _ := json.Marshal(w)
	_, e = m.db.Exec(`UPDATE workspaces SET body=? WHERE id=?`, b, w.ID)
	return e
}

type sqlWriter interface {
	Exec(string, ...any) (sql.Result, error)
}

func writeRun(tx sqlWriter, r Run) error {
	r.Collaboration = nil // Details live only in the session, never in paginated lists.
	b, e := json.Marshal(r)
	if e != nil {
		return e
	}
	_, e = tx.Exec(`INSERT INTO runs(id,workspace_id,status,created_at,body) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,body=excluded.body`, r.ID, r.WorkspaceID, r.Status, r.CreatedAt, b)
	return e
}
func writeEvent(tx sqlWriter, id, phase, message string, data json.RawMessage) error {
	_, e := tx.Exec(`INSERT INTO events(run_id,phase,message,data,created_at) VALUES(?,?,?,?,?)`, id, bounded(phase, 128), bounded(message, 4096), []byte(data), now())
	return e
}
func (m *Manager) run(id string) (Run, error) {
	var r Run
	var b []byte
	e := m.db.QueryRow(`SELECT body FROM runs WHERE id=?`, id).Scan(&b)
	if errors.Is(e, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if e != nil {
		return r, e
	}
	e = json.Unmarshal(b, &r)
	return r, e
}
func (m *Manager) Run(id string) (Run, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Run{}, ErrClosed
	}
	r, err := m.run(id)
	if err == nil && r.CollaborationMode != "" {
		r.Collaboration, err = m.collaborationLocked(id)
		if err == nil {
			err = m.db.QueryRow("SELECT history FROM agent_sessions WHERE run_id=?", id).Scan(&r.Collaboration.History)
			if r.Status == "paused" || terminal(r.Status) {
				for i, p := range r.Collaboration.Steps {
					if p.Status == "running" {
						r.Collaboration.Steps[i].Status = "unknown"
					}
				}
			}
		}
	}
	return r, err
}

// FindReferencedRun resolves a durable dispatch independently of the bounded
// recent-history view. The earliest matching Run is the original dispatch if
// historical duplicate records exist; domain worker CAS still fences execution.
func (m *Manager) FindReferencedRun(workspaceID, kind string, reference TaskReference) (Run, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Run{}, ErrClosed
	}
	if !referencedKind(kind) || !safeID.MatchString(reference.ID) || reference.Generation < 0 {
		return Run{}, ErrInvalid
	}
	if _, err := m.workspace(workspaceID); err != nil {
		return Run{}, err
	}
	var id string
	err := m.db.QueryRow(`SELECT id FROM runs WHERE workspace_id=? AND json_extract(CAST(body AS TEXT),'$.kind')=? AND json_extract(CAST(body AS TEXT),'$.reference_id')=? AND coalesce(json_extract(CAST(body AS TEXT),'$.reference_generation'),0)=? ORDER BY created_at ASC,rowid ASC LIMIT 1`, workspaceID, kind, reference.ID, reference.Generation).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return Run{}, ErrNotFound
	}
	if err != nil {
		return Run{}, err
	}
	return m.run(id)
}
func (m *Manager) Runs(id string) ([]Run, error) {
	out, _, err := m.runsPage(id, false, 100, "")
	return out, err
}

func (m *Manager) runsPage(id string, tasksOnly bool, limit int, cursor string) ([]Run, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, "", ErrClosed
	}
	if _, e := m.workspace(id); e != nil {
		return nil, "", e
	}
	// Use the same timestamp and rowid ordering as the legacy list. Bind the cursor to its workspace and filter.
	filter := ""
	if tasksOnly {
		filter = " AND " + taskRow
	}
	query := runPageQuery + filter
	args := []any{id}
	if cursor != "" {
		var stamp string
		var row int64
		err := m.db.QueryRow(`SELECT created_at,rowid FROM runs WHERE id=? AND workspace_id=?`+filter, cursor, id).Scan(&stamp, &row)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, "", ErrInvalid
		}
		if err != nil {
			return nil, "", err
		}
		query += " AND (created_at,rowid)<(?,?)"
		args = append(args, stamp, row)
	}
	rows, e := m.db.Query(query+runPageOrder, append(args, limit+1)...)
	if e != nil {
		return nil, "", e
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		if len(out) == limit {
			return out, out[len(out)-1].ID, nil
		}
		var b []byte
		var run Run
		if e = rows.Scan(&b); e != nil {
			return nil, "", e
		}
		if e = json.Unmarshal(b, &run); e != nil {
			return nil, "", e
		}
		out = append(out, run)
	}
	return out, "", rows.Err()
}
func (m *Manager) Events(id string, after int64) ([]Event, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, ErrClosed
	}
	if after < 0 {
		return nil, ErrInvalid
	}
	var exists string
	if e := m.db.QueryRow(`SELECT id FROM runs WHERE id=?`, id).Scan(&exists); e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, e
	}
	rows, e := m.db.Query(`SELECT seq,run_id,phase,message,data,created_at FROM events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 200`, id, after)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var ev Event
		if e = rows.Scan(&ev.Seq, &ev.RunID, &ev.Phase, &ev.Message, &ev.Data, &ev.CreatedAt); e != nil {
			return nil, e
		}
		if !json.Valid(ev.Data) {
			return nil, errors.New("corrupt task event data")
		}
		out = append(out, ev)
	}
	return out, rows.Err()
}

func referencedKind(kind string) bool { return kind == "evaluation" || kind == "release_simulation" }

func validateRun(r Run) error {
	goalLimit := 32000
	if r.Kind == "agent" {
		goalLimit = contract.MaxInitialGoalBytes
	}
	if !safeID.MatchString(r.ID) || !safeID.MatchString(r.WorkspaceID) || len(r.SessionID) > 256 || len(r.Title) > 512 || len(r.ModelID) > 256 || len(r.Goal) > goalLimit {
		return ErrInvalid
	}
	if r.Kind != "chat" && r.Kind != "index" && r.Kind != "diagnosis" && r.Kind != "agent" && !referencedKind(r.Kind) {
		return fmt.Errorf("%w: unsupported run kind", ErrInvalid)
	}
	if referencedKind(r.Kind) {
		if !safeID.MatchString(r.ReferenceID) || r.ReferenceGeneration < 0 {
			return fmt.Errorf("%w: evaluation reference required", ErrInvalid)
		}
	} else if r.ReferenceID != "" || r.ReferenceGeneration != 0 {
		return fmt.Errorf("%w: unsupported task reference", ErrInvalid)
	}
	return nil
}
func (m *Manager) createRun(r Run, status string, admission ...*agentAdmission) (Run, error) {
	if r.ID == "" {
		r.ID = newID()
	}
	if r.WorkspaceID == "" {
		r.WorkspaceID = "local"
	}
	if e := validateRun(r); e != nil {
		return Run{}, e
	}
	ws, e := m.workspace(r.WorkspaceID)
	if e != nil {
		return Run{}, e
	}
	r.Project = &RunProject{Path: ws.ProjectPath, ID: ws.ProjectID}
	if (r.Kind == "chat" || r.Kind == "agent") && r.SessionID != "" {
		id, bound, err := m.sessionModel(r.WorkspaceID, r.SessionID)
		if err != nil {
			return Run{}, err
		}
		if bound && r.ModelID != id {
			return Run{}, fmt.Errorf("%w: 会话模型已变化，请刷新后重试", ErrConflict)
		}
	}
	if _, e := m.run(r.ID); e == nil {
		return Run{}, ErrConflict
	} else if !errors.Is(e, ErrNotFound) {
		return Run{}, e
	}
	r.Status = status
	r.Phase = status
	r.Error = ""
	r.Result = json.RawMessage("null")
	r.CreatedAt = now()
	r.UpdatedAt = r.CreatedAt
	tx, e := m.db.Begin()
	if e != nil {
		return Run{}, e
	}
	defer tx.Rollback()
	if e = writeRun(tx, r); e != nil {
		return Run{}, e
	}
	if len(admission) > 0 && admission[0] != nil {
		a := admission[0]
		if _, e = tx.Exec("INSERT INTO agent_sessions(run_id,input,binding,model_hash) VALUES(?,?,?,?)", r.ID, []byte(a.input), a.binding, a.modelHash); e != nil {
			return Run{}, e
		}
		if a.team != nil {
			if e = writeCollaboration(tx, r.ID, a.team); e != nil {
				return Run{}, e
			}
		}
	}
	if e = writeEvent(tx, r.ID, status, "", json.RawMessage("null")); e != nil {
		return Run{}, e
	}
	if e = tx.Commit(); e != nil {
		return Run{}, e
	}
	return r, nil
}
func (m *Manager) transition(r Run, phase, message string, data json.RawMessage) error {
	r.UpdatedAt = now()
	tx, e := m.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if e = writeRun(tx, r); e != nil {
		return e
	}
	if e = writeEvent(tx, r.ID, phase, message, data); e != nil {
		return e
	}
	return tx.Commit()
}

func (m *Manager) Register(kind, lane string, handler Handler) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if (kind != "chat" && kind != "index" && kind != "diagnosis" && kind != "agent") || m.queues[lane] == nil || handler == nil {
		panic("invalid workspace worker registration")
	}
	m.registrations[kind] = registration{lane: lane, handler: handler}
}
func (m *Manager) RegisterReferenced(kind, lane string, handler Handler, cancel CancellationHook) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || !referencedKind(kind) || lane != "background" || handler == nil || cancel == nil {
		panic("invalid referenced workspace worker registration")
	}
	m.registrations[kind] = registration{lane: lane, handler: handler, cancel: cancel}
}
func (m *Manager) Submit(workspaceID, kind, title string, input json.RawMessage) (Run, error) {
	if referencedKind(kind) {
		return Run{}, fmt.Errorf("%w: evaluation requires typed reference", ErrInvalid)
	}
	return m.submit(workspaceID, kind, title, TaskReference{}, input)
}
func (m *Manager) SubmitReferenced(workspaceID, kind, title string, reference TaskReference, input json.RawMessage) (Run, error) {
	if !referencedKind(kind) || !safeID.MatchString(reference.ID) || reference.Generation < 0 {
		return Run{}, ErrInvalid
	}
	return m.submit(workspaceID, kind, title, reference, input)
}
func (m *Manager) submit(workspaceID, kind, title string, reference TaskReference, input json.RawMessage) (Run, error) {
	if len(input) == 0 {
		input = json.RawMessage("null")
	}
	if len(input) > maxResultBytes || !json.Valid(input) {
		return Run{}, ErrInvalid
	}
	// Resolve outside m.mu: Gateway resolution reads this Manager. Retain the
	// actual configuration in memory because an ID can be edited while queued.
	var withModel func(context.Context) context.Context
	var team *collab.State
	var projectBinding string
	if kind == "agent" {
		if prior, found, err := m.collaborationReceipt(workspaceID, input); err != nil || found {
			return prior, err
		}
		m.mu.Lock()
		resolver := m.modelResolver
		roles := m.roleResolver
		m.mu.Unlock()
		if resolver != nil {
			var source struct {
				SessionID string `json:"session_id"`
				ModelID   string `json:"model_id"`
			}
			if json.Unmarshal(input, &source) != nil {
				return Run{}, ErrInvalid
			}
			id, modelSnapshot, err := resolver(workspaceID, source.SessionID, source.ModelID)
			if err != nil {
				return Run{}, fmt.Errorf("%w: 模型不可用或会话绑定已变化", ErrInvalid)
			}
			withModel = modelSnapshot
			var fields map[string]json.RawMessage
			if json.Unmarshal(input, &fields) != nil || fields == nil {
				return Run{}, ErrInvalid
			}
			fields["model_id"], _ = json.Marshal(id)
			input, _ = json.Marshal(fields)
		}
		var err error
		team, projectBinding, err = resolveCollaboration(workspaceID, input, roles)
		if err != nil {
			return Run{}, fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Run{}, ErrClosed
	}
	reg, ok := m.registrations[kind]
	if !ok || reg.handler == nil {
		return Run{}, fmt.Errorf("%w: unregistered task kind", ErrInvalid)
	}
	if referencedKind(kind) && reg.cancel == nil {
		return Run{}, ErrCancellationUnavailable
	}
	q := m.queues[reg.lane]
	if workspaceID == "" {
		workspaceID = "local"
	}
	ws, e := m.workspace(workspaceID)
	if e != nil {
		return Run{}, e
	}
	spec := Run{WorkspaceID: workspaceID, Kind: kind, Title: title, ReferenceID: reference.ID, ReferenceGeneration: reference.Generation}
	if kind == "agent" {
		var source struct {
			SessionID   string `json:"session_id"`
			ModelID     string `json:"model_id"`
			DisplayGoal string `json:"display_goal"`
		}
		if json.Unmarshal(input, &source) != nil {
			return Run{}, ErrInvalid
		}
		spec.SessionID = source.SessionID
		spec.ModelID = source.ModelID
		spec.Goal = strings.TrimSpace(source.DisplayGoal)
		if source.SessionID != "" {
			id, bound, err := m.sessionModel(workspaceID, source.SessionID)
			if err != nil {
				return Run{}, err
			}
			if bound {
				if source.ModelID != "" && source.ModelID != id {
					return Run{}, fmt.Errorf("%w: 会话模型已变化，请刷新后重试", ErrConflict)
				}
				spec.ModelID = id
				var fields map[string]json.RawMessage
				if json.Unmarshal(input, &fields) != nil {
					return Run{}, ErrInvalid
				}
				fields["model_id"], _ = json.Marshal(id)
				input, _ = json.Marshal(fields)
			}
		}
	}
	var admission *agentAdmission
	if kind == "agent" {
		var v struct {
			Version   int    `json:"engine_version"`
			RequestID string `json:"request_id"`
			Binding   string `json:"authorized_binding_id"`
			Mode      string `json:"mode"`
		}
		if err := json.Unmarshal(input, &v); err != nil {
			return Run{}, ErrInvalid
		}
		if v.Version != 0 && v.Version != 1 && v.Version != 2 {
			return Run{}, ErrInvalid
		}
		if v.Version == 2 {
			if err := validateAgentBudget(input); err != nil {
				return Run{}, err
			}
			if v.Mode != "auto" && v.Mode != "review" {
				return Run{}, ErrInvalid
			}
			if team != nil {
				spec.CollaborationMode = team.Mode
				if projectBinding != ws.ProjectBindingID {
					return Run{}, fmt.Errorf("%w: 协作项目已变化", ErrConflict)
				}
			}
			if spec.readOnlyTeam() {
				if v.Binding != "" {
					return Run{}, ErrInvalid
				}
				v.Binding = ws.ProjectBindingID
			} else {
				if v.Binding == "" || ws.ProjectBindingID != v.Binding {
					return Run{}, ErrInvalid
				}
				if err := m.checkGrantLocked(ws); err != nil {
					return Run{}, err
				}
			}
			if v.RequestID != "" {
				if !safeID.MatchString(v.RequestID) {
					return Run{}, ErrInvalid
				}
				spec.ID = agentSubmissionID(workspaceID, v.RequestID)
				if old, err := m.run(spec.ID); err == nil {
					var prior []byte
					if e = m.db.QueryRow("SELECT input FROM agent_sessions WHERE run_id=?", spec.ID).Scan(&prior); e != nil {
						return Run{}, e
					}
					if !sameSubmission(prior, input) {
						return Run{}, fmt.Errorf("%w: 提交标识已绑定到不同任务", ErrConflict)
					}
					return old, nil
				} else if !errors.Is(err, ErrNotFound) {
					return Run{}, err
				}
			}
			spec.EngineVersion = 2
			spec.Generation = 1
			fingerprint := ""
			if withModel != nil {
				fingerprint = AgentModelFingerprint(withModel(context.Background()))
			}
			if team != nil && fingerprint != team.Roles[0].Fingerprint {
				return Run{}, fmt.Errorf("%w: 主控配置已变化", ErrConflict)
			}
			admission = &agentAdmission{input: input, binding: v.Binding, modelHash: fingerprint, team: team}
		}
	}
	if len(q) == cap(q) {
		return Run{}, ErrBusy
	}
	r, e := m.createRun(spec, "queued", admission)
	if e != nil {
		return Run{}, e
	}
	q <- job{run: r, ws: ws, input: append(json.RawMessage(nil), input...), handler: reg.handler, withModel: withModel}
	return r, nil
}

type runIDKey struct{}
type referenceKey struct{}

func RunID(ctx context.Context) string { id, _ := ctx.Value(runIDKey{}).(string); return id }
func Reference(ctx context.Context) TaskReference {
	reference, _ := ctx.Value(referenceKey{}).(TaskReference)
	return reference
}
func (m *Manager) execution(ctx context.Context, r Run, release func()) *Execution {
	id := r.ID
	ctx = context.WithValue(ctx, runIDKey{}, id)
	ctx = context.WithValue(ctx, agentGenerationKey{}, r.Generation)
	ctx = context.WithValue(ctx, referenceKey{}, TaskReference{ID: r.ReferenceID, Generation: r.ReferenceGeneration})
	ctx, cancel := context.WithCancel(ctx)
	ex := &Execution{ID: id, manager: m, ctx: ctx, cancel: cancel, release: release}
	m.executions[id] = ex
	if r.EngineVersion != 2 {
		ex.stopWatch = context.AfterFunc(ctx, func() { m.stop(id, ctx.Err()) })
	}
	return ex
}
func (m *Manager) Start(ctx context.Context, spec Run) (context.Context, *Execution, error) {
	if referencedKind(spec.Kind) {
		return nil, nil, fmt.Errorf("%w: evaluation requires queued referenced submission", ErrInvalid)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if e := ctx.Err(); e != nil {
		return nil, nil, e
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, nil, ErrClosed
	}
	// Reject replay before capacity errors so duplicate requests are unambiguous.
	if spec.ID != "" {
		if _, e := m.run(spec.ID); e == nil {
			return nil, nil, ErrConflict
		} else if !errors.Is(e, ErrNotFound) {
			return nil, nil, e
		}
	}
	slots := m.slots["chat"]
	select {
	case slots <- struct{}{}:
	default:
		return nil, nil, ErrBusy
	}
	r, e := m.createRun(spec, "running")
	if e != nil {
		<-slots
		return nil, nil, e
	}
	ex := m.execution(ctx, r, func() { <-slots })
	return ex.ctx, ex, nil
}
func (m *Manager) worker(lane string) {
	defer m.workers.Done()
	q, slots := m.queues[lane], m.slots[lane]
	for {
		var j job
		select {
		case <-m.ctx.Done():
			return
		case j = <-q:
		}
		select {
		case <-m.ctx.Done():
			return
		case slots <- struct{}{}:
		}
		m.mu.Lock()
		if m.closed {
			m.mu.Unlock()
			<-slots
			return
		}
		r, e := m.waitRunLocked(m.ctx, j.run.ID)
		if e != nil || r.Status != "queued" || j.run.Generation != r.Generation {
			m.mu.Unlock()
			<-slots
			continue
		}
		r.Status = "running"
		r.Phase = "running"
		e = m.transition(r, "running", "", json.RawMessage("null"))
		if e != nil {
			m.mu.Unlock()
			<-slots
			continue
		}
		ex := m.execution(m.ctx, r, func() { <-slots })
		m.mu.Unlock()
		func() {
			defer func() {
				if recovered := recover(); recovered != nil {
					ex.Finish(nil, errors.New("task handler panicked"))
				}
			}()
			ctx := ex.ctx
			if j.withModel != nil {
				ctx = j.withModel(ctx)
			}
			result, err := j.handler(ctx, j.ws, j.input, ex.Emit)
			ex.Finish(result, err)
		}()
	}
}
func (ex *Execution) Emit(phase, message string, data any) {
	b, e := json.Marshal(data)
	if e != nil || len(b) > maxEventBytes {
		b = json.RawMessage(`{"omitted":true}`)
	}
	m := ex.manager
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	r, e := m.waitRunLocked(m.ctx, ex.ID)
	if e != nil || terminal(r.Status) {
		return
	}
	r.Phase = bounded(phase, 128)
	if e = m.transition(r, r.Phase, message, b); e != nil {
		ex.cancel()
	}
}
func (ex *Execution) Finish(result any, taskErr error) error {
	defer ex.once.Do(func() {
		if ex.stopWatch != nil {
			ex.stopWatch()
		}
		ex.cancel()
		ex.release()
	})
	m := ex.manager
	// A referenced task may not bypass durable cancellation through a handler's
	// context.Canceled return or its execution watcher.
	if generation, _ := ex.ctx.Value(agentGenerationKey{}).(int64); generation == 0 && (errors.Is(ex.ctx.Err(), context.Canceled) || errors.Is(taskErr, context.Canceled)) {
		if _, e := m.stop(ex.ID, context.Canceled); e != nil {
			return e
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ErrClosed
	}
	r, e := m.waitRunLocked(m.ctx, ex.ID)
	if e != nil {
		return e
	}
	if r.EngineVersion == 2 && (r.Status != "running" || m.executions[ex.ID] != ex) {
		if m.executions[ex.ID] == ex {
			delete(m.executions, ex.ID)
		}
		return nil
	}
	if terminal(r.Status) {
		delete(m.executions, ex.ID)
		return nil
	}
	var validation error
	b, e := json.Marshal(result)
	if e != nil || len(b) > maxResultBytes {
		validation = fmt.Errorf("%w: task result is invalid or exceeds 2 MiB", ErrInvalid)
		taskErr = validation
		b = json.RawMessage("null")
	}
	r.Status = "completed"
	r.Error = ""
	r.Result = b
	if errors.Is(ex.ctx.Err(), context.Canceled) || errors.Is(taskErr, context.Canceled) {
		r.Status = "cancelled"
		r.Result = json.RawMessage("null")
	} else if wait := agentWaitState(taskErr); r.EngineVersion == 2 && wait != "" {
		r.Status = wait
		r.Error = bounded(taskErr.Error(), 4096)
	} else if taskErr != nil || ex.ctx.Err() != nil {
		r.Status = "failed"
		if taskErr == nil {
			taskErr = ex.ctx.Err()
		}
		r.Error = bounded(taskErr.Error(), 4096)
	}
	r.Phase = r.Status
	e = m.transition(r, r.Status, r.Error, json.RawMessage("null"))
	if e == nil {
		delete(m.executions, ex.ID)
	}
	if e != nil {
		return e
	}
	return validation
}
func (m *Manager) Cancel(id string) (Run, error) {
	return m.CancelContext(context.Background(), id)
}
func (m *Manager) CancelContext(ctx context.Context, id string) (Run, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	return m.stopContext(ctx, id, context.Canceled)
}
func (m *Manager) stop(id string, reason error) (Run, error) {
	return m.stopContext(context.Background(), id, reason)
}

// waitRunLocked returns with Manager.mu held, but never waits while holding it.
func (m *Manager) waitRunLocked(ctx context.Context, id string) (Run, error) {
	for {
		if m.closed {
			return Run{}, ErrClosed
		}
		op := m.pending[id]
		if op == nil {
			return m.run(id)
		}
		m.mu.Unlock()
		var err error
		select {
		case <-op.done:
		case <-ctx.Done():
			err = ctx.Err()
		}
		m.mu.Lock()
		if err != nil {
			return Run{}, err
		}
	}
}

func (m *Manager) stopContext(ctx context.Context, id string, reason error) (Run, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if e := ctx.Err(); e != nil {
		return Run{}, e
	}
	r, e := m.waitRunLocked(ctx, id)
	if e != nil {
		return Run{}, e
	}
	if terminal(r.Status) {
		return r, nil
	}
	if r.EngineVersion == 2 && (m.publications[r.WorkspaceID] == id || r.Phase == "publishing" || r.Phase == "agent_delivered") {
		return r, fmt.Errorf("%w: 正在写回，结束后可撤销本轮", ErrConflict)
	}
	if referencedKind(r.Kind) && !errors.Is(reason, context.DeadlineExceeded) {
		hook := m.registrations[r.Kind].cancel
		if hook == nil {
			return Run{}, ErrCancellationUnavailable
		}
		op := &cancellationOperation{done: make(chan struct{})}
		m.pending[id] = op
		m.operations.Add(1) // Close cannot begin waiting until mu is released.
		defer func() { delete(m.pending, id); close(op.done); m.operations.Done() }()
		request := Cancellation{RunID: r.ID, WorkspaceID: r.WorkspaceID, Kind: r.Kind, Reference: TaskReference{ID: r.ReferenceID, Generation: r.ReferenceGeneration}}
		m.mu.Unlock()
		e = callCancellationHook(ctx, hook, request)
		m.mu.Lock()
		if e != nil {
			return Run{}, e
		}
		if m.closed {
			return Run{}, ErrClosed
		}
		r, e = m.run(id)
		if e != nil {
			return Run{}, e
		}
		if terminal(r.Status) {
			return r, nil
		}
	}
	r.Status = "cancelled"
	if errors.Is(reason, context.DeadlineExceeded) {
		r.Status = "failed"
		r.Error = reason.Error()
	}
	r.Phase = r.Status
	r.Result = json.RawMessage("null")
	if e = m.transition(r, r.Phase, r.Error, json.RawMessage("null")); e != nil {
		return Run{}, e
	}
	if ex := m.executions[id]; ex != nil {
		ex.cancel()
	}
	return m.run(id)
}

func callCancellationHook(ctx context.Context, hook CancellationHook, request Cancellation) (err error) {
	defer func() {
		if recover() != nil {
			err = errors.New("task cancellation hook panicked")
		}
	}()
	return hook(ctx, request)
}
