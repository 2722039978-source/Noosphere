package host

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image/png"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/noosphere/backend/internal/agent/contract"
)

const (
	maxFileSize        = 200 << 20
	maxTreeBytes int64 = 2 << 30
	maxEntries         = 50000
)

var errSecret = errors.New("file contains credential-like content")
var secretText = regexp.MustCompile(`(?i)-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|(?:sk-|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{14,}|Bearer[ \t]+[a-z0-9._/-]{12,}|["']?(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?[ \t]*[:=][ \t]*["'][a-z0-9+_./=-]{8,}["']`)

// Internal files, host credentials, installed dependencies and build caches are never copied into the runner.
func allowedDotEntry(p string) bool {
	switch p {
	case ".github", ".gitignore", ".gitattributes", ".editorconfig",
		".prettierrc", ".prettierrc.json", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", ".prettierrc.yml", ".prettierrc.yaml", ".prettierignore",
		".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yml", ".eslintrc.yaml", ".eslintignore",
		".stylelintrc", ".stylelintrc.json", ".stylelintrc.yml", ".stylelintrc.yaml",
		".nvmrc", ".node-version", ".python-version", ".ruby-version", ".tool-versions",
		".browserslistrc", ".oxlintrc.json", ".oxlintrc.staged.json",
		".golangci.yml", ".golangci.yaml", ".flake8", ".clang-format", ".dockerignore", ".jscpd.json":
		return true
	}
	return false
}

func eligible(name string) bool {
	if name == "." || !fs.ValidPath(name) || len(name) > 1024 || strings.ContainsAny(name, "\\:\x00") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		p := strings.ToLower(part)
		if !filepath.IsLocal(part) || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") {
			return false
		}
		if strings.HasPrefix(p, ".") && !allowedDotEntry(p) {
			return false
		}
		switch p {
		case "node_modules", "vendor", "__pycache__", "target", "venv", "models.yaml", "models.yml", "credentials", "credentials.json", "secrets.json", "id_rsa", "id_ed25519", "id_dsa", "id_ecdsa", "kubeconfig":
			return false
		}
		if strings.Contains(p, "credential") || strings.Contains(p, "secret") {
			return false
		}
		switch path.Ext(p) {
		case ".pem", ".p12", ".pfx", ".key", ".kdbx", ".gguf", ".safetensors":
			return false
		}
	}
	return true
}

// ValidatePath checks the same path eligibility rules as draft operations.
func (d *Draft) ValidatePath(name string) error {
	if !eligible(name) {
		return errors.New("路径超出工作区范围或属于受保护文件")
	}
	return nil
}

func checkedRoot(dir string) (*os.Root, error) {
	if !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("project path must be absolute")
	}
	canonical, err := filepath.EvalSymlinks(dir)
	if err != nil || filepath.Clean(dir) != canonical {
		return nil, fmt.Errorf("project path moved or contains a link")
	}
	info, err := os.Lstat(canonical)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("project is not a real directory")
	}
	root, err := os.OpenRoot(canonical)
	if err != nil {
		return nil, err
	}
	live, err := root.Stat(".")
	if err != nil || !os.SameFile(info, live) {
		root.Close()
		return nil, fmt.Errorf("project changed while opening")
	}
	return root, nil
}

func RootIdentity(dir string) (string, error) {
	r, err := checkedRoot(dir)
	if err != nil {
		return "", err
	}
	defer r.Close()
	return dirID(r, ".")
}

func dirID(r *os.Root, name string) (string, error) {
	f, err := r.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("invalid directory %q", name)
	}
	id, _, err := identity(f)
	return id, err
}

