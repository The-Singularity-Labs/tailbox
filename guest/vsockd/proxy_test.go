package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSanitizeAndBuildQuad100URL(t *testing.T) {
	okCases := []struct {
		in   string
		want string
	}{
		{"/", "http://100.100.100.100:8080/"},
		{"/tailnet/nas/media/hello%20world.mp4", "http://100.100.100.100:8080/tailnet/nas/media/hello%20world.mp4"},
		{"/tailnet/nas/media/?foo=1", "http://100.100.100.100:8080/tailnet/nas/media/?foo=1"},
	}
	for _, tc := range okCases {
		got, err := BuildQuad100URL(DefaultQuad100Base, tc.in)
		if err != nil {
			t.Fatalf("expected ok for %q, got err: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("for %q: want %q, got %q", tc.in, tc.want, got)
		}
	}

	badCases := []string{
		"",
		"http://evil.com/secret",
		"//evil.com/secret",
		"relative/path",
		"/ok\r\nInjected: yes",
		"/bad\\path",
	}
	for _, bad := range badCases {
		if _, err := BuildQuad100URL(DefaultQuad100Base, bad); err == nil {
			t.Fatalf("expected error for SSRF/invalid path %q", bad)
		}
	}
}

func startSessionPipe(t *testing.T, baseOrigin string, ctrl func(context.Context, []byte, func(any))) (*FrameWriter, <-chan Frame, func()) {
	t.Helper()
	clientR, serverW := io.Pipe()
	serverR, clientW := io.Pipe()

	sess := NewStreamSession(serverW, baseOrigin, func() *http.Client {
		return &http.Client{Timeout: 0}
	}, ctrl)

	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = sess.Serve(serverR)
		_ = serverW.Close()
	}()

	frames := make(chan Frame, 128)
	go func() {
		defer close(frames)
		for {
			f, err := ReadFrame(clientR)
			if err != nil {
				return
			}
			frames <- f
		}
	}()

	fw := NewFrameWriter(clientW)
	cleanup := func() {
		_ = clientW.Close()
		_ = clientR.Close()
		<-done
	}
	return fw, frames, cleanup
}

