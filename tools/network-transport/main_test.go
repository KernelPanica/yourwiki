package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

type localTransport struct{}

func (localTransport) Lstat(p string) (os.FileInfo, error) { return os.Lstat(p) }
func (localTransport) Open(p string, flags int) (remoteFile, error) {
	return os.OpenFile(p, flags, 0600)
}
func (localTransport) List(p string) ([]os.FileInfo, error) {
	entries, e := os.ReadDir(p)
	if e != nil {
		return nil, e
	}
	out := []os.FileInfo{}
	for _, entry := range entries {
		i, e := entry.Info()
		if e != nil {
			return nil, e
		}
		out = append(out, i)
	}
	return out, nil
}
func (localTransport) Rename(a, b string, replace bool) error {
	if replace {
		return os.Rename(a, b)
	}
	if e := os.Link(a, b); e != nil {
		return e
	}
	return os.Remove(a)
}
func (localTransport) Remove(p string) error { return os.Remove(p) }
func (localTransport) Identity(i os.FileInfo) []string {
	return []string{strconv.FormatInt(i.Size(), 10), strconv.FormatInt(i.ModTime().UnixNano(), 10), "", ""}
}
func (localTransport) Close() error { return nil }
func fixture(t *testing.T) (request, *client) {
	t.Helper()
	root := t.TempDir()
	factories["sftp"] = func(context.Context, config) (transport, error) { return localTransport{}, nil }
	return request{Provider: "sftp", Config: config{Root: root}, Reference: "document.bin", OperationID: "11111111-1111-4111-8111-111111111111", Limit: maximum}, &client{localTransport{}, root}
}
func payload(t *testing.T, r *request, data string) {
	t.Helper()
	r.File = filepath.Join(t.TempDir(), "source")
	if e := os.WriteFile(r.File, []byte(data), 0600); e != nil {
		t.Fatal(e)
	}
	hash := sha256.Sum256([]byte(data))
	r.Target = target{hex.EncodeToString(hash[:]), int64(len(data))}
}
func TestReferences(t *testing.T) {
	for _, s := range []string{"../outside", "a//b", "a/./b", "a/../b", "a.", "a ", "a:b", `a\b`, "/unc", "a\x00b"} {
		if key(s, false) == nil {
			t.Fatalf("accepted %q", s)
		}
	}
	if key("nested/файл.bin", false) != nil {
		t.Fatal("valid unicode reference")
	}
}
func TestCreateReadReplaceAndLegacyBaseline(t *testing.T) {
	r, c := fixture(t)
	r.Action = "create"
	payload(t, &r, "original\x00bytes")
	value, unknown, e := execute(context.Background(), r, func() bool { return true })
	if e != nil || !unknown {
		t.Fatalf("create: %v", e)
	}
	p := value.(proof)
	if p.Digest != r.Target.Digest {
		t.Fatal("digest")
	}
	info, _ := os.Stat(c.full(r.Reference))
	legacy, _ := json.Marshal([]string{"network-v1", strconv.FormatInt(p.Size, 10), strconv.FormatInt(info.ModTime().Unix(), 10), "", "", "", p.Digest})
	r.Action = "replace"
	r.Baseline = string(legacy)
	payload(t, &r, "replacement")
	_, _, e = execute(context.Background(), r, func() bool { return true })
	if e != nil {
		t.Fatal(e)
	}
	actual, _ := os.ReadFile(c.full(r.Reference))
	if string(actual) != "replacement" {
		t.Fatal("wrong bytes")
	}
	r.Baseline = p.Fingerprint
	if _, _, e = execute(context.Background(), r, func() bool { return true }); e == nil {
		t.Fatal("stale baseline accepted")
	}
}
func TestCommitFenceAndCancellationPreserveOriginal(t *testing.T) {
	r, c := fixture(t)
	os.WriteFile(c.full(r.Reference), []byte("original"), 0600)
	p, e := scan(c, r.Reference, maximum, nil)
	if e != nil {
		t.Fatal(e)
	}
	r.Action = "replace"
	r.Baseline = p.Fingerprint
	payload(t, &r, "replacement")
	_, unknown, e := execute(context.Background(), r, func() bool { return false })
	if e == nil || unknown {
		t.Fatal("cancelled commit accepted")
	}
	if _, e = os.Stat(c.full(".yourwiki-delivery-" + r.OperationID)); !os.IsNotExist(e) {
		t.Fatal("staging not cleaned")
	}
	_, unknown, e = execute(context.Background(), r, func() bool { os.WriteFile(c.full(r.Reference), []byte("external"), 0600); return true })
	if e == nil || unknown {
		t.Fatal("fresh baseline not checked")
	}
	actual, _ := os.ReadFile(c.full(r.Reference))
	if string(actual) != "external" {
		t.Fatal("external edit overwritten")
	}
}
func TestSymlinkAndByteLimit(t *testing.T) {
	r, c := fixture(t)
	os.WriteFile(c.full(r.Reference), []byte("012345"), 0600)
	if _, e := scan(c, r.Reference, 2, nil); e == nil {
		t.Fatal("byte limit ignored")
	}
	os.Symlink(c.full(r.Reference), c.full("alias"))
	if _, e := c.validate("alias", false, false); e == nil {
		t.Fatal("symlink accepted")
	}
	os.Symlink(r.Config.Root, filepath.Join(t.TempDir(), "root"))
	bad := &client{localTransport{}, filepath.Join(t.TempDir(), "absent")}
	if _, e := bad.validate("", true, false); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("missing root accepted")
	}
}
