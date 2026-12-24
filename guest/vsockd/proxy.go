package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const DefaultQuad100Base = "http://100.100.100.100:8080"

var allowedMethods = map[string]bool{
	"OPTIONS":  true,
	"PROPFIND": true,
	"HEAD":     true,
	"GET":      true,
	"PUT":      true,
	"MKCOL":    true,
	"MOVE":     true,
	"COPY":     true,
	"DELETE":   true,
}

type ReqHead struct {
	Method    string            `json:"method"`
	Path      string            `json:"path"`
	Headers   map[string]string `json:"headers,omitempty"`
	TimeoutMs int               `json:"timeoutMs,omitempty"`
}

type RespHead struct {
	Status     int               `json:"status"`
	StatusText string            `json:"statusText"`
	Headers    map[string]string `json:"headers,omitempty"`
}

type ErrorPayload struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

// SanitizeTaildrivePath prevents SSRF scheme/host injection and guarantees
// requests strictly target the configured Quad100 origin.
func SanitizeTaildrivePath(raw string) (string, error) {
	if raw == "" || !strings.HasPrefix(raw, "/") {
		return "", fmt.Errorf("invalid path: must start with '/'")
	}
	if strings.HasPrefix(raw, "//") {
		return "", fmt.Errorf("invalid path: protocol-relative paths disallowed")
	}
	if strings.ContainsAny(raw, "\r\n\\") {
		return "", fmt.Errorf("invalid path: illegal characters")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("invalid path syntax: %w", err)
	}
	if parsed.Scheme != "" || parsed.Host != "" || parsed.Opaque != "" {
		return "", fmt.Errorf("invalid path: scheme/host injection disallowed")
	}
	if parsed.Fragment != "" {
		parsed.Fragment = ""
	}
	return parsed.RequestURI(), nil
}

func BuildQuad100URL(baseOrigin, reqPath string) (string, error) {
	clean, err := SanitizeTaildrivePath(reqPath)
	if err != nil {
		return "", err
	}
	base, err := url.Parse(baseOrigin)
	if err != nil {
		return "", err
	}
	target, err := url.Parse(clean)
	if err != nil {
		return "", err
	}
	return (&url.URL{
		Scheme:   base.Scheme,
		Host:     base.Host,
		Path:     target.Path,
		RawPath:  target.RawPath,
		RawQuery: target.RawQuery,
	}).String(), nil
}

type bodyPart struct {
	payload []byte
	end     bool
}

type activeStream struct {
	ctx        context.Context
	cancel     context.CancelFunc
	pipeWriter *io.PipeWriter
	bodyCh     chan bodyPart
	sendWin    *CreditWindow
	closeOnce  sync.Once
}

func (as *activeStream) closePipe(err error) {
	as.closeOnce.Do(func() {
		if as.pipeWriter != nil {
			if err != nil {
				_ = as.pipeWriter.CloseWithError(err)
			} else {
				_ = as.pipeWriter.Close()
			}
		}
	})
}

type StreamSession struct {
	fw          *FrameWriter
	baseOrigin  string
	getClient   func() *http.Client
	peerLookup  func(machine string) string
	ctrlHandler func(ctx context.Context, payload []byte, reply func(any))

	mu                   sync.Mutex
	streams              map[uint32]*activeStream
	peerFallbackMachines map[string]bool
	closed               bool
}

func NewStreamSession(
	conn io.Writer,
	baseOrigin string,
	getClient func() *http.Client,
	ctrlHandler func(ctx context.Context, payload []byte, reply func(any)),
	peerLookup ...func(machine string) string,
) *StreamSession {
	if baseOrigin == "" {
		baseOrigin = DefaultQuad100Base
	}
	var lookup func(string) string
	if len(peerLookup) > 0 {
		lookup = peerLookup[0]
	}
	return &StreamSession{
		fw:                   NewFrameWriter(conn),
		baseOrigin:           baseOrigin,
		getClient:            getClient,
		peerLookup:           lookup,
		ctrlHandler:          ctrlHandler,
		streams:              make(map[uint32]*activeStream),
		peerFallbackMachines: make(map[string]bool),
	}
}

