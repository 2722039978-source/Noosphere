package main

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/noosphere/backend/internal/agent"
	agentcore "github.com/noosphere/backend/internal/agent/core"
	"github.com/noosphere/backend/internal/collab"
	"github.com/noosphere/backend/internal/gateway"
	"github.com/noosphere/backend/internal/knowledge"
	"github.com/noosphere/backend/internal/workspaces"
)

// The turn fixes the purpose; only the executor can request an upload. Cache
// page excerpts after the protected tool has re-validated its exact approval.
func (r *teamRun) cacheOCR(tool *agentcore.ProtectedTool) {
	execute := tool.Execute
	tool.Reuse = func(ctx context.Context, raw json.RawMessage) (any, bool) {
		var args attachmentOCRArgs
		if effectArgs(raw, &args) != nil || args.Purpose == "" || args.Purpose != r.turn.OCRPurpose || !slices.Contains(r.turn.IDs, args.AttachmentID) {
			return nil, false
		}
		var result workspaces.AttachmentOCRResult
		for _, c := range r.State.Citations {
			if c.OCR && c.Attachment == args.AttachmentID {
				result.AttachmentID, result.SourceHash, result.Name = c.Attachment, c.Hash, c.Title
				result.Pages = append(result.Pages, workspaces.AttachmentOCRPage{Page: c.Page, Text: c.Excerpt})
			}
		}
		if len(result.Pages) == 0 || r.manager.CheckCollaborationAttachment(ctx, r.ws.ID, r.session, result.AttachmentID, result.SourceHash) != nil {
			return nil, false
		}
		return result, true
	}
	tool.Execute = func(ctx context.Context, raw json.RawMessage, scope string) (any, error) {
		if r.State.LocalOnly || r.turn.OCRPurpose == "" {
			return nil, workspaces.ErrConflict
		}
		if err := r.manager.CheckCollaboration(ctx, r.ws.ID, r.State.Instruction); err != nil {
			return nil, err
		}
		out, err := execute(r.before(ctx, r.State.Roles[1]), raw, scope)
		if err != nil {
			return nil, err
		}
		result, ok := out.(workspaces.AttachmentOCRResult)
		if !ok || len(result.Pages) == 0 {
			return nil, fmt.Errorf("未取得有效的 OCR 页面")
		}
		for _, p := range result.Pages {
			c := collab.Citation{ID: fmt.Sprintf("F%d", len(r.State.Citations)+1), Workspace: r.ws.ID, Project: r.ws.ProjectID, Material: "attachments", Kind: "attachment", OCR: true, Title: result.Name, Attachment: result.AttachmentID, Hash: result.SourceHash, Page: p.Page, Excerpt: collab.Redact(p.Text)}
			r.State.Citations = append(r.State.Citations, c)
		}
		return out, r.Save(ctx, r.State, "collaboration_ocr", nil)
	}
}

