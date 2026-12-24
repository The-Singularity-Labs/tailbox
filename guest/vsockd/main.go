//go:build linux

package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"syscall"

	"golang.org/x/sys/unix"
)

type vsockConn struct {
	fd int
}

func (c *vsockConn) Read(p []byte) (int, error) {
	return unix.Read(c.fd, p)
}

func (c *vsockConn) Write(p []byte) (int, error) {
	return unix.Write(c.fd, p)
}

func (c *vsockConn) Close() error {
	return unix.Close(c.fd)
}

func handleControl(sup *TailscaledSupervisor) func(ctx context.Context, payload []byte, reply func(any)) {
	return func(_ context.Context, payload []byte, reply func(any)) {
		var req ControlRequest
		if err := json.Unmarshal(payload, &req); err != nil {
			reply(ControlResponse{Op: "ERROR", Ok: false, Error: "invalid control JSON: " + err.Error()})
			return
		}
		switch req.Op {
		case "CTRL_PING":
			reply(ControlResponse{ID: req.ID, Op: "CTRL_PONG", Ok: true, Data: map[string]string{"status": "ok"}})
		case "CTRL_PROBE":
			reply(ControlResponse{ID: req.ID, Op: "CTRL_PROBE", Ok: true, Data: ProbeCapabilities()})
		case "CTRL_INNER_START":
			var p InnerStartParams
			if len(req.Params) > 0 {
				if err := json.Unmarshal(req.Params, &p); err != nil {
					reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: false, Error: err.Error()})
					return
				}
			}
			st, err := sup.Start(p, func(ev ControlResponse) {
				reply(ev)
			})
			if err != nil {
				reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: false, Error: err.Error()})
				return
			}
			reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: true, Data: st})
		case "CTRL_INNER_STATUS":
			reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: true, Data: sup.Status(false)})
		case "CTRL_INNER_STATE_EXPORT":
			b64, err := sup.ExportStateB64()
			if err != nil {
				reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: false, Error: err.Error()})
				return
			}
			reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: true, Data: map[string]string{"stateB64": b64}})
		case "CTRL_INNER_LOGOUT":
			if err := sup.LogoutAndWipe(); err != nil {
				reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: false, Error: err.Error()})
				return
			}
			reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: true, Data: map[string]bool{"wiped": true}})
		default:
			reply(ControlResponse{ID: req.ID, Op: req.Op, Ok: false, Error: "unknown control op: " + req.Op})
		}
	}
}

func serveTCP(addr string, baseOrigin string, sup *TailscaledSupervisor) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Printf("tcp listen %s failed: %v", addr, err)
		return
	}
	log.Printf("taildrive-vsockd listening on tcp://%s", addr)
	for {
		conn, err := ln.Accept()
		if err != nil {
			log.Printf("tcp accept error: %v", err)
			return
		}
		go func(c net.Conn) {
			defer c.Close()
			sess := NewStreamSession(c, baseOrigin, sup.HTTPClient, handleControl(sup), sup.PeerAPIURL)
			if err := sess.Serve(c); err != nil {
				log.Printf("tcp session closed: %v", err)
			}
		}(conn)
	}
}

func serveVsock(port uint32, baseOrigin string, sup *TailscaledSupervisor) error {
	fd, err := unix.Socket(unix.AF_VSOCK, unix.SOCK_STREAM, 0)
	if err != nil {
		return fmt.Errorf("vsock socket: %w", err)
	}
	sa := &unix.SockaddrVM{
		CID:  unix.VMADDR_CID_ANY,
		Port: port,
	}
	if err := unix.Bind(fd, sa); err != nil {
		_ = unix.Close(fd)
		return fmt.Errorf("vsock bind port %d: %w", port, err)
	}
	if err := unix.Listen(fd, 16); err != nil {
		_ = unix.Close(fd)
		return fmt.Errorf("vsock listen: %w", err)
	}
	log.Printf("taildrive-vsockd listening on vsock://ANY:%d", port)
	for {
		nfd, _, err := unix.Accept(fd)
		if err != nil {
			if err == syscall.EINTR {
				continue
			}
			_ = unix.Close(fd)
			return fmt.Errorf("vsock accept: %w", err)
		}
		go func(cfd int) {
			vc := &vsockConn{fd: cfd}
			defer vc.Close()
			sess := NewStreamSession(vc, baseOrigin, sup.HTTPClient, handleControl(sup), sup.PeerAPIURL)
			if err := sess.Serve(vc); err != nil {
				log.Printf("vsock session closed: %v", err)
			}
		}(nfd)
	}
}

func main() {
	vsockPort := flag.Uint("vsock-port", 5000, "AF_VSOCK listening port")
	tcpAddr := flag.String("tcp-addr", "127.0.0.1:5000", "optional TCP loopback fallback listener")
	quad100 := flag.String("quad100", DefaultQuad100Base, "Quad100 Taildrive base origin")
	flag.Parse()

	sup := NewTailscaledSupervisor()
	defer sup.Stop()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		sup.Stop()
		os.Exit(0)
	}()

	if *tcpAddr != "" {
		go serveTCP(*tcpAddr, *quad100, sup)
	}

	if err := serveVsock(uint32(*vsockPort), *quad100, sup); err != nil {
		log.Printf("AF_VSOCK unavailable (%v); continuing on TCP loopback only", err)
		select {}
	}
}
