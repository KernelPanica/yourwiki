// Private one-operation bridge. Credentials use stdin; file bytes use bounded private staging.
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const maximum int64 = 4 * 1024 * 1024 * 1024

var operation = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

type rejected string

func (e rejected) Error() string { return string(e) }
func invalid() error             { return rejected("PROVIDER_INVALID_REFERENCE") }
func key(value string, empty bool) error {
	if len(value) > 4096 || value == "" && !empty {
		return invalid()
	}
	if value == "" {
		return nil
	}
	for _, p := range strings.Split(value, "/") {
		if p == "" || p == "." || p == ".." || strings.HasSuffix(p, ".") || strings.HasSuffix(p, " ") {
			return invalid()
		}
		for _, r := range p {
			if r < 32 || strings.ContainsRune(`\:*?"<>|`, r) {
				return invalid()
			}
		}
	}
	return nil
}

type config struct {
	Host, Username, Password, Domain, Share, Root string
	Port                                          json.RawMessage
	HostKey                                       string `json:"host_key"`
	PrivateKey                                    string `json:"private_key"`
	KeyPassphrase                                 string `json:"key_passphrase"`
}

func (c config) port(fallback int) (int, error) {
	if len(c.Port) == 0 {
		return fallback, nil
	}
	n, e := strconv.Atoi(strings.Trim(string(c.Port), `"`))
	if e != nil || n < 1 || n > 65535 {
		return 0, invalid()
	}
	return n, nil
}

type proof struct {
	Fingerprint string `json:"fingerprint"`
	Digest      string `json:"digest"`
	Size        int64  `json:"size"`
}
type target struct {
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
}
type request struct {
	Provider, Action, Reference, File, Baseline string
	OperationID                                 string `json:"operationId"`
	Config                                      config
	Limit                                       int64
	Target                                      target
}
type remoteFile interface {
	io.Reader
	io.Writer
	io.Closer
	Sync() error
}
type transport interface {
	Lstat(string) (os.FileInfo, error)
	Open(string, int) (remoteFile, error)
	List(string) ([]os.FileInfo, error)
	Rename(string, string, bool) error
	Remove(string) error
	Identity(os.FileInfo) []string
	Close() error
}
type factory func(context.Context, config) (transport, error)

var factories = map[string]factory{}

type client struct {
	transport
	root string
}

