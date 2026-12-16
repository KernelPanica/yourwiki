//go:build sftp

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

type sftpFile struct {
	*sftp.File
	canSync bool
}

func (f *sftpFile) Sync() error {
	if !f.canSync {
		return nil
	}
	return f.File.Sync()
}

type sftpTransport struct {
	client *sftp.Client
	owner  *ssh.Client
}
type deadlineConn struct{ net.Conn }

func (c deadlineConn) Read(p []byte) (int, error) {
	_ = c.SetReadDeadline(time.Now().Add(45 * time.Second))
	return c.Conn.Read(p)
}
func (c deadlineConn) Write(p []byte) (int, error) {
	_ = c.SetWriteDeadline(time.Now().Add(45 * time.Second))
	return c.Conn.Write(p)
}
func init() { factories["sftp"] = openSFTP }
func openSFTP(ctx context.Context, c config) (transport, error) {
	pin, _, _, _, e := ssh.ParseAuthorizedKey([]byte(c.HostKey))
	if e != nil || strings.ContainsAny(c.HostKey, "\r\n") {
		return nil, rejected("ACCESS_DENIED")
	}
	auth := []ssh.AuthMethod{}
	if c.Password != "" {
		auth = append(auth, ssh.Password(c.Password))
	}
	if c.PrivateKey != "" {
		var signer ssh.Signer
		if c.KeyPassphrase != "" {
			signer, e = ssh.ParsePrivateKeyWithPassphrase([]byte(c.PrivateKey), []byte(c.KeyPassphrase))
		} else {
			signer, e = ssh.ParsePrivateKey([]byte(c.PrivateKey))
		}
		if e != nil {
			return nil, rejected("ACCESS_DENIED")
		}
		auth = append(auth, ssh.PublicKeys(signer))
	}
	port, e := c.port(22)
	if e != nil {
		return nil, e
	}
	if c.Host == "" || strings.ContainsAny(c.Host, "/\\\x00") {
		return nil, invalid()
	}
	addr := net.JoinHostPort(c.Host, strconv.Itoa(port))
	conn, e := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", addr)
	if e != nil {
		return nil, e
	}
	_ = conn.SetDeadline(time.Now().Add(45 * time.Second))
	algorithms := []string{pin.Type()}
	if pin.Type() == ssh.KeyAlgoRSA {
		algorithms = []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}
	}
	cfg := &ssh.ClientConfig{HostKeyAlgorithms: algorithms, User: c.Username, Auth: auth, Timeout: 15 * time.Second, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		if !bytes.Equal(key.Marshal(), pin.Marshal()) {
			return rejected("ACCESS_DENIED")
		}
		return nil
	}}
	owner, channels, requests, e := ssh.NewClientConn(deadlineConn{conn}, addr, cfg)
	if e != nil {
		conn.Close()
		return nil, e
	}
	sshClient := ssh.NewClient(owner, channels, requests)
	client, e := sftp.NewClient(sshClient)
	if e != nil {
		sshClient.Close()
		return nil, e
	}
	return &sftpTransport{client, sshClient}, nil
}
func (c *sftpTransport) Lstat(p string) (os.FileInfo, error) { return c.client.Lstat(p) }
func (c *sftpTransport) Open(p string, flags int) (remoteFile, error) {
	file, e := c.client.OpenFile(p, flags)
	if e != nil {
		return nil, e
	}
	_, supported := c.client.HasExtension("fsync@openssh.com")
	return &sftpFile{file, supported}, nil
}

// Bound directory response packets before the library accumulates entries.
// A separate subsystem is private to this operation and is closed on failure.
// Two dot entries are permitted in addition to the public 10,000-entry limit.
type directoryReader struct {
	source  io.Reader
	pending *bytes.Reader
	count   uint64
	limited bool
}

func (r *directoryReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if r.pending != nil && r.pending.Len() > 0 {
		return r.pending.Read(p)
	}
	header := make([]byte, 4)
	if _, e := io.ReadFull(r.source, header); e != nil {
		return 0, e
	}
	size := binary.BigEndian.Uint32(header)
	if size < 1 || size > 1024*1024 {
		r.limited = true
		return 0, rejected("PROVIDER_EXPORT_LIMIT")
	}
	packet := make([]byte, int(size)+4)
	copy(packet, header)
	if _, e := io.ReadFull(r.source, packet[4:]); e != nil {
		return 0, e
	}
	if packet[4] == 104 { // SSH_FXP_NAME: type, request id, count.
		if size < 9 {
			return 0, invalid()
		}
		r.count += uint64(binary.BigEndian.Uint32(packet[9:13]))
		if r.count > 10002 {
			r.limited = true
			return 0, rejected("PROVIDER_EXPORT_LIMIT")
		}
	}
	r.pending = bytes.NewReader(packet)
	return r.pending.Read(p)
}
func (c *sftpTransport) List(p string) ([]os.FileInfo, error) {
	session, e := c.owner.NewSession()
	if e != nil {
		return nil, e
	}
	defer session.Close()
	input, e := session.StdinPipe()
	if e != nil {
		return nil, e
	}
	output, e := session.StdoutPipe()
	if e != nil {
		return nil, e
	}
	if e = session.RequestSubsystem("sftp"); e != nil {
		return nil, e
	}
	reader := &directoryReader{source: output}
	listing, e := sftp.NewClientPipe(reader, input)
	if e != nil {
		return nil, e
	}
	defer listing.Close()
	result, e := listing.ReadDir(p)
	if reader.limited || len(result) > 10000 {
		return nil, rejected("PROVIDER_EXPORT_LIMIT")
	}
	return result, e
}
func (c *sftpTransport) Rename(a, b string, replace bool) error {
	if replace {
		return c.client.PosixRename(a, b)
	}
	return c.client.Rename(a, b)
}
func (c *sftpTransport) Remove(p string) error { return c.client.Remove(p) }
func (c *sftpTransport) Identity(i os.FileInfo) []string {
	return []string{strconv.FormatInt(i.Size(), 10), strconv.FormatInt(i.ModTime().UnixNano(), 10), "", ""}
}
func (c *sftpTransport) Close() error { c.client.Close(); return c.owner.Close() }
