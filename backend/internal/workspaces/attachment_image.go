package workspaces

import (
	"context"
	"encoding/base64"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"path/filepath"
	"strings"
)

const maxImageBytes = 8 << 20

func imageType(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	}
	return ""
}
func validateImage(r io.Reader, ref AttachmentRef) error {
	if ref.Size <= 0 || ref.Size > maxImageBytes {
		return fmt.Errorf("%w: 图片最大为 8 MiB", ErrInvalid)
	}
	config, format, err := image.DecodeConfig(r)
	if err != nil || "image/"+format != ref.ImageType || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > 16000000 {
		return fmt.Errorf("%w: 无法读取图片，请使用 1600 万像素以内的 PNG 或 JPEG", ErrInvalid)
	}
	return nil
}
func (m *Manager) imageURL(ctx context.Context, record savedAttachment, ref AttachmentRef) (string, error) {
	data, err := m.attachmentOriginal(ctx, record, ref, maxImageBytes)
	if err != nil {
		return "", err
	}
	return "data:" + ref.ImageType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}
