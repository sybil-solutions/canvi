//go:build !linux

package main

import "net"

func loopbackPeerUID(local, remote net.Addr) (int, bool) {
	return -1, false
}