func TestMultiplexedWebDAVAndStreamingRange(t *testing.T) {
	var mu sync.Mutex
	store := map[string][]byte{
		"/t/m/rw/video.bin": bytes.Repeat([]byte("0123456789ABCDEF"), 256*1024/16), // 256 KiB
	}
	cancelledCh := make(chan struct{}, 1)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "PROPFIND":
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(207)
			_, _ = w.Write([]byte(`<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/t/m/rw/</D:href></D:response></D:multistatus>`))
		case "MKCOL":
			w.WriteHeader(http.StatusCreated)
		case "PUT":
			data, err := io.ReadAll(r.Body)
			if err != nil {
				w.WriteHeader(400)
				return
			}
			mu.Lock()
			store[r.URL.Path] = data
			mu.Unlock()
			w.Header().Set("ETag", `"etag-put-1"`)
			w.WriteHeader(http.StatusCreated)
		case "MOVE":
			dest := r.Header.Get("Destination")
			if !strings.HasPrefix(dest, "http://"+r.Host+"/") {
				w.WriteHeader(400)
				return
			}
			w.WriteHeader(http.StatusCreated)
		case "DELETE":
			mu.Lock()
			delete(store, r.URL.Path)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case "GET":
			if r.URL.Path == "/slow" {
				w.WriteHeader(200)
				flusher, _ := w.(http.Flusher)
				for i := 0; i < 100; i++ {
					select {
					case <-r.Context().Done():
						cancelledCh <- struct{}{}
						return
					default:
						_, _ = w.Write(bytes.Repeat([]byte("S"), 32*1024))
						if flusher != nil {
							flusher.Flush()
						}
						time.Sleep(20 * time.Millisecond)
					}
				}
				return
			}
			mu.Lock()
			data, ok := store[r.URL.Path]
			mu.Unlock()
			if !ok {
				w.WriteHeader(404)
				return
			}
			rng := r.Header.Get("Range")
			if strings.HasPrefix(rng, "bytes=") {
				parts := strings.Split(strings.TrimPrefix(rng, "bytes="), "-")
				start, _ := strconv.Atoi(parts[0])
				end, _ := strconv.Atoi(parts[1])
				if end >= len(data) {
					end = len(data) - 1
				}
				w.Header().Set("Content-Range", "bytes "+strconv.Itoa(start)+"-"+strconv.Itoa(end)+"/"+strconv.Itoa(len(data)))
				w.Header().Set("Content-Length", strconv.Itoa(end-start+1))
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(data[start : end+1])
				return
			}
			w.WriteHeader(200)
			_, _ = w.Write(data)
		default:
			w.WriteHeader(405)
		}
	}))
	defer srv.Close()

	fw, frames, cleanup := startSessionPipe(t, srv.URL, func(_ context.Context, payload []byte, reply func(any)) {
		reply(map[string]any{"op": "CTRL_PONG", "ok": true, "echo": string(payload)})
	})
	defer cleanup()

	// 1. Control plane ping
	if err := fw.WriteFrame(ControlStreamID, FrameCtrlMsg, FlagNone, []byte(`{"op":"CTRL_PING"}`)); err != nil {
		t.Fatal(err)
	}
	f := <-frames
	if f.StreamID != ControlStreamID || f.Type != FrameCtrlMsg {
		t.Fatalf("unexpected ctrl frame: %+v", f)
	}

	// 2. PROPFIND
	pfHead, _ := json.Marshal(ReqHead{Method: "PROPFIND", Path: "/t/m/rw/", Headers: map[string]string{"Depth": "1"}})
	if err := fw.WriteFrame(1, FrameReqHead, FlagEndStream, pfHead); err != nil {
		t.Fatal(err)
	}
	var got207 bool
	var pfBody bytes.Buffer
	for {
		fr := <-frames
		if fr.StreamID != 1 {
			t.Fatalf("unexpected stream %d", fr.StreamID)
		}
		if fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			got207 = rh.Status == 207
		} else if fr.Type == FrameRespBody {
			pfBody.Write(fr.Payload)
		} else if fr.Type == FrameError {
			t.Fatalf("PROPFIND error frame: %s", string(fr.Payload))
		}
		if fr.EndStream() {
			break
		}
	}
	if !got207 || !strings.Contains(pfBody.String(), "multistatus") {
		t.Fatalf("PROPFIND failed: got207=%v body=%s", got207, pfBody.String())
	}

	// 3. Streaming PUT (200 KiB across 64 KiB chunks)
	upload := bytes.Repeat([]byte("UPLOAD!"), 200*1024/7)
	putHead, _ := json.Marshal(ReqHead{
		Method:  "PUT",
		Path:    "/t/m/rw/up.bin",
		Headers: map[string]string{"Content-Length": strconv.Itoa(len(upload))},
	})
	if err := fw.WriteFrame(3, FrameReqHead, FlagNone, putHead); err != nil {
		t.Fatal(err)
	}
	for off := 0; off < len(upload); off += MaxChunkSize {
		end := off + MaxChunkSize
		flags := FlagNone
		if end >= len(upload) {
			end = len(upload)
			flags = FlagEndStream
		}
		if err := fw.WriteFrame(3, FrameReqBody, flags, upload[off:end]); err != nil {
			t.Fatal(err)
		}
	}
	var putStatus int
	var winUpdates uint32
	for {
		fr := <-frames
		if fr.StreamID != 3 {
			continue
		}
		if fr.Type == FrameWindowUpdate {
			d, _ := DecodeWindowUpdate(fr.Payload)
			winUpdates += d
		} else if fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			putStatus = rh.Status
		}
		if fr.EndStream() {
			break
		}
	}
	if putStatus != 201 || int(winUpdates) != len(upload) {
		t.Fatalf("PUT failed: status=%d winUpdates=%d want=%d", putStatus, winUpdates, len(upload))
	}

	// 4. Range GET (bytes=1000-4095)
	rangeHead, _ := json.Marshal(ReqHead{
		Method:  "GET",
		Path:    "/t/m/rw/video.bin",
		Headers: map[string]string{"Range": "bytes=1000-4095"},
	})
	if err := fw.WriteFrame(5, FrameReqHead, FlagEndStream, rangeHead); err != nil {
		t.Fatal(err)
	}
	var got206 bool
	var rangeBody bytes.Buffer
	for {
		fr := <-frames
		if fr.StreamID != 5 {
			continue
		}
		if fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			got206 = rh.Status == 206
		} else if fr.Type == FrameRespBody {
			rangeBody.Write(fr.Payload)
		}
		if fr.EndStream() {
			break
		}
	}
	if !got206 || rangeBody.Len() != 3096 {
		t.Fatalf("Range GET failed: got206=%v len=%d", got206, rangeBody.Len())
	}

	// 5. MOVE Destination rewrite check
	mvHead, _ := json.Marshal(ReqHead{
		Method:  "MOVE",
		Path:    "/t/m/rw/up.bin",
		Headers: map[string]string{"Destination": "/t/m/rw/moved.bin"},
	})
	if err := fw.WriteFrame(7, FrameReqHead, FlagEndStream, mvHead); err != nil {
		t.Fatal(err)
	}
	var mvStatus int
	for {
		fr := <-frames
		if fr.StreamID == 7 && fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			mvStatus = rh.Status
		}
		if fr.StreamID == 7 && fr.EndStream() {
			break
		}
	}
	if mvStatus != 201 {
		t.Fatalf("MOVE failed: status=%d", mvStatus)
	}

	// 6. Mid-stream CANCEL propagation
	slowHead, _ := json.Marshal(ReqHead{Method: "GET", Path: "/slow"})
	if err := fw.WriteFrame(9, FrameReqHead, FlagEndStream, slowHead); err != nil {
		t.Fatal(err)
	}
	fr := <-frames
	if fr.StreamID != 9 || fr.Type != FrameRespHead {
		t.Fatalf("expected slow stream RESP_HEAD, got %+v", fr)
	}
	if err := fw.WriteFrame(9, FrameCancel, FlagEndStream, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-cancelledCh:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream request was not cancelled after FrameCancel")
	}

	// 7. Disallowed method rejected
	badHead, _ := json.Marshal(ReqHead{Method: "TRACE", Path: "/"})
	if err := fw.WriteFrame(11, FrameReqHead, FlagEndStream, badHead); err != nil {
		t.Fatal(err)
	}
	for {
		fr := <-frames
		if fr.StreamID == 11 {
			if fr.Type != FrameError {
				t.Fatalf("expected FrameError for TRACE, got %+v", fr)
			}
			break
		}
	}
}

