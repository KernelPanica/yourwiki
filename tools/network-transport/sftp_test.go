//go:build sftp

package main

import (
	"bytes"
	"encoding/binary"
	"io"
	"testing"
)

func namePacket(count uint32) []byte {
	p := make([]byte, 13)
	binary.BigEndian.PutUint32(p, 9)
	p[4] = 104
	binary.BigEndian.PutUint32(p[9:], count)
	return p
}
func TestDirectoryResponseBounds(t *testing.T) {
	r := &directoryReader{source: bytes.NewReader(append(namePacket(5000), namePacket(5002)...))}
	if _, err := io.ReadAll(r); err != nil || r.limited {
		t.Fatal(err)
	}
	r = &directoryReader{source: bytes.NewReader(append(namePacket(5000), namePacket(5003)...))}
	if _, err := io.ReadAll(r); err == nil || !r.limited {
		t.Fatal("entry count unbounded")
	}
	header := make([]byte, 4)
	binary.BigEndian.PutUint32(header, 1024*1024+1)
	r = &directoryReader{source: bytes.NewReader(header)}
	if _, err := io.ReadAll(r); err == nil || !r.limited {
		t.Fatal("packet size unbounded")
	}
	r = &directoryReader{source: bytes.NewReader([]byte{0, 0, 0, 9, 104})}
	if _, err := io.ReadAll(r); err == nil {
		t.Fatal("truncated packet accepted")
	}
}