// Pin an inspected directory and compare each component before descending.
func parentAt(r *os.Root, name string) (*os.Root, error) {
	if !eligible(name) {
		return nil, fmt.Errorf("ineligible workspace path %q", name)
	}
	cur, err := r.OpenRoot(".")
	if err != nil {
		return nil, err
	}
	parts := strings.Split(name, "/")
	for _, part := range parts[:len(parts)-1] {
		entry, err := cur.Lstat(part)
		if err != nil {
			cur.Close()
			return nil, err
		}
		if !entry.IsDir() || entry.Mode()&os.ModeSymlink != 0 {
			cur.Close()
			return nil, fmt.Errorf("linked or invalid parent of %q", name)
		}
		n, err := cur.OpenRoot(part)
		if err == nil {
			var actual os.FileInfo
			actual, err = n.Stat(".")
			if err == nil && !os.SameFile(actual, entry) {
				err = fmt.Errorf("directory changed for %q", name)
			}
			if err == nil {
				_, err = dirID(n, ".")
			}
		}
		cur.Close()
		if err != nil {
			if n != nil {
				n.Close()
			}
			return nil, err
		}
		cur = n
	}
	return cur, nil
}

type version struct {
	Hash   string      `json:"hash"`
	ID     string      `json:"id"`
	Parent string      `json:"parent"`
	Size   int64       `json:"size"`
	Mode   os.FileMode `json:"mode"`
}

func sameContent(a, b version) bool { return a.Hash == b.Hash && a.Mode == b.Mode && a.Size == b.Size }
func sameVersion(a, b version) bool { return sameContent(a, b) && a.ID == b.ID && a.Parent == b.Parent }

type checkedStream struct {
	ctx  context.Context
	out  io.Writer
	tail []byte
}

func (s *checkedStream) Write(buf []byte) (int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	joined := append(s.tail, buf...)
	if secretText.Match(joined) {
		return 0, errSecret
	}
	s.tail = bytes.Clone(joined[max(0, len(joined)-512):])
	return s.out.Write(buf)
}