func (c *client) full(ref string) string {
	if c.root == "" {
		return ref
	}
	if c.root == "/" {
		return "/" + ref
	}
	return path.Join(c.root, ref)
}
func unsafe(i os.FileInfo) bool { return i.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 }
func (c *client) validate(ref string, directory, missing bool) (os.FileInfo, error) {
	if e := key(ref, true); e != nil {
		return nil, e
	}
	full := c.full(ref)
	parts := strings.Split(strings.Trim(full, "/"), "/")
	current := ""
	if strings.HasPrefix(full, "/") {
		current = "/"
	}
	info, e := c.Lstat(current)
	if e != nil {
		return nil, e
	}
	if unsafe(info) {
		return nil, invalid()
	}
	for n, p := range parts {
		if p == "" {
			continue
		}
		current = path.Join(current, p)
		info, e = c.Lstat(current)
		if e != nil {
			if missing && n == len(parts)-1 && errors.Is(e, os.ErrNotExist) {
				return nil, nil
			}
			return nil, e
		}
		if unsafe(info) || n < len(parts)-1 && !info.IsDir() {
			return nil, invalid()
		}
	}
	if directory && !info.IsDir() || !directory && !info.Mode().IsRegular() {
		return nil, invalid()
	}
	return info, nil
}
func scan(c *client, ref string, limit int64, destination io.Writer) (proof, error) {
	before, e := c.validate(ref, false, false)
	if e != nil {
		return proof{}, e
	}
	if before.Size() > limit {
		return proof{}, rejected("PROVIDER_EXPORT_LIMIT")
	}
	f, e := c.Open(c.full(ref), os.O_RDONLY)
	if e != nil {
		return proof{}, e
	}
	defer f.Close()
	h := sha256.New()
	w := io.Writer(h)
	if destination != nil {
		w = io.MultiWriter(h, destination)
	}
	n, e := io.CopyBuffer(w, io.LimitReader(f, limit+1), make([]byte, 65536))
	if e != nil {
		return proof{}, e
	}
	if n > limit {
		return proof{}, rejected("PROVIDER_EXPORT_LIMIT")
	}
	after, e := c.validate(ref, false, false)
	if e != nil {
		return proof{}, e
	}
	a, _ := json.Marshal(c.Identity(before))
	b, _ := json.Marshal(c.Identity(after))
	if string(a) != string(b) || n != after.Size() {
		return proof{}, rejected("PROVIDER_CONFLICT")
	}
	digest := hex.EncodeToString(h.Sum(nil))
	identity := append([]string{"network-v2"}, c.Identity(after)...)
	identity = append(identity, digest)
	encoded, _ := json.Marshal(identity)
	return proof{string(encoded), digest, n}, nil
}
func matchesBaseline(c *client, ref string, p proof, expected string) bool {
	if p.Fingerprint == expected {
		return true
	}
	var old []string
	if json.Unmarshal([]byte(expected), &old) != nil || len(old) != 7 || old[0] != "network-v1" || old[1] != strconv.FormatInt(p.Size, 10) || old[6] != p.Digest {
		return false
	}
	info, e := c.validate(ref, false, false)
	if e != nil {
		return false
	}
	id := c.Identity(info)
	if old[3] != "" {
		return old[3] == id[1] && old[4] == id[2] && old[5] == id[3]
	}
	seconds, err := strconv.ParseFloat(old[2], 64)
	return err == nil && seconds == float64(info.ModTime().Unix())
}
func emit(v any) { _ = json.NewEncoder(os.Stdout).Encode(v) }
func execute(ctx context.Context, r request, commit func() bool) (result any, uncertain bool, err error) {
	factory := factories[r.Provider]
	if factory == nil {
		return nil, false, invalid()
	}
	t, e := factory(ctx, r.Config)
	if e != nil {
		return nil, false, e
	}
	defer t.Close()
	root := r.Config.Root
	if r.Provider == "sftp" {
		if root == "" {
			root = "/"
		}
		if !strings.HasPrefix(root, "/") {
			return nil, false, invalid()
		}
	} else {
		root = strings.ReplaceAll(strings.Trim(root, "/\\"), "\\", "/")
	}
	if e = key(strings.Trim(root, "/"), true); e != nil {
		return nil, false, e
	}
	c := &client{t, root}
	if _, e = c.validate("", true, false); e != nil {
		return nil, false, e
	}
	if e = key(r.Reference, r.Action == "probe" || r.Action == "list"); e != nil {
		return nil, false, e
	}
	switch r.Action {
	case "probe":
		return map[string]any{}, false, nil
	case "list":
		if _, e = c.validate(r.Reference, true, false); e != nil {
			return nil, false, e
		}
		items, e := c.List(c.full(r.Reference))
		if e != nil {
			return nil, false, e
		}
		if len(items) > 10000 {
			return nil, false, rejected("PROVIDER_EXPORT_LIMIT")
		}
		sort.Slice(items, func(i, j int) bool { return items[i].Name() < items[j].Name() })
		out := []map[string]any{}
		for _, i := range items {
			if key(i.Name(), false) != nil || strings.Contains(i.Name(), "/") {
				return nil, false, invalid()
			}
			if strings.HasPrefix(i.Name(), ".yourwiki-delivery-") || unsafe(i) || !i.IsDir() && !i.Mode().IsRegular() {
				continue
			}
			kind := "file"
			if i.IsDir() {
				kind = "folder"
			}
			v := map[string]any{"reference": path.Join(r.Reference, i.Name()), "name": i.Name(), "kind": kind}
			if kind == "file" {
				v["size"] = i.Size()
			}
			out = append(out, v)
		}
		_, e = c.validate(r.Reference, true, false)
		return out, false, e
	case "read":
		f, e := os.OpenFile(r.File, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return nil, false, e
		}
		p, e := scan(c, r.Reference, r.Limit, f)
		closed := f.Close()
		if e == nil {
			e = closed
		}
		return p, false, e
	}
	if !operation.MatchString(r.OperationID) {
		return nil, false, invalid()
	}
	parent := path.Dir(r.Reference)
	if parent == "." {
		parent = ""
	}
	temporary := path.Join(parent, ".yourwiki-delivery-"+r.OperationID)
	if _, e = c.validate(parent, true, false); e != nil {
		return nil, false, e
	}
	if r.Action == "retire" {
		i, e := c.validate(temporary, false, true)
		if e != nil {
			return nil, false, e
		}
		if i == nil {
			return map[string]any{}, false, nil
		}
		e = c.Remove(c.full(temporary))
		return map[string]any{}, false, e
	}
	if r.Action != "create" && r.Action != "replace" || r.Target.Size < 0 || r.Target.Size > r.Limit || !digestPattern.MatchString(r.Target.Digest) {
		return nil, false, invalid()
	}
	baseline := func() error {
		if r.Action == "replace" {
			p, e := scan(c, r.Reference, r.Limit, nil)
			if e != nil {
				return e
			}
			if !matchesBaseline(c, r.Reference, p, r.Baseline) {
				return rejected("PROVIDER_CONFLICT")
			}
		} else {
			i, e := c.validate(r.Reference, false, true)
			if e != nil {
				return e
			}
			if i != nil {
				return rejected("PROVIDER_CONFLICT")
			}
		}
		return nil
	}
	if e = baseline(); e != nil {
		return nil, false, e
	}
	f, e := c.Open(c.full(temporary), os.O_CREATE|os.O_EXCL|os.O_WRONLY)
	if e != nil {
		return nil, false, e
	}
	owned := true
	defer func() {
		if owned {
			_ = c.Remove(c.full(temporary))
		}
	}()
	source, e := os.Open(r.File)
	if e != nil {
		f.Close()
		return nil, false, e
	}
	h := sha256.New()
	n, e := io.CopyBuffer(io.MultiWriter(f, h), io.LimitReader(source, r.Target.Size+1), make([]byte, 65536))
	source.Close()
	if e == nil {
		e = f.Sync()
	}
	closed := f.Close()
	if e == nil {
		e = closed
	}
	if e != nil {
		return nil, false, e
	}
	if n != r.Target.Size || hex.EncodeToString(h.Sum(nil)) != r.Target.Digest {
		return nil, false, rejected("PROVIDER_SOURCE_CHANGED")
	}
	emit(map[string]bool{"ready": true})
	if !commit() {
		return nil, false, rejected("PROVIDER_CANCELLED")
	}
	if e = baseline(); e != nil {
		return nil, false, e
	}
	if _, e = c.validate(parent, true, false); e != nil {
		return nil, false, e
	}
	if _, e = c.validate(temporary, false, false); e != nil {
		return nil, false, e
	}
	if e = c.Rename(c.full(temporary), c.full(r.Reference), r.Action == "replace"); e != nil {
		return nil, true, e
	}
	owned = false
	p, e := scan(c, r.Reference, r.Limit, nil)
	if e != nil {
		return nil, true, e
	}
	if p.Size != r.Target.Size || p.Digest != r.Target.Digest {
		return nil, true, rejected("PROVIDER_CONFLICT")
	}
	return p, true, nil
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "--protocols" {
		names := []string{}
		for name := range factories {
			names = append(names, name)
		}
		sort.Strings(names)
		emit(names)
		return
	}
	defer func() {
		if recover() != nil {
			emit(map[string]string{"error": "PROVIDER_UNAVAILABLE", "outcome": "unknown"})
		}
	}()
	input := bufio.NewScanner(os.Stdin)
	input.Buffer(make([]byte, 4096), 262145)
	if !input.Scan() {
		emit(map[string]string{"error": "PROVIDER_INVALID_REFERENCE", "outcome": "not_written"})
		return
	}
	var r request
	if json.Unmarshal(input.Bytes(), &r) != nil || r.Limit < 0 || r.Limit > maximum {
		emit(map[string]string{"error": "PROVIDER_INVALID_REFERENCE", "outcome": "not_written"})
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 295*time.Second)
	defer cancel()
	value, uncertain, e := execute(ctx, r, func() bool { return input.Scan() && len(input.Bytes()) < 128 && input.Text() == "commit" })
	if e != nil {
		code := "PROVIDER_UNAVAILABLE"
		var rejected rejected
		if errors.As(e, &rejected) {
			code = string(rejected)
		} else if errors.Is(e, os.ErrPermission) {
			code = "ACCESS_DENIED"
		}
		outcome := "not_written"
		if uncertain {
			outcome = "unknown"
		}
		emit(map[string]string{"error": code, "outcome": outcome})
		return
	}
	emit(map[string]any{"result": value})
}
