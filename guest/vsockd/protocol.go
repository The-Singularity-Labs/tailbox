package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sync"
)

const (
	FrameHeaderSize = 10
	MaxChunkSize    = 64 * 1024  // 64 KiB max payload per data frame
	DefaultWindow   = 512 * 1024 // 512 KiB initial per-stream receive window

	// Stream 0 is reserved for control-plane JSON RPC.
	ControlStreamID uint32 = 0

	// Frame types
	FrameReqHead      uint8 = 0x01
	FrameReqBody      uint8 = 0x02
	FrameRespHead     uint8 = 0x03
	FrameRespBody     uint8 = 0x04
	FrameWindowUpdate uint8 = 0x05
	FrameCancel       uint8 = 0x06
	FrameError        uint8 = 0x07

	// Control plane frame types (sent on Stream 0)
	FrameCtrlMsg uint8 = 0x10

	// Frame flags
	FlagNone      uint8 = 0x00
	FlagEndStream uint8 = 0x01
)

var ErrFrameTooLarge = errors.New("frame payload exceeds maximum allowed size")

// MaxFramePayload allows slightly larger JSON headers / control messages (4 MiB)
// while streaming bodies are chunked at MaxChunkSize (64 KiB).
const MaxFramePayload = 4 * 1024 * 1024

type Frame struct {
	StreamID uint32
	Type     uint8
	Flags    uint8
	Payload  []byte
}

func (f Frame) EndStream() bool {
	return f.Flags&FlagEndStream != 0
}

type FrameWriter struct {
	mu sync.Mutex
	w  io.Writer
}

func NewFrameWriter(w io.Writer) *FrameWriter {
	return &FrameWriter{w: w}
}

func (fw *FrameWriter) WriteFrame(streamID uint32, ftype, flags uint8, payload []byte) error {
	if len(payload) > MaxFramePayload {
		return fmt.Errorf("%w: %d bytes", ErrFrameTooLarge, len(payload))
	}
	var hdr [FrameHeaderSize]byte
	binary.BigEndian.PutUint32(hdr[0:4], streamID)
	hdr[4] = ftype
	hdr[5] = flags
	binary.BigEndian.PutUint32(hdr[6:10], uint32(len(payload)))

	fw.mu.Lock()
	defer fw.mu.Unlock()
	if err := writeFull(fw.w, hdr[:]); err != nil {
		return err
	}
	if len(payload) > 0 {
		if err := writeFull(fw.w, payload); err != nil {
			return err
		}
	}
	return nil
}

func writeFull(w io.Writer, b []byte) error {
	for len(b) > 0 {
		n, err := w.Write(b)
		if err != nil {
			return err
		}
		b = b[n:]
	}
	return nil
}

func ReadFrame(r io.Reader) (Frame, error) {
	var hdr [FrameHeaderSize]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return Frame{}, err
	}
	streamID := binary.BigEndian.Uint32(hdr[0:4])
	ftype := hdr[4]
	flags := hdr[5]
	length := binary.BigEndian.Uint32(hdr[6:10])
	if int(length) > MaxFramePayload {
		return Frame{}, fmt.Errorf("%w: %d bytes", ErrFrameTooLarge, length)
	}
	var payload []byte
	if length > 0 {
		payload = make([]byte, length)
		if _, err := io.ReadFull(r, payload); err != nil {
			return Frame{}, err
		}
	}
	return Frame{
		StreamID: streamID,
		Type:     ftype,
		Flags:    flags,
		Payload:  payload,
	}, nil
}

func EncodeWindowUpdate(delta uint32) []byte {
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], delta)
	return b[:]
}

func DecodeWindowUpdate(b []byte) (uint32, error) {
	if len(b) != 4 {
		return 0, fmt.Errorf("invalid window update length: %d", len(b))
	}
	return binary.BigEndian.Uint32(b), nil
}

// CreditWindow tracks send-side flow control credits for a single stream.
type CreditWindow struct {
	mu      sync.Mutex
	cond    *sync.Cond
	credits int64
	closed  bool
}

func NewCreditWindow(initial int64) *CreditWindow {
	cw := &CreditWindow{credits: initial}
	cw.cond = sync.NewCond(&cw.mu)
	return cw
}

func (cw *CreditWindow) Acquire(n int64) bool {
	cw.mu.Lock()
	defer cw.mu.Unlock()
	for cw.credits <= 0 && !cw.closed {
		cw.cond.Wait()
	}
	if cw.closed {
		return false
	}
	if n > cw.credits {
		// Caller will re-check returned grant; clamp by subtracting what is available.
		return false
	}
	cw.credits -= n
	return true
}

// AcquireUpTo blocks until at least 1 byte of credit is available (or closed),
// returning how many bytes (up to want) were consumed.
func (cw *CreditWindow) AcquireUpTo(want int64) int64 {
	cw.mu.Lock()
	defer cw.mu.Unlock()
	for cw.credits <= 0 && !cw.closed {
		cw.cond.Wait()
	}
	if cw.closed {
		return 0
	}
	take := want
	if cw.credits < take {
		take = cw.credits
	}
	cw.credits -= take
	return take
}

func (cw *CreditWindow) Add(delta int64) {
	if delta <= 0 {
		return
	}
	cw.mu.Lock()
	cw.credits += delta
	cw.cond.Broadcast()
	cw.mu.Unlock()
}

func (cw *CreditWindow) Close() {
	cw.mu.Lock()
	cw.closed = true
	cw.cond.Broadcast()
	cw.mu.Unlock()
}
