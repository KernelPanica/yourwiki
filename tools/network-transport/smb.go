//go:build smb

package main

import (
	"context"
	"errors"
	"github.com/hirochachacha/go-smb2/v2"
	"github.com/hirochachacha/go-smb2/v2/auth"
	"github.com/hirochachacha/go-smb2/v2/x/protocol"
	"github.com/hirochachacha/go-smb2/v2/x/wire"
	"net"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
)

type smbTransport struct {
	ctx     context.Context
	share   *smb2.Share
	session *smb2.Session
}
type smbFile struct {
	file *smb2.File
	ctx  context.Context
}

func (f *smbFile) Read(p []byte) (int, error)  { return f.file.Read(f.ctx, p) }
func (f *smbFile) Write(p []byte) (int, error) { return f.file.Write(f.ctx, p) }
func (f *smbFile) Close() error                { return f.file.Close(f.ctx) }
func (f *smbFile) Sync() error                 { return f.file.Sync(f.ctx) }
func init()                                    { factories["smb"] = openSMB }
func openSMB(ctx context.Context, c config) (transport, error) {
	if c.Host == "" || strings.ContainsAny(c.Host, "/\\\x00") || key(c.Share, false) != nil || strings.Contains(c.Share, "/") {
		return nil, invalid()
	}
	port, e := c.port(445)
	if e != nil {
		return nil, e
	}
	d := smb2.Dialer{Credentials: auth.NTLMCredential{User: c.Username, Password: c.Password, Domain: &c.Domain}, RequireMessageSigning: true, TransportDialer: smb2.TCPDialer{Port: port, Dialer: &net.Dialer{Timeout: 15 * time.Second}}}
	session, e := d.Dial(ctx, c.Host)
	if e != nil {
		return nil, e
	}
	share, e := session.Mount(ctx, c.Share)
	if e != nil {
		session.Close()
		return nil, e
	}
	return &smbTransport{ctx, share, session}, nil
}
func (c *smbTransport) Lstat(p string) (os.FileInfo, error) {
	res, e := c.share.Request().WithFollowSymlinks(false).Create(strings.ReplaceAll(p, "/", `\`), wire.FILE_READ_ATTRIBUTES, wire.FILE_OPEN, wire.FILE_OPEN_REPARSE_POINT, wire.FILE_ATTRIBUTE_NORMAL, wire.QueryOnDiskIDRequest{}).QueryInfo(wire.SMB2_0_INFO_FILE, wire.FileAttributeTagInformation, 0, 8).Close().Do(c.ctx)
	if e != nil {
		return nil, e
	}
	defer res.Close()
	reply, e := res.Create(0)
	if e != nil {
		return nil, e
	}
	query, e := res.QueryInfo(1)
	if e != nil {
		return nil, e
	}
	tag, e := query.FileAttributeTagInformation()
	if e != nil {
		return nil, e
	}
	if tag.FileAttributes()&wire.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return nil, invalid()
	}
	stat := &smb2.FileStat{FileName: path.Base(p), CreationTime: reply.CreationTime().Time(), LastAccessTime: reply.LastAccessTime().Time(), LastWriteTime: reply.LastWriteTime().Time(), ChangeTime: reply.ChangeTime().Time(), EndOfFile: reply.EndofFile(), AllocationSize: reply.AllocationSize(), FileAttributes: tag.FileAttributes()}
	if id := reply.QueryOnDiskID(); id != nil {
		stat.FileId = id.DiskFileId()
		stat.VolumeId = id.VolumeId()
	}
	return stat, nil
}
func (c *smbTransport) Open(p string, flags int) (remoteFile, error) {
	file, e := c.share.OpenFile(c.ctx, p, flags, 0600)
	if e != nil {
		return nil, e
	}
	return &smbFile{file, c.ctx}, nil
}

// Request FILE_DIRECTORY_INFORMATION: short names are irrelevant to the bridge,
// and some Samba versions send invalid short-name bytes for dot entries in
// FILE_ID_BOTH_DIR_INFORMATION. Retain the library's strict wire validators.
func (c *smbTransport) List(p string) ([]os.FileInfo, error) {
	opened, err := c.share.Request().WithFollowSymlinks(false).Create(strings.ReplaceAll(p, "/", `\`), wire.FILE_LIST_DIRECTORY|wire.FILE_READ_ATTRIBUTES, wire.FILE_OPEN, wire.FILE_DIRECTORY_FILE|wire.FILE_OPEN_REPARSE_POINT, wire.FILE_ATTRIBUTE_NORMAL).Do(c.ctx)
	if err != nil {
		return nil, err
	}
	created, err := opened.Create(0)
	if err != nil {
		opened.Close()
		return nil, err
	}
	id := created.FileId().Decode()
	opened.Close()
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		res, e := c.share.Request().WithFileID(id).Close().Do(ctx)
		if e == nil {
			res.Close()
		}
	}()
	result := []os.FileInfo{}
	for {
		res, e := c.share.Request().WithFileID(id).QueryDir(wire.FileDirectoryInformation, "*", 65536).Do(c.ctx)
		if e != nil {
			var response *protocol.ResponseError
			if errors.As(e, &response) && (response.Code == 0x80000006 || response.Code == 0xc000000f) {
				return result, nil
			}
			return nil, e
		}
		query, e := res.QueryDir(0)
		if e != nil {
			res.Close()
			return nil, e
		}
		data := query.Output()
		empty := len(data) == 0
		for len(data) > 0 {
			entry := wire.FileDirectoryInformationDecoder(data)
			if entry.IsInvalid() {
				res.Close()
				return nil, invalid()
			}
			name := entry.FileName()
			if name != "." && name != ".." {
				if len(result) >= 10000 {
					res.Close()
					return nil, rejected("PROVIDER_EXPORT_LIMIT")
				}
				result = append(result, &smb2.FileStat{FileName: name, EndOfFile: entry.EndOfFile(), AllocationSize: entry.AllocationSize(), FileAttributes: entry.FileAttributes(), CreationTime: entry.CreationTime().Time(), LastWriteTime: entry.LastWriteTime().Time()})
			}
			next := entry.NextEntryOffset()
			if next == 0 {
				break
			}
			data = data[next:]
		}
		res.Close()
		if empty {
			return result, nil
		}
	}
}
func (c *smbTransport) Rename(a, b string, replace bool) error {
	flag := byte(0)
	if replace {
		flag = 1
	}
	result, e := c.share.Request().WithFollowSymlinks(false).Create(strings.ReplaceAll(a, "/", "\\"), wire.DELETE, wire.FILE_OPEN, wire.FILE_OPEN_REPARSE_POINT, wire.FILE_ATTRIBUTE_NORMAL).SetInfo(wire.SMB2_0_INFO_FILE, wire.FileRenameInformation, 0, &wire.FileRenameInformationType2Encoder{ReplaceIfExists: flag, FileName: strings.ReplaceAll(b, "/", "\\")}).Close().Do(c.ctx)
	if e == nil {
		result.Close()
	}
	return e
}
func (c *smbTransport) Remove(p string) error { return c.share.Remove(c.ctx, p) }
func (c *smbTransport) Identity(i os.FileInfo) []string {
	inode, created := "", ""
	if stat, ok := i.Sys().(*smb2.FileStat); ok {
		inode = strconv.FormatUint(stat.FileId, 10)
		created = strconv.FormatInt(stat.CreationTime.UnixNano(), 10)
	}
	return []string{strconv.FormatInt(i.Size(), 10), strconv.FormatInt(i.ModTime().UnixNano(), 10), inode, created}
}
func (c *smbTransport) Close() error { return c.session.Close() }