func (r *teamRun) materials(ctx context.Context) error {
	s := r.State
	lead := s.Roles[0]
	var items []collab.Citation
	add := func(c collab.Citation) {
		c.ID = fmt.Sprintf("F%d", len(items)+1)
		c.Workspace = r.ws.ID
		c.Project = r.ws.ProjectID
		c.Excerpt = collab.Redact(c.Excerpt)
		items = append(items, c)
	}
	// Reuse the frozen text set across attempts. Never persist image bytes.
	if s.MaterialsHash != "" && !lead.Has("images") {
		for _, c := range s.Citations {
			if c.Material == "attachments" && !c.OCR {
				if err := r.manager.CheckCollaborationAttachment(ctx, r.ws.ID, r.session, c.Attachment, c.Hash); err != nil {
					return err
				}
				add(c)
			}
		}
	} else if len(r.turn.IDs) > 0 {
		pixels := slices.ContainsFunc(s.Roles, func(b collab.Binding) bool { return b.Vision && b.Has("images") })
		if s.ExcerptsPerFile == 0 {
			window := 16384
			for _, role := range s.Roles {
				if role.Has("attachments") && role.Window > 0 {
					window = min(window, role.Window)
				}
			}
			s.ExcerptsPerFile = max(1, min(6, window/1600/len(r.turn.IDs)))
		}
		prepared, err := r.manager.PrepareTeamAttachments(ctx, r.ws.ID, r.session, r.turn, pixels && r.turn.OCRPurpose == "", s.ExcerptsPerFile)
		if err != nil {
			return err
		}
		r.Images = prepared.ImageURLs
		for _, c := range prepared.Citations {
			material := "attachments"
			if c.MediaType != "" && r.turn.OCRPurpose == "" {
				if !pixels {
					return fmt.Errorf("没有获准查看图片的视觉角色，请更换连接或移除图片")
				}
				material = "images"
			}
			if !lead.Has(material) {
				return fmt.Errorf("未授权主控接收附件或其衍生信息")
			}
			add(collab.Citation{Material: material, Kind: c.Kind, Title: c.Title, Attachment: c.AttachmentID, Hash: c.SourceHash, MediaType: c.MediaType, Start: c.StartLine, End: c.EndLine, Page: c.Page, Excerpt: c.Excerpt})
		}
	}
	for _, source := range r.config.Sources {
		view, err := agent.ReadProjectSource(ctx, r.ws, source.File, source.Start, source.End, source.Hash)
		if err != nil {
			return err
		}
		if !view.MatchesVersion {
			return fmt.Errorf("选中代码版本已变化，请重新选择 %s", source.File)
		}
		add(collab.Citation{Kind: "code", Material: "sources", File: view.File, Title: view.File, Start: view.StartLine, End: view.EndLine, Hash: view.SourceHash, Excerpt: view.Excerpt})
	}
	if lead.Has("index") || lead.Has("memory") {
		if r.knowledge == nil {
			return fmt.Errorf("本地检索服务不可用")
		}
		if s.MaterialsHash != "" {
			// Freeze retrieval across restarts. Revalidate every selected version below.
			for _, item := range s.Citations {
				if item.Material == "index" || item.Material == "memory" {
					add(item)
				}
			}
		} else {
			query := strings.TrimSpace(r.Goal)
			if len(query) > 16000 {
				query = string([]rune(query)[:4000])
			}
			found, err := r.knowledge.LocalContext(ctx, r.ws.ID, query, 8, lead.Has("memory"), lead.Has("index"))
			if err != nil {
				return err
			}
			for _, c := range found.Citations {
				material := "index"
				if c.Kind == "memory" {
					material = "memory"
				}
				if !lead.Has(material) {
					continue
				}
				add(collab.Citation{Material: material, Kind: c.Kind, Title: c.Title, File: c.File, Memory: c.MemoryID, Revision: c.Revision, Start: c.StartLine, End: c.EndLine, Hash: c.SourceHash, Excerpt: c.Excerpt})
			}
		}
	}
	digest := collab.Digest([]any{r.Goal, r.History, items})
	if s.MaterialsHash != "" && s.MaterialsHash != digest {
		return fmt.Errorf("任务资料版本已变化，请重新核对资料后发起")
	}
	for _, old := range s.Citations {
		if old.OCR {
			items = append(items, old)
		}
	}
	if items != nil {
		s.Citations = items
	}
	s.MaterialsHash = digest
	return nil
}

func (r *teamRun) recipient(ctx context.Context, b collab.Binding) (*gateway.ModelConfig, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m := r.manager
	current, err := m.Workspace(r.ws.ID)
	if err != nil || current.ProjectID != r.ws.ProjectID || current.ProjectBindingID != r.ws.ProjectBindingID || current.ProjectPath != r.ws.ProjectPath {
		return nil, workspaces.ErrConflict
	}
	id, ok, err := m.SessionModel(r.ws.ID, r.session)
	if err != nil || !ok || id != r.State.Roles[0].ID {
		return nil, fmt.Errorf("会话模型已变化，请恢复原连接")
	}
	var memory []knowledge.Memory
	for _, c := range r.State.Citations {
		if !b.Has(c.Material) {
			continue
		}
		switch c.Material {
		case "attachments", "images":
			if err = m.CheckCollaborationAttachment(ctx, r.ws.ID, r.session, c.Attachment, c.Hash); err != nil {
				return nil, err
			}
		case "memory":
			if memory == nil {
				memory, err = r.knowledge.List(r.ws.ID)
				if err != nil {
					return nil, err
				}
			}
			if !slices.ContainsFunc(memory, func(item knowledge.Memory) bool {
				return item.ID == c.Memory && item.Revision == c.Revision && item.Status == "confirmed" && item.InactiveReason == ""
			}) {
				return nil, fmt.Errorf("记忆已变化或不再有效")
			}
		case "sources", "index":
			start := max(1, c.Start)
			view, err := agent.ReadProjectSource(ctx, r.ws, c.File, start, start, c.Hash)
			if err != nil || c.Hash == "" || !view.MatchesVersion {
				return nil, fmt.Errorf("资料版本已变化：%s", c.File)
			}
		}
	}
	if r.State.LocalOnly && !b.Local || !b.Local && !b.AllowRemote {
		return nil, fmt.Errorf("未授权远程接收方")
	}
	return r.gateway.RoleModel(r.ws.ID, b.ID, b.Fingerprint)
}