// splitTaildrivePath extracts (tailnet, machine, rest) from "/<tailnet>/<machine>/<rest>".
func splitTaildrivePath(rawPath string) (tailnet, machine, rest string, ok bool) {
	trimmed := strings.TrimPrefix(rawPath, "/")
	parts := strings.SplitN(trimmed, "/", 3)
	if len(parts) < 2 || parts[0] == "" || parts[1] == "" {
		return "", "", "", false
	}
	if len(parts) == 2 {
		return parts[0], parts[1], "", true
	}
	return parts[0], parts[1], parts[2], true
}

// prefixPropfindHrefs rewrites PeerAPI /v0/drive/<path> hrefs back into /<tailnet>/<machine>/<path>
// so the frontend always sees uniform Taildrive hierarchy paths.
func prefixPropfindHrefs(xmlBytes []byte, prefix string) []byte {
	s := string(xmlBytes)
	cleanPrefix := strings.TrimRight(prefix, "/")
	// Replace <D:href>/... or <d:href>/... or <href>/...
	for _, openTag := range []string{"<D:href>", "<d:href>", "<href>"} {
		closeTag := "</" + openTag[1:]
		if !strings.Contains(s, openTag) {
			continue
		}
		var b strings.Builder
		rest := s
		for {
			idx := strings.Index(rest, openTag)
			if idx < 0 {
				b.WriteString(rest)
				break
			}
			b.WriteString(rest[:idx+len(openTag)])
			after := rest[idx+len(openTag):]
			endIdx := strings.Index(after, closeTag)
			if endIdx < 0 {
				b.WriteString(after)
				break
			}
			href := after[:endIdx]
			if strings.HasPrefix(href, "/") && !strings.HasPrefix(href, cleanPrefix+"/") && href != cleanPrefix {
				b.WriteString(cleanPrefix + href)
			} else {
				b.WriteString(href)
			}
			b.WriteString(closeTag)
			rest = after[endIdx+len(closeTag):]
		}
		s = b.String()
	}
	return []byte(s)
}

func (s *StreamSession) SendControl(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.fw.WriteFrame(ControlStreamID, FrameCtrlMsg, FlagNone, b)
}

func (s *StreamSession) Serve(r io.Reader) error {
	ctx, cancelAll := context.WithCancel(context.Background())
	defer func() {
		cancelAll()
		s.cleanupAll()
	}()

	for {
		frame, err := ReadFrame(r)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}

		if frame.StreamID == ControlStreamID {
			if frame.Type == FrameCtrlMsg && s.ctrlHandler != nil {
				payload := frame.Payload
				go s.ctrlHandler(ctx, payload, func(resp any) {
					_ = s.SendControl(resp)
				})
			}
			continue
		}

		switch frame.Type {
		case FrameReqHead:
			s.handleReqHead(ctx, frame)
		case FrameReqBody:
			s.handleReqBody(frame)
		case FrameWindowUpdate:
			s.handleWindowUpdate(frame)
		case FrameCancel:
			s.handleCancel(frame.StreamID)
		default:
			s.sendError(frame.StreamID, "INVALID_FRAME", fmt.Sprintf("unsupported frame type 0x%02x", frame.Type), false)
		}
	}
}

func (s *StreamSession) cleanupAll() {
	s.mu.Lock()
	s.closed = true
	streams := make([]*activeStream, 0, len(s.streams))
	for id, st := range s.streams {
		streams = append(streams, st)
		delete(s.streams, id)
	}
	s.mu.Unlock()

	for _, st := range streams {
		st.cancel()
		st.sendWin.Close()
		st.closePipe(io.ErrUnexpectedEOF)
	}
}

func (s *StreamSession) removeStream(id uint32) *activeStream {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.streams[id]
	delete(s.streams, id)
	return st
}