// inspect reads only a single-linked, regular file via its checked parent.
// A zero version is absence. Errors may never be interpreted as absence.
func inspect(ctx context.Context, r *os.Root, name string, out io.Writer) (version, error) {
	var v version
	parent, err := parentAt(r, name)
	if errors.Is(err, fs.ErrNotExist) {
		return v, nil
	}
	if err != nil {
		return v, err
	}
	defer parent.Close()
	leaf := path.Base(name)
	info, err := parent.Lstat(leaf)
	if errors.Is(err, fs.ErrNotExist) {
		return v, nil
	}
	if err != nil {
		return v, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxFileSize {
		return v, fmt.Errorf("unsupported file or over %d MiB: %s", maxFileSize>>20, name)
	}
	f, err := parent.OpenFile(leaf, os.O_RDONLY|readFlags, 0)
	if err != nil {
		return v, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return v, fmt.Errorf("file changed: %s", name)
	}
	id, links, err := identity(f)
	if err != nil {
		return v, err
	}
	if links != 1 {
		return v, fmt.Errorf("linked file %s", name)
	}
	hasher := sha256.New()
	if out == nil {
		out = io.Discard
	}
	n, err := io.Copy(&checkedStream{ctx: ctx, out: io.MultiWriter(hasher, out)}, io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return v, err
	}
	live, err := parent.Lstat(leaf)
	if err != nil || !os.SameFile(info, live) || info.ModTime() != live.ModTime() || live.Size() != n || n != info.Size() || live.Mode() != info.Mode() {
		return v, fmt.Errorf("file changed during read: %s", name)
	}
	pid, err := dirID(parent, ".")
	if err != nil {
		return v, err
	}
	return version{Hash: hex.EncodeToString(hasher.Sum(nil)), ID: id, Parent: pid, Size: n, Mode: info.Mode().Perm()}, nil
}

type tree struct {
	Files map[string]version `json:"files"`
	Dirs  map[string]string  `json:"dirs"`
}

// Nonproject-controlled temp files live outside the writable draft and are renamed only after verification.
func (d *Draft) capture(ctx context.Context, r *os.Root, name string, save bool) (version, error) {
	if !save {
		return inspect(ctx, r, name, nil)
	}
	f, err := os.CreateTemp(d.blobs(), ".capture-")
	if err != nil {
		return version{}, err
	}
	defer os.Remove(f.Name())
	v, err := inspect(ctx, r, name, f)
	if err == nil && v.Hash != "" {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil || v.Hash == "" {
		return v, err
	}
	dest := filepath.Join(d.blobs(), v.Hash)
	if _, err := os.Stat(dest); errors.Is(err, fs.ErrNotExist) {
		if err = os.Rename(f.Name(), dest); err != nil {
			return version{}, err
		}
	} else if err != nil {
		return version{}, err
	}
	return v, nil
}

func (d *Draft) scan(ctx context.Context, r *os.Root, baseline, save bool, skip ...map[string]bool) (tree, error) {
	result := tree{Files: map[string]version{}, Dirs: map[string]string{}}
	var total int64
	var filters map[string]bool
	if baseline {
		filters = baselineFilters(ctx, r)
	}
	err := fs.WalkDir(r.FS(), ".", func(name string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if name == "." {
			return nil
		}
		if !eligible(name) {
			if e.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if len(skip) > 0 && skip[0][name] && !e.IsDir() {
			return nil
		}
		if len(result.Dirs)+len(result.Files) >= maxEntries {
			return fmt.Errorf("workspace exceeds %d entries", maxEntries)
		}
		if e.IsDir() {
			dir, err := parentAt(r, name+"/probe")
			if err != nil {
				return err
			}
			defer dir.Close()
			id, err := dirID(dir, ".")
			if err != nil {
				return err
			}
			result.Dirs[name] = id
			if filters[name] {
				return fs.SkipDir
			}
			return nil
		}
		if e.Type()&os.ModeSymlink != 0 || !e.Type().IsRegular() {
			if baseline {
				return nil
			}
			return fmt.Errorf("linked or special draft path %q", name)
		}
		v, err := d.capture(ctx, r, name, save)
		if errors.Is(err, errSecret) && baseline {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if v.Hash == "" {
			return fmt.Errorf("file vanished: %s", name)
		}
		total += v.Size
		if total > maxTreeBytes {
			return fmt.Errorf("workspace exceeds %d MiB", maxTreeBytes>>20)
		}
		result.Files[name] = v
		return nil
	})
	return result, err
}

type Change = contract.Change

func tempName() (string, error) {
	var b [12]byte
	_, err := rand.Read(b[:])
	return ".noosphere-" + hex.EncodeToString(b[:]), err
}
func ManifestDigest(changes []Change) string { return contract.ManifestDigest(changes) }
func changes(ops []operation) []Change {
	out := make([]Change, 0, len(ops))
	for _, op := range ops {
		out = append(out, op.Change)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}
func (d *Draft) Changes(ctx context.Context) ([]Change, error) {
	unlock, err := d.lock(ctx)
	if err != nil {
		return nil, err
	}
	defer unlock()
	j, err := d.load()
	if err != nil {
		return nil, err
	}
	if j.Status != "draft" || d.history {
		return changes(j.Actions), nil
	}
	ops, err := d.plan(ctx, j)
	if err != nil {
		return nil, err
	}
	return changes(ops), nil
}
func dirVersion(tr tree, rootID, name string) version {
	id := tr.Dirs[name]
	if id == "" {
		return version{}
	}
	parent := rootID
	if p := path.Dir(name); p != "." {
		parent = tr.Dirs[p]
	}
	return version{Hash: "directory", ID: id, Parent: parent}
}
func (d *Draft) plan(ctx context.Context, j *journal) ([]operation, error) {
	work, err := checkedRoot(d.WorkingDir())
	if err != nil {
		return nil, err
	}
	defer work.Close()
	current, err := d.scan(ctx, work, false, false)
	if err != nil {
		return nil, err
	}
	names := map[string]bool{}
	for p := range current.Files {
		names[p] = true
	}
	for p := range j.Base.Files {
		names[p] = true
	}
	for p := range current.Dirs {
		names[p] = true
	}
	for p := range j.Base.Dirs {
		names[p] = true
	}
	var ops []operation
	for p := range names {
		before, after := j.Base.Files[p], current.Files[p]
		dir := j.Base.Dirs[p] != "" || current.Dirs[p] != ""
		if dir {
			if before.Hash != "" || after.Hash != "" {
				return nil, fmt.Errorf("cannot replace a directory with a file or vice versa: %s", p)
			}
			before = dirVersion(j.Base, j.RootID, p)
			after = dirVersion(current, "", p)
		}
		if sameContent(before, after) {
			continue
		}
		c := Change{Path: p, Kind: "modified", IsDir: dir, BeforeHash: before.Hash, AfterHash: after.Hash, BeforeMode: before.Mode, AfterMode: after.Mode, BeforeSize: before.Size, Size: after.Size}
		if before.Hash == "" {
			c.Kind = "created"
		}
		if after.Hash == "" {
			c.Kind = "deleted"
		}
		if !dir {
			if after.Hash != "" {
				captured, err := d.capture(ctx, work, p, true)
				if err != nil {
					return nil, err
				}
				if !sameVersion(captured, after) {
					return nil, fmt.Errorf("draft changed during verification: %s", p)
				}
			}
			c.Diff = d.diff(before, after)
		}
		ops = append(ops, operation{Change: c, Before: before, After: after})
	}
	// Make parents before their children and remove directories after their contents.
	rank := func(op operation) int {
		if !op.Change.IsDir {
			return 1
		}
		if op.After.Hash == "" {
			return 2
		}
		return 0
	}
	sort.Slice(ops, func(i, k int) bool {
		a, b := ops[i], ops[k]
		if rank(a) != rank(b) {
			return rank(a) < rank(b)
		}
		if rank(a) == 2 {
			return a.Change.Path > b.Change.Path
		}
		return a.Change.Path < b.Change.Path
	})
	return ops, nil
}

func (d *Draft) diff(before, after version) string {
	if before.Size > 128<<10 || after.Size > 128<<10 {
		return ""
	}
	read := func(v version) ([]string, bool) {
		if v.Hash == "" {
			return nil, true
		}
		b, err := os.ReadFile(filepath.Join(d.blobs(), v.Hash))
		if err != nil || !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
			return nil, false
		}
		return strings.SplitAfter(string(b), "\n"), true
	}
	a, ok := read(before)
	if !ok {
		return ""
	}
	b, ok := read(after)
	if !ok {
		return ""
	}
	head := 0
	for head < min(len(a), len(b)) && a[head] == b[head] {
		head++
	}
	ai, bi := len(a), len(b)
	for ai > head && bi > head && a[ai-1] == b[bi-1] {
		ai--
		bi--
	}
	if ai == head && bi == head {
		return ""
	}
	var s strings.Builder
	fmt.Fprintf(&s, "@@ -%d,%d +%d,%d @@\n", head+1, ai-head, head+1, bi-head)
	for pass, lines := range [][]string{a[head:ai], b[head:bi]} {
		prefix := []string{"-", "+"}[pass]
		for _, line := range lines {
			if s.Len()+len(line) > 4096 {
				s.WriteString("… [diff truncated]\n")
				return s.String()
			}
			s.WriteString(prefix)
			s.WriteString(line)
			if !strings.HasSuffix(line, "\n") {
				s.WriteByte('\n')
			}
		}
	}
	return s.String()
}

// StorePreview keeps a renderer's checked PNG beside the original immutable
// artifact. It never adds generated thumbnails to the project change set.
func (d *Draft) StorePreview(ctx context.Context, data []byte) (string, error) {
	if d.history {
		return "", fmt.Errorf("historical delivery is read-only")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(data) == 0 || len(data) > 8<<20 {
		return "", fmt.Errorf("preview exceeds size limit")
	}
	info, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || info.Width < 1 || info.Height < 1 || int64(info.Width)*int64(info.Height) > 32<<20 {
		return "", fmt.Errorf("invalid preview dimensions")
	}
	h := sha256.Sum256(data)
	hash := hex.EncodeToString(h[:])
	dest := filepath.Join(d.blobs(), hash)
	f, err := os.CreateTemp(d.blobs(), ".preview-")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		return "", err
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	if err = os.Link(f.Name(), dest); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	return hash, syncPath(d.blobs())
}
