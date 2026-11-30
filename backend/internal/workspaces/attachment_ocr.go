package workspaces

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type AttachmentOCRPage struct {
	Page      int    `json:"page"`
	Text      string `json:"text"`
	Truncated bool   `json:"truncated,omitempty"`
}

type AttachmentOCRResult struct {
	AttachmentID string              `json:"attachment_id"`
	Name         string              `json:"name"`
	SourceHash   string              `json:"source_hash"`
	Pages        []AttachmentOCRPage `json:"pages"`
	Truncated    bool                `json:"truncated,omitempty"`
}

type AttachmentOCROptions struct {
	MaxBytes  int
	Recognize func(context.Context, AttachmentRef, []byte) ([]AttachmentOCRPage, error)
}

const maxOCROfficeBytes = 100 << 20

func ocrOfficePart(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".docx":
		return "word/document.xml"
	case ".pptx":
		return "ppt/presentation.xml"
	}
	return ""
}

func validateOCROfficeFile(original io.ReaderAt, ref AttachmentRef) error {
	if ref.Size <= 0 || ref.Size > maxOCROfficeBytes {
		return fmt.Errorf("%w: DOCX 和 PPTX 附件最大为 100 MiB", ErrInvalid)
	}
	archive, err := zip.NewReader(original, int64(ref.Size))
	if err != nil {
		return fmt.Errorf("%w: 无法打开 DOCX 或 PPTX 附件", ErrInvalid)
	}
	part := ocrOfficePart(ref.Name)
	var manifest, primary bool
	for _, file := range archive.File {
		manifest = manifest || file.Name == "[Content_Types].xml"
		primary = primary || file.Name == part
	}
	if !manifest || !primary {
		return fmt.Errorf("%w: 附件内容与 DOCX 或 PPTX 格式不符", ErrInvalid)
	}
	return nil
}

func supportsAttachmentOCR(ref AttachmentRef) bool {
	return ref.ImageType == "image/png" || ref.ImageType == "image/jpeg" ||
		strings.EqualFold(filepath.Ext(ref.Name), ".pdf") || ocrOfficePart(ref.Name) != ""
}

func checkOCRAttachment(ref AttachmentRef, maxBytes int) error {
	if !supportsAttachmentOCR(ref) {
		return fmt.Errorf("%w: DeepSeek OCR 支持 PNG、JPEG、PDF、DOCX 和 PPTX 附件", ErrInvalid)
	}
	if ref.Size <= 0 || ref.Size > maxBytes {
		return fmt.Errorf("%w: 附件超出 DeepSeek OCR 大小限制（%d MiB）", ErrInvalid, maxBytes>>20)
	}
	return nil
}

func (m *Manager) OCRAttachmentInfo(ctx context.Context, workspaceID, sessionID, id string, maxBytes int) (AttachmentRef, error) {
	ref, _, _, err := m.ocrAttachment(ctx, workspaceID, sessionID, id, maxBytes)
	return ref, err
}

func (m *Manager) ocrAttachment(ctx context.Context, workspaceID, sessionID, id string, maxBytes int) (AttachmentRef, Workspace, savedAttachment, error) {
	var ref AttachmentRef
	ws, records, err := m.attachmentSnapshots(ctx, attachmentScope{WorkspaceID: workspaceID, SessionID: sessionID}, []string{id}, false)
	if err != nil {
		return ref, ws, savedAttachment{}, err
	}
	record := records[0]
	if err := json.Unmarshal(record.metadata, &ref); err != nil || ref.ID != id {
		return AttachmentRef{}, ws, record, fmt.Errorf("%w: OCR 附件记录无效", ErrInvalid)
	}
	if err := checkOCRAttachment(ref, maxBytes); err != nil {
		return AttachmentRef{}, ws, record, err
	}
	if record.diskBacked && !m.attachmentFileExists(id) {
		return AttachmentRef{}, ws, record, fmt.Errorf("%w: OCR 附件原件不可用，请重新选择文件", ErrNotFound)
	}
	return ref, ws, record, nil
}

// ReadOCRAttachment verifies the original bytes before a caller can upload
// them and rechecks the project and attachment after reading on a slow disk.
func (m *Manager) ReadOCRAttachment(ctx context.Context, workspaceID, sessionID, id string, maxBytes int) (AttachmentRef, []byte, error) {
	ref, ws, record, err := m.ocrAttachment(ctx, workspaceID, sessionID, id, maxBytes)
	if err != nil {
		return AttachmentRef{}, nil, err
	}
	data, err := m.attachmentOriginal(ctx, record, ref, maxBytes)
	if err != nil {
		return AttachmentRef{}, nil, err
	}
	_, current, latest, err := m.ocrAttachment(ctx, workspaceID, sessionID, id, maxBytes)
	if err != nil {
		return AttachmentRef{}, nil, err
	}
	if current.ProjectPath != ws.ProjectPath || !bytes.Equal(record.metadata, latest.metadata) {
		return AttachmentRef{}, nil, fmt.Errorf("%w: OCR 附件已变化，请重新选择文件", ErrConflict)
	}
	return ref, data, nil
}

func (m *Manager) attachmentOriginal(ctx context.Context, record savedAttachment, ref AttachmentRef, maxBytes int) ([]byte, error) {
	if ref.Size <= 0 || ref.Size > maxBytes {
		return nil, ErrInvalid
	}
	var data []byte
	if record.diskBacked {
		file, err := os.Open(m.attachmentPath(ref.ID))
		if err != nil {
			return nil, fmt.Errorf("%w: 附件文件缺失，请重新选择", ErrNotFound)
		}
		defer file.Close()
		// Limit allocation to the validated recorded size, plus one byte to
		// detect replacement with a larger file.
		data = make([]byte, ref.Size+1)
		size, err := io.ReadFull(file, data)
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return nil, fmt.Errorf("无法读取附件原件")
		}
		data = data[:size]
	} else {
		err := m.db.QueryRowContext(ctx, "SELECT original FROM chat_attachments WHERE id=?", ref.ID).Scan(&data)
		if err != nil {
			return nil, err
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(data) != ref.Size || fmt.Sprintf("%x", sha256.Sum256(data)) != ref.SourceHash {
		return nil, fmt.Errorf("%w: 附件已变化，请重新选择", ErrConflict)
	}
	return data, nil
}

func (c *AttachmentContext) appendOCR(workspaceID string, ref AttachmentRef, terms []string, pages []AttachmentOCRPage) {
	// Keep two ranked excerpts per attachment. Larger OCR windows preserve
	// the surrounding lines on dense pages without overflowing citation limits.
	matches := attachmentMatches{terms: terms, limit: 2}
	truncated := false
	for _, page := range pages {
		splitter := attachmentSplitter{page: page.Page, chunkRunes: 1400, yield: matches.add}
		for _, r := range page.Text {
			splitter.write(r)
		}
		splitter.flush()
		truncated = truncated || page.Truncated
	}
	addCitation := func(page int, text string) {
		c.Citations = append(c.Citations, AttachmentCitation{
			ID: fmt.Sprintf("F%d", len(c.Citations)+1), Kind: "attachment", WorkspaceID: workspaceID,
			AttachmentID: ref.ID, Title: ref.Name, SourceHash: ref.SourceHash, OCR: true, Page: page, Excerpt: text,
		})
	}
	if len(matches.hits) == 0 {
		addCitation(0, "未识别到可用文字。")
	}
	for _, match := range matches.hits {
		addCitation(match.section.Page, match.section.Text)
	}
	if truncated {
		c.Citations[len(c.Citations)-1].Excerpt += "\n部分页面的识别结果达到服务商输出上限。"
	}
}
