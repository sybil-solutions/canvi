//go:build linux

package main

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// loopbackPeerUID returns the Linux UID owning the client side of a loopback
// TCP connection by inspecting /proc/net/tcp{,6}. Used with --trust-peer-uid
// so only the tailscaled proxy (UID 0) can supply Tailscale-User-Login headers.
func loopbackPeerUID(local, remote net.Addr) (int, bool) {
	la, ok1 := local.(*net.TCPAddr)
	ra, ok2 := remote.(*net.TCPAddr)
	if !ok1 || !ok2 {
		return -1, false
	}
	if rip4, lip4 := ra.IP.To4(), la.IP.To4(); rip4 != nil && lip4 != nil {
		wantLocal := fmt.Sprintf("%08X:%04X", binary.NativeEndian.Uint32(rip4), ra.Port)
		wantRem := fmt.Sprintf("%08X:%04X", binary.NativeEndian.Uint32(lip4), la.Port)
		if uid, ok := scanProcNetTCP("/proc/net/tcp", wantLocal, wantRem); ok {
			return uid, true
		}
	}
	rip16, lip16 := ra.IP.To16(), la.IP.To16()
	if rip16 != nil && lip16 != nil {
		wantLocal := fmtIPv6Hex(rip16, ra.Port)
		wantRem := fmtIPv6Hex(lip16, la.Port)
		if uid, ok := scanProcNetTCP("/proc/net/tcp6", wantLocal, wantRem); ok {
			return uid, true
		}
	}
	return -1, false
}

func fmtIPv6Hex(ip net.IP, port int) string {
	return fmt.Sprintf("%08X%08X%08X%08X:%04X",
		binary.NativeEndian.Uint32(ip[0:4]),
		binary.NativeEndian.Uint32(ip[4:8]),
		binary.NativeEndian.Uint32(ip[8:12]),
		binary.NativeEndian.Uint32(ip[12:16]),
		port,
	)
}

func scanProcNetTCP(path, wantLocal, wantRem string) (int, bool) {
	f, err := os.Open(path)
	if err != nil {
		return -1, false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Scan() // header
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 8 {
			continue
		}
		if fields[1] == wantLocal && fields[2] == wantRem && fields[3] != "0A" {
			uid, err := strconv.Atoi(fields[7])
			if err == nil {
				return uid, true
			}
		}
	}
	return -1, false
}