func TestPeerAPIFallbackAndHrefPrefix(t *testing.T) {
	got := string(prefixPropfindHrefs([]byte(`<D:multistatus><D:response><D:href>/mediarw/notes.md</D:href></D:response></D:multistatus>`), "/127.0.0.1/nas-01"))
	if !strings.Contains(got, "<D:href>/127.0.0.1/nas-01/mediarw/notes.md</D:href>") {
		t.Fatalf("unexpected prefixed hrefs: %s", got)
	}

	// Simulate Quad100 returning empty-body 502 (Headscale compositedav empty-scheme quirk)
	quad100Mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "0")
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer quad100Mock.Close()

	var peerPutPath string
	peerMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PROPFIND" && r.URL.Path == "/v0/drive/mediarw/" {
			w.WriteHeader(207)
			_, _ = w.Write([]byte(`<D:multistatus><D:response><D:href>/mediarw/notes.md</D:href></D:response></D:multistatus>`))
			return
		}
		if r.Method == "PUT" {
			peerPutPath = r.URL.Path
			_, _ = io.ReadAll(r.Body)
			w.WriteHeader(201)
			return
		}
		w.WriteHeader(404)
	}))
	defer peerMock.Close()

	clientR, serverW := io.Pipe()
	serverR, clientW := io.Pipe()
	sess := NewStreamSession(serverW, quad100Mock.URL, func() *http.Client { return &http.Client{} }, nil, func(m string) string {
		if m == "nas-01" {
			return peerMock.URL
		}
		return ""
	})
	go func() {
		_ = sess.Serve(serverR)
		_ = serverW.Close()
	}()
	frames := make(chan Frame, 32)
	go func() {
		defer close(frames)
		for {
			f, err := ReadFrame(clientR)
			if err != nil {
				return
			}
			frames <- f
		}
	}()
	fw := NewFrameWriter(clientW)
	defer func() {
		_ = clientW.Close()
		_ = clientR.Close()
	}()

	// PROPFIND triggers fallback and caches machine fallback state
	pf, _ := json.Marshal(ReqHead{Method: "PROPFIND", Path: "/127.0.0.1/nas-01/mediarw/", Headers: map[string]string{"Depth": "1"}})
	if err := fw.WriteFrame(1, FrameReqHead, FlagEndStream, pf); err != nil {
		t.Fatal(err)
	}
	var status int
	var xmlBuf bytes.Buffer
	for {
		fr := <-frames
		if fr.StreamID != 1 {
			continue
		}
		if fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			status = rh.Status
		} else if fr.Type == FrameRespBody {
			xmlBuf.Write(fr.Payload)
		}
		if fr.EndStream() {
			break
		}
	}
	if status != 207 || !strings.Contains(xmlBuf.String(), "/127.0.0.1/nas-01/mediarw/notes.md") {
		t.Fatalf("PeerAPI fallback PROPFIND failed: status=%d xml=%s", status, xmlBuf.String())
	}

	// Subsequent PUT streams directly to PeerAPI /v0/drive/...
	put, _ := json.Marshal(ReqHead{Method: "PUT", Path: "/127.0.0.1/nas-01/mediarw/new.txt", Headers: map[string]string{"Content-Length": "4"}})
	_ = fw.WriteFrame(3, FrameReqHead, FlagNone, put)
	_ = fw.WriteFrame(3, FrameReqBody, FlagEndStream, []byte("test"))
	var putStatus int
	for {
		fr := <-frames
		if fr.StreamID == 3 && fr.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(fr.Payload, &rh)
			putStatus = rh.Status
		}
		if fr.StreamID == 3 && fr.EndStream() {
			break
		}
	}
	if putStatus != 201 || peerPutPath != "/v0/drive/mediarw/new.txt" {
		t.Fatalf("PeerAPI cached PUT failed: status=%d path=%q", putStatus, peerPutPath)
	}
}

