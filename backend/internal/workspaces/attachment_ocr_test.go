package workspaces

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/noosphere/backend/internal/attachmentfile"
	"github.com/noosphere/backend/internal/ownedprocess"
)

func TestMain(m *testing.M) {
	ownedprocess.RunSupervisor()
	if len(os.Args) == 3 && os.Args[1] == attachmentfile.PDFWorkerFlag {
		if err := attachmentfile.RunPDFFileWorker(os.Args[2], os.Stdout); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func blankPDF() []byte {
	data := "%PDF-1.4\n"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> /Contents 4 0 R >>",
		"<< /Length 0 >>\nstream\n\nendstream",
	}
	positions := make([]int, 0, len(objects))
	for i, object := range objects {
		positions = append(positions, len(data))
		data += fmt.Sprintf("%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	offset := len(data)
	data += fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, position := range positions {
		data += fmt.Sprintf("%010d 00000 n \n", position)
	}
	data += fmt.Sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, offset)
	return []byte(data)
}

func TestScannedPDFStagesAndRequiresExplicitOCR(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "workspace.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	if err := os.MkdirAll(m.attachmentDir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "scan.pdf")
	data := blankPDF()
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	scope := attachmentScope{WorkspaceID: "local", SessionID: "session"}
	upload := attachmentUpload{attachmentScope: scope, ID: "scan", Name: "scan.pdf"}
	ref, err := m.stageAttachmentFile(t.Context(), upload, path, len(data))
	if err != nil || !ref.OCRRequired {
		t.Fatalf("scanned PDF staging failed: %+v %v", ref, err)
	}
	turn := AttachmentTurn{MessageID: "user", IDs: []string{ref.ID}, Question: "总额是多少"}
	local, err := m.PrepareModelAttachments(t.Context(), scope.WorkspaceID, scope.SessionID, turn, false)
	if err != nil || len(local.Citations) != 1 || !strings.Contains(local.Prompt(), "没有可提取的文字") {
		t.Fatalf("scanned PDF local preparation: %+v %v", local, err)
	}

	turn.OCRPurpose = "text_recognition"
	called := 0
	options := AttachmentOCROptions{
		MaxBytes: 100 << 20,
		Recognize: func(_ context.Context, got AttachmentRef, original []byte) ([]AttachmentOCRPage, error) {
			called++
			if got != ref || !bytes.Equal(data, original) {
				t.Fatal("OCR did not receive the verified PDF original")
			}
			return []AttachmentOCRPage{{Page: 1, Text: "总额 290 元"}}, nil
		},
	}
	_, err = m.PrepareModelAttachmentsWithOCR(t.Context(), scope.WorkspaceID, "other-session", turn, options)
	if !errors.Is(err, ErrNotFound) || called != 0 {
		t.Fatalf("cross-session OCR call=%d err=%v", called, err)
	}
	recognized, err := m.PrepareModelAttachmentsWithOCR(t.Context(), scope.WorkspaceID, scope.SessionID, turn, options)
	if err != nil || called != 1 || len(recognized.Citations) != 1 || recognized.Citations[0].Page != 1 ||
		recognized.Citations[0].SourceHash != ref.SourceHash || len(recognized.ImageURLs) != 0 || !strings.Contains(recognized.Prompt(), "总额 290 元") {
		t.Fatalf("OCR did not supply verified text evidence: %+v %v", recognized, err)
	}

	if err := os.WriteFile(m.attachmentPath(ref.ID), bytes.Repeat([]byte("!"), len(data)), 0600); err != nil {
		t.Fatal(err)
	}
	_, err = m.PrepareModelAttachmentsWithOCR(t.Context(), scope.WorkspaceID, scope.SessionID, turn, options)
	if !errors.Is(err, ErrConflict) || called != 1 {
		t.Fatalf("tampered attachment was not rejected before sending: call=%d err=%v", called, err)
	}
}

func TestExplicitOCRUsesOriginalImageForTextOnlyModel(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "workspace.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	scope := attachmentScope{WorkspaceID: "local", SessionID: "session"}
	ref, err := m.stageAttachment(t.Context(), attachmentUpload{attachmentScope: scope, ID: "image", Name: "a.png"}, raw.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	turn := AttachmentTurn{MessageID: "user", IDs: []string{ref.ID}, Question: "What does it say?"}
	if _, err := m.PrepareModelAttachments(t.Context(), scope.WorkspaceID, scope.SessionID, turn, false); !errors.Is(err, ErrInvalid) {
		t.Fatalf("ordinary image attachment bypassed vision gate: %v", err)
	}
	turn.OCRPurpose = "rich_layout_recognition"
	got, err := m.PrepareModelAttachmentsWithOCR(t.Context(), scope.WorkspaceID, scope.SessionID, turn, AttachmentOCROptions{
		MaxBytes: len(raw.Bytes()),
		Recognize: func(_ context.Context, got AttachmentRef, content []byte) ([]AttachmentOCRPage, error) {
			if got != ref || !bytes.Equal(raw.Bytes(), content) {
				t.Fatal("did not receive original legacy BLOB")
			}
			return []AttachmentOCRPage{{Page: 1, Text: "part recognition", Truncated: true}}, nil
		},
	})
	if err != nil || len(got.ImageURLs) != 0 || len(got.Citations) != 1 || !got.Citations[0].OCR || !strings.Contains(got.Prompt(), "part recognition") || !strings.Contains(got.Prompt(), "DeepSeek OCR") || !strings.Contains(got.Prompt(), "服务商输出上限") {
		t.Fatalf("text-only OCR image context=%+v err=%v", got, err)
	}
}

func TestOCROnlyOfficeFilesStageAsLocalAttachments(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	scope := attachmentScope{WorkspaceID: "local", SessionID: "session"}
	for _, name := range []string{"a.docx", "a.pptx"} {
		t.Run(name, func(t *testing.T) {
			var original bytes.Buffer
			archive := zip.NewWriter(&original)
			for _, part := range []string{"[Content_Types].xml", ocrOfficePart(name)} {
				if _, err := archive.Create(part); err != nil {
					t.Fatal(err)
				}
			}
			if err := archive.Close(); err != nil {
				t.Fatal(err)
			}
			ref, err := m.stageAttachment(t.Context(), attachmentUpload{attachmentScope: scope, ID: strings.ReplaceAll(name, ".", "-"), Name: name}, original.Bytes())
			if err != nil || !ref.OCRRequired {
				t.Fatalf("Office attachment failed to stage: %+v %v", ref, err)
			}
			got, raw, err := m.ReadOCRAttachment(t.Context(), scope.WorkspaceID, scope.SessionID, ref.ID, 100<<20)
			if err != nil || got != ref || !bytes.Equal(raw, original.Bytes()) {
				t.Fatalf("Office attachment failed verification: %+v %v", got, err)
			}
			if _, err := m.OCRAttachmentInfo(t.Context(), scope.WorkspaceID, scope.SessionID, ref.ID, 1); !errors.Is(err, ErrInvalid) {
				t.Fatalf("oversized OCR attachment accepted: %v", err)
			}
		})
	}
	if _, err := m.stageAttachment(t.Context(), attachmentUpload{attachmentScope: scope, ID: "bad", Name: "renamed.docx"}, []byte("plain text")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid Office attachment accepted: %v", err)
	}
}

func TestOCRCitationLimitPreservesNearbyDenseText(t *testing.T) {
	var context AttachmentContext
	for file := 1; file <= 3; file++ {
		name := fmt.Sprintf("scan-%d.pdf", file)
		context.appendOCR("local", AttachmentRef{ID: name, Name: name}, []string{"总金额"}, []AttachmentOCRPage{
			{Page: 1, Text: strings.Repeat("比较样式 ", 400)},
			{Page: 2, Text: strings.Repeat("正常内容 ", 250) + "总金额 290 元"},
		})
	}
	if len(context.Citations) != 6 || context.Citations[0].Page != 2 ||
		!strings.Contains(context.Citations[0].Excerpt, "总金额 290 元") || len(context.Citations[0].Excerpt) < 800 {
		t.Fatalf("expected six bounded OCR excerpts with nearby context, got %d", len(context.Citations))
	}
}

func TestOCRLeavesOversizedReadablePDFLocal(t *testing.T) {
	m, err := Open(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	scope := attachmentScope{WorkspaceID: "local", SessionID: "session"}
	// Use a smaller limit to exercise the same admission path with a small fixture.
	stage := func(ref AttachmentRef) {
		t.Helper()
		original := bytes.Repeat([]byte("x"), ref.Size)
		ref.SourceHash = fmt.Sprintf("%x", sha256.Sum256(original))
		evidence, err := encodeAttachmentSections([]attachmentfile.Section{{Page: 1, Text: "local PDF excerpt"}})
		if err != nil {
			t.Fatal(err)
		}
		ws, err := m.Workspace(scope.WorkspaceID)
		if err != nil {
			t.Fatal(err)
		}
		upload := attachmentUpload{attachmentScope: scope, ID: ref.ID, Name: ref.Name}
		if err := m.saveAttachment(t.Context(), upload, ws, ref, original, evidence, ""); err != nil {
			t.Fatal(err)
		}
	}
	stage(AttachmentRef{ID: "large", Name: "readable.pdf", Size: 80})
	stage(AttachmentRef{ID: "small", Name: "scan.pdf", Size: 10, OCRRequired: true})
	options := AttachmentOCROptions{
		MaxBytes: 20,
		Recognize: func(_ context.Context, ref AttachmentRef, original []byte) ([]AttachmentOCRPage, error) {
			if ref.ID != "small" || len(original) != 10 {
				t.Fatalf("unexpected externally processed attachment %s", ref.ID)
			}
			return []AttachmentOCRPage{{Page: 1, Text: "OCR PDF excerpt"}}, nil
		},
	}
	turn := AttachmentTurn{MessageID: "user", IDs: []string{"large", "small"}, OCRPurpose: "text_recognition"}
	got, err := m.PrepareModelAttachmentsWithOCR(t.Context(), scope.WorkspaceID, scope.SessionID, turn, options)
	if err != nil || len(got.Citations) != 2 || got.Citations[0].OCR || !got.Citations[1].OCR || !strings.Contains(got.Prompt(), "local PDF excerpt") {
		t.Fatalf("mixed local and OCR evidence: %+v %v", got, err)
	}
}