func (s *StreamSession) handleReqHead(parentCtx context.Context, frame Frame) {
	var head ReqHead
	if err := json.Unmarshal(frame.Payload, &head); err != nil {
		s.sendError(frame.StreamID, "BAD_REQUEST", "invalid REQ_HEAD JSON: "+err.Error(), false)
		return
	}
	method := strings.ToUpper(strings.TrimSpace(head.Method))
	if !allowedMethods[method] {
		s.sendError(frame.StreamID, "METHOD_NOT_ALLOWED", "disallowed method: "+method, false)
		return
	}
	targetURL, err := BuildQuad100URL(s.baseOrigin, head.Path)
	if err != nil {
		s.sendError(frame.StreamID, "INVALID_PATH", err.Error(), false)
		return
	}

	reqCtx, cancel := context.WithCancel(parentCtx)
	if head.TimeoutMs > 0 {
		reqCtx, cancel = context.WithTimeout(parentCtx, time.Duration(head.TimeoutMs)*time.Millisecond)
	}

	var body io.Reader
	var pw *io.PipeWriter
	var bodyCh chan bodyPart
	if !frame.EndStream() {
		var pr *io.PipeReader
		pr, pw = io.Pipe()
		body = pr
		bodyCh = make(chan bodyPart, 32)
	}

	st := &activeStream{
		ctx:        reqCtx,
		cancel:     cancel,
		pipeWriter: pw,
		bodyCh:     bodyCh,
		sendWin:    NewCreditWindow(DefaultWindow),
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		cancel()
		st.closePipe(io.ErrClosedPipe)
		return
	}
	if _, exists := s.streams[frame.StreamID]; exists {
		s.mu.Unlock()
		cancel()
		st.closePipe(io.ErrClosedPipe)
		s.sendError(frame.StreamID, "DUPLICATE_STREAM", "stream ID already active", false)
		return
	}
	s.streams[frame.StreamID] = st
	s.mu.Unlock()

	if bodyCh != nil {
		go func(streamID uint32, active *activeStream) {
			for {
				select {
				case <-active.ctx.Done():
					active.closePipe(active.ctx.Err())
					return
				case part := <-active.bodyCh:
					if len(part.payload) > 0 {
						if _, err := active.pipeWriter.Write(part.payload); err != nil {
							active.cancel()
							active.closePipe(err)
							return
						}
						_ = s.fw.WriteFrame(streamID, FrameWindowUpdate, FlagNone, EncodeWindowUpdate(uint32(len(part.payload))))
					}
					if part.end {
						active.closePipe(nil)
						return
					}
				}
			}
		}(frame.StreamID, st)
	}

	go s.executeRequest(frame.StreamID, st, method, head.Path, targetURL, head.Headers, body)
}

func (s *StreamSession) handleReqBody(frame Frame) {
	s.mu.Lock()
	st := s.streams[frame.StreamID]
	s.mu.Unlock()
	if st == nil || st.bodyCh == nil {
		return
	}
	part := bodyPart{
		payload: frame.Payload,
		end:     frame.EndStream(),
	}
	select {
	case st.bodyCh <- part:
	case <-st.ctx.Done():
	}
}

func (s *StreamSession) handleWindowUpdate(frame Frame) {
	delta, err := DecodeWindowUpdate(frame.Payload)
	if err != nil {
		return
	}
	s.mu.Lock()
	st := s.streams[frame.StreamID]
	s.mu.Unlock()
	if st != nil {
		st.sendWin.Add(int64(delta))
	}
}

func (s *StreamSession) handleCancel(streamID uint32) {
	s.mu.Lock()
	st := s.streams[streamID]
	s.mu.Unlock()
	if st != nil {
		st.cancel()
		st.sendWin.Close()
		st.closePipe(context.Canceled)
	}
}

func (s *StreamSession) buildUpstreamRequest(
	ctx context.Context,
	method, targetOrigin, rawPath, targetURL string,
	headers map[string]string,
	body io.Reader,
	peerDriveMode bool,
) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, targetURL, body)
	if err != nil {
		return nil, err
	}
	for k, v := range headers {
		lk := strings.ToLower(strings.TrimSpace(k))
		if lk == "host" || lk == "connection" || lk == "transfer-encoding" {
			continue
		}
		if lk == "destination" && (method == "MOVE" || method == "COPY") {
			if peerDriveMode {
				_, _, dRest, ok := splitTaildrivePath(v)
				if !ok {
					return nil, fmt.Errorf("invalid destination path for peerapi fallback: %s", v)
				}
				destURL, err := BuildQuad100URL(targetOrigin, "/v0/drive/"+dRest)
				if err != nil {
					return nil, err
				}
				req.Header.Set("Destination", destURL)
			} else {
				destURL, err := BuildQuad100URL(targetOrigin, v)
				if err != nil {
					return nil, err
				}
				req.Header.Set("Destination", destURL)
			}
			continue
		}
		if lk == "content-length" {
			var n int64
			if _, scanErr := fmt.Sscanf(strings.TrimSpace(v), "%d", &n); scanErr == nil && n >= 0 {
				req.ContentLength = n
			}
			continue
		}
		req.Header.Set(k, v)
	}
	_ = rawPath
	return req, nil
}