func TestLargeStreamingPutIntegrity(t *testing.T) {
	const totalSize = 1536 * 1024 // 1.5 MiB (> DefaultWindow 512 KiB)
	expected := make([]byte, totalSize)
	for i := range expected {
		expected[i] = byte((i*31 + 17) & 0xff)
	}

	var received []byte
	var srvErr error
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" {
			http.Error(w, "method", http.StatusMethodNotAllowed)
			return
		}
		received, srvErr = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	}))
	defer srv.Close()

	clientR, serverW := io.Pipe()
	serverR, clientW := io.Pipe()
	session := NewStreamSession(serverW, srv.URL, func() *http.Client { return srv.Client() }, nil)
	go func() {
		_ = session.Serve(serverR)
		_ = serverW.Close()
	}()

	frames := make(chan Frame, 64)
	go func() {
		defer close(frames)
		for {
			f, err := ReadFrame(clientR)
			if err != nil {
				return
			}
			frames <- f
		}
	}()

	fw := NewFrameWriter(clientW)
	defer func() {
		_ = clientW.Close()
		_ = clientR.Close()
	}()

	head, _ := json.Marshal(ReqHead{
		Method:  "PUT",
		Path:    "/t/m/rw/large.epub",
		Headers: map[string]string{"Content-Length": strconv.Itoa(totalSize)},
	})
	if err := fw.WriteFrame(1, FrameReqHead, FlagNone, head); err != nil {
		t.Fatal(err)
	}

	// Stream chunks in goroutine while draining WindowUpdate / Resp frames concurrently
	doneWrite := make(chan error, 1)
	go func() {
		for off := 0; off < totalSize; off += MaxChunkSize {
			end := off + MaxChunkSize
			flags := FlagNone
			if end >= totalSize {
				end = totalSize
				flags = FlagEndStream
			}
			if err := fw.WriteFrame(1, FrameReqBody, flags, expected[off:end]); err != nil {
				doneWrite <- err
				return
			}
		}
		doneWrite <- nil
	}()

	var status int
	var winUpdates int
	for f := range frames {
		if f.StreamID != 1 {
			continue
		}
		if f.Type == FrameWindowUpdate {
			winUpdates++
		} else if f.Type == FrameRespHead {
			var rh RespHead
			_ = json.Unmarshal(f.Payload, &rh)
			status = rh.Status
		}
		if f.EndStream() {
			break
		}
	}
	if err := <-doneWrite; err != nil {
		t.Fatalf("write failed: %v", err)
	}
	if srvErr != nil {
		t.Fatalf("server read error: %v", srvErr)
	}
	if status != http.StatusCreated {
		t.Fatalf("expected 201, got %d", status)
	}
	if winUpdates == 0 {
		t.Fatalf("expected WindowUpdate frames during 1.5 MiB upload")
	}
	if !bytes.Equal(received, expected) {
		t.Fatalf("uploaded bytes mismatch: got %d want %d", len(received), len(expected))
	}
}