func (s *StreamSession) executeRequest(
	streamID uint32,
	st *activeStream,
	method, rawPath, targetURL string,
	headers map[string]string,
	body io.Reader,
) {
	defer func() {
		st.cancel()
		st.sendWin.Close()
		st.closePipe(nil)
		s.removeStream(streamID)
	}()

	// Check if this machine already triggered the compositedav empty-scheme 502 fallback.
	var usePeerDirect bool
	var fallbackOrigin string
	var fallbackPrefix string
	var fallbackURL string
	if s.peerLookup != nil {
		if tailnet, machine, rest, ok := splitTaildrivePath(rawPath); ok {
			s.mu.Lock()
			usePeerDirect = s.peerFallbackMachines[strings.ToLower(machine)]
			s.mu.Unlock()
			if usePeerDirect {
				if peerOrigin := s.peerLookup(machine); peerOrigin != "" {
					if peerURL, pErr := BuildQuad100URL(peerOrigin, "/v0/drive/"+rest); pErr == nil {
						fallbackOrigin = peerOrigin
						fallbackPrefix = "/" + tailnet + "/" + machine
						fallbackURL = peerURL
					}
				} else {
					usePeerDirect = false
				}
			}
		}
	}

	var req *http.Request
	var err error
	usedPeerFallback := false
	if usePeerDirect && fallbackURL != "" {
		req, err = s.buildUpstreamRequest(st.ctx, method, fallbackOrigin, rawPath, fallbackURL, headers, body, true)
		usedPeerFallback = true
	} else {
		req, err = s.buildUpstreamRequest(st.ctx, method, s.baseOrigin, rawPath, targetURL, headers, body, false)
	}
	if err != nil {
		s.sendError(streamID, "INVALID_DESTINATION", err.Error(), false)
		return
	}

	client := s.getClient()
	resp, err := client.Do(req)

	if !usedPeerFallback && err == nil && resp.StatusCode == http.StatusBadGateway && resp.ContentLength == 0 && s.peerLookup != nil {
		if tailnet, machine, rest, ok := splitTaildrivePath(rawPath); ok {
			if peerOrigin := s.peerLookup(machine); peerOrigin != "" {
				if peerURL, pErr := BuildQuad100URL(peerOrigin, "/v0/drive/"+rest); pErr == nil && body == nil {
					_ = resp.Body.Close()
					peerReq, bErr := s.buildUpstreamRequest(st.ctx, method, peerOrigin, rawPath, peerURL, headers, nil, true)
					if bErr == nil {
						if peerResp, doErr := client.Do(peerReq); doErr == nil {
							resp = peerResp
							usedPeerFallback = true
							fallbackPrefix = "/" + tailnet + "/" + machine
							s.mu.Lock()
							s.peerFallbackMachines[strings.ToLower(machine)] = true
							s.mu.Unlock()
						}
					}
				}
			}
		}
	}

	if !usedPeerFallback && err != nil && body == nil && s.peerLookup != nil {
		if tailnet, machine, rest, ok := splitTaildrivePath(rawPath); ok {
			if peerOrigin := s.peerLookup(machine); peerOrigin != "" {
				if peerURL, pErr := BuildQuad100URL(peerOrigin, "/v0/drive/"+rest); pErr == nil {
					if peerReq, bErr := s.buildUpstreamRequest(st.ctx, method, peerOrigin, rawPath, peerURL, headers, nil, true); bErr == nil {
						if peerResp, doErr := client.Do(peerReq); doErr == nil {
							resp = peerResp
							err = nil
							usedPeerFallback = true
							fallbackPrefix = "/" + tailnet + "/" + machine
							s.mu.Lock()
							s.peerFallbackMachines[strings.ToLower(machine)] = true
							s.mu.Unlock()
						}
					}
				}
			}
		}
	}

	if err != nil {
		if errors.Is(st.ctx.Err(), context.Canceled) {
			return
		}
		code := "UPSTREAM_ERROR"
		if errors.Is(st.ctx.Err(), context.DeadlineExceeded) {
			code = "UPSTREAM_TIMEOUT"
		}
		s.sendError(streamID, code, err.Error(), true)
		return
	}
	defer resp.Body.Close()

	// Rewrite PROPFIND 207 XML hrefs when answered via PeerAPI fallback.
	if usedPeerFallback && method == "PROPFIND" && (resp.StatusCode == http.StatusMultiStatus || resp.StatusCode == http.StatusOK) {
		xmlData, rErr := io.ReadAll(resp.Body)
		if rErr != nil {
			s.sendError(streamID, "STREAM_READ_ERROR", rErr.Error(), true)
			return
		}
		rewritten := prefixPropfindHrefs(xmlData, fallbackPrefix)
		respHeaders := make(map[string]string, len(resp.Header))
		for k, vals := range resp.Header {
			lk := strings.ToLower(k)
			if len(vals) > 0 && lk != "content-length" && lk != "transfer-encoding" {
				respHeaders[lk] = strings.Join(vals, ", ")
			}
		}
		respHeaders["content-length"] = fmt.Sprintf("%d", len(rewritten))
		headBytes, _ := json.Marshal(RespHead{
			Status:     resp.StatusCode,
			StatusText: resp.Status,
			Headers:    respHeaders,
		})
		if err := s.fw.WriteFrame(streamID, FrameRespHead, FlagNone, headBytes); err != nil {
			return
		}
		if len(rewritten) == 0 {
			_ = s.fw.WriteFrame(streamID, FrameRespBody, FlagEndStream, nil)
			return
		}
		for off := 0; off < len(rewritten); off += MaxChunkSize {
			end := off + MaxChunkSize
			flags := FlagNone
			if end >= len(rewritten) {
				end = len(rewritten)
				flags = FlagEndStream
			}
			if err := s.fw.WriteFrame(streamID, FrameRespBody, flags, rewritten[off:end]); err != nil {
				return
			}
		}
		return
	}

	respHeaders := make(map[string]string, len(resp.Header))
	for k, vals := range resp.Header {
		if len(vals) > 0 {
			respHeaders[strings.ToLower(k)] = strings.Join(vals, ", ")
		}
	}
	headBytes, err := json.Marshal(RespHead{
		Status:     resp.StatusCode,
		StatusText: resp.Status,
		Headers:    respHeaders,
	})
	if err != nil {
		s.sendError(streamID, "ENCODE_ERROR", err.Error(), false)
		return
	}

	noBody := method == "HEAD" || resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusNotModified
	if noBody {
		_ = s.fw.WriteFrame(streamID, FrameRespHead, FlagEndStream, headBytes)
		return
	}
	if err := s.fw.WriteFrame(streamID, FrameRespHead, FlagNone, headBytes); err != nil {
		return
	}

	buf := make([]byte, MaxChunkSize)
	for {
		if st.ctx.Err() != nil {
			return
		}
		// Reserve send window credit before emitting body chunk.
		allow := st.sendWin.AcquireUpTo(MaxChunkSize)
		if allow == 0 {
			return
		}
		n, readErr := resp.Body.Read(buf[:allow])
		if n > 0 {
			if unused := allow - int64(n); unused > 0 {
				st.sendWin.Add(unused)
			}
			flags := FlagNone
			if errors.Is(readErr, io.EOF) {
				flags = FlagEndStream
			}
			if err := s.fw.WriteFrame(streamID, FrameRespBody, flags, buf[:n]); err != nil {
				return
			}
			if flags == FlagEndStream {
				return
			}
		} else {
			st.sendWin.Add(allow)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				_ = s.fw.WriteFrame(streamID, FrameRespBody, FlagEndStream, nil)
				return
			}
			if st.ctx.Err() == nil {
				s.sendError(streamID, "STREAM_READ_ERROR", readErr.Error(), true)
			}
			return
		}
	}
}

func (s *StreamSession) sendError(streamID uint32, code, msg string, retryable bool) {
	b, _ := json.Marshal(ErrorPayload{
		Code:      code,
		Message:   msg,
		Retryable: retryable,
	})
	_ = s.fw.WriteFrame(streamID, FrameError, FlagEndStream, b)
}
