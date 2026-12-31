package game

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"nabka"

	"github.com/fasthttp/websocket"
	"github.com/valyala/fasthttp"
)

// ServerConfig configures the game WebSocket server.
type ServerConfig struct {
	SeasonClock         func() time.Time
	Addr                string
	InactivityTimeout   time.Duration
	WriteTimeout        time.Duration
	SendBufferSize      int
	RegistrationTimeout time.Duration
	AllowAllOrigins     bool
	StaticFS            fs.FS
	DisableStatic       bool
	BuildID             string
	Telegram            TelegramConfig
}

// Server manages the fasthttp HTTP listener, WebSocket upgrader, Hub, and static file server.
type Server struct {
	config   ServerConfig
	buildID  string
	hub      *Hub
	telegram *TelegramBot
	upgrader websocket.FastHTTPUpgrader
	fastSrv  *fasthttp.Server

	fsHandler   fasthttp.RequestHandler
	fsCleanStop chan struct{}

	ctx            context.Context
	cancel         context.CancelFunc
	wg             sync.WaitGroup
	connWg         sync.WaitGroup
	connMu         sync.Mutex
	isShuttingDown bool

	ln net.Listener
	mu sync.Mutex
}

// NewServer initializes a new Server.
func NewServer(cfg ServerConfig) *Server {
	if cfg.InactivityTimeout <= 0 {
		cfg.InactivityTimeout = 30 * time.Second
	}
	if cfg.WriteTimeout <= 0 {
		cfg.WriteTimeout = 5 * time.Second
	}
	if cfg.SendBufferSize <= 0 {
		cfg.SendBufferSize = 512
	}
	if cfg.RegistrationTimeout <= 0 {
		cfg.RegistrationTimeout = 5 * time.Second
	}

	ctx, cancel := context.WithCancel(context.Background())
	hub := newHub(ctx, cfg.SeasonClock)

	if !cfg.DisableStatic && cfg.StaticFS == nil {
		cfg.StaticFS = nabka.FS()
	}

	buildID := cfg.BuildID
	if buildID == "" {
		buildID = os.Getenv("BUILD_ID")
	}
	if buildID == "" {
		buildID = os.Getenv("GIT_COMMIT")
	}
	if buildID == "" {
		buildID = fmt.Sprintf("nabka-%d", time.Now().Unix())
	}

	s := &Server{
		config:  cfg,
		buildID: buildID,
		hub:     hub,
		ctx:     ctx,
		cancel:  cancel,
	}

	if strings.TrimSpace(cfg.Telegram.BotToken) != "" && strings.TrimSpace(cfg.Telegram.ChatID) != "" {
		s.telegram = NewTelegramBot(cfg.Telegram, hub.SubmitTelegramChat, hub.SubmitTelegramRoll)
	}

	if cfg.StaticFS != nil {
		s.fsCleanStop = make(chan struct{})
		fastFS := &fasthttp.FS{
			FS:                 cfg.StaticFS,
			IndexNames:         []string{"index.html"},
			GenerateIndexPages: false,
			AcceptByteRange:    true,
			SkipCache:          true,
			CleanStop:          s.fsCleanStop,
		}
		s.fsHandler = fastFS.NewRequestHandler()
	}

	s.upgrader = websocket.FastHTTPUpgrader{
		CheckOrigin: func(ctx *fasthttp.RequestCtx) bool {
			if cfg.AllowAllOrigins {
				return true
			}
			return true
		},
		ReadBufferSize:  64 * 1024,
		WriteBufferSize: 64 * 1024,
	}

	s.fastSrv = &fasthttp.Server{
		Handler:           s.HandleRequest,
		KeepHijackedConns: true, // Required so conn.Close() terminates hijacked transport
	}

	return s
}

// Hub returns the underlying Hub.
func (s *Server) Hub() *Hub {
	return s.hub
}

// BuildID returns the server build identifier.
func (s *Server) BuildID() string {
	return s.buildID
}

// HandleRequest routes incoming HTTP requests to WebSocket upgrading or static file serving.
func (s *Server) HandleRequest(ctx *fasthttp.RequestCtx) {
	path := string(ctx.Path())
	if path == "/api/version" || path == "/version" {
		ctx.SetContentType("application/json; charset=utf-8")
		ctx.Response.Header.Set("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0")
		ctx.Response.Header.Set("Pragma", "no-cache")
		ctx.Response.Header.Set("Expires", "0")
		ctx.Response.Header.Set("X-Nabka-Version", s.buildID)
		ctx.SetBodyString(fmt.Sprintf(`{"version":%q,"status":"ok"}`, s.buildID))
		return
	}

	if path == "/ws" {
		queryUser := string(ctx.QueryArgs().Peek("username"))
		queryToken := string(ctx.QueryArgs().Peek("token"))
		if queryUser != "" {
			validName, err := ValidateUsername(queryUser)
			if err != nil {
				ctx.SetStatusCode(fasthttp.StatusBadRequest)
				ctx.SetBodyString(fmt.Sprintf("invalid username: %v", err))
				return
			}

			err = s.upgrader.Upgrade(ctx, func(conn *websocket.Conn) {
				s.connMu.Lock()
				if s.isShuttingDown {
					s.connMu.Unlock()
					_ = conn.Close()
					return
				}
				s.connWg.Add(1)
				s.connMu.Unlock()
				defer s.connWg.Done()

				s.handleRegisteredConnection(conn, validName, queryToken)
			})
			if err != nil {
				ctx.SetStatusCode(fasthttp.StatusBadRequest)
			}
			return
		}

		// Username not in query param: upgrade and await initial registration payload
		err := s.upgrader.Upgrade(ctx, func(conn *websocket.Conn) {
			s.connMu.Lock()
			if s.isShuttingDown {
				s.connMu.Unlock()
				_ = conn.Close()
				return
			}
			s.connWg.Add(1)
			s.connMu.Unlock()
			defer s.connWg.Done()

			s.handleUnregisteredConnection(conn)
		})
		if err != nil {
			ctx.SetStatusCode(fasthttp.StatusBadRequest)
		}
		return
	}

	if s.fsHandler != nil {
		ctx.Request.Header.Del("If-Modified-Since")
		ctx.Request.Header.Del("If-None-Match")
		s.fsHandler(ctx)
		ctx.Response.Header.Del("Last-Modified")
		ctx.Response.Header.Del("ETag")
		ctx.Response.Header.Set("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0, s-maxage=0, post-check=0, pre-check=0")
		ctx.Response.Header.Set("Pragma", "no-cache")
		ctx.Response.Header.Set("Expires", "0")
		ctx.Response.Header.Set("Surrogate-Control", "no-store")
		ctx.Response.Header.Set("CDN-Cache-Control", "no-store")
		ctx.Response.Header.Set("Cloudflare-CDN-Cache-Control", "no-store")
		ctx.Response.Header.Set("X-Nabka-Version", s.buildID)

		if path == "/favicon.ico" {
			ctx.Response.Header.Set("Content-Type", "image/x-icon")
		} else if path == "/favicon.svg" {
			ctx.Response.Header.Set("Content-Type", "image/svg+xml")
		} else if path == "/sw.js" {
			ctx.Response.Header.Set("Content-Type", "application/javascript; charset=utf-8")
		} else if strings.HasSuffix(path, ".mp3") {
			ctx.Response.Header.Set("Content-Type", "audio/mpeg")
		} else if strings.HasSuffix(path, ".glb") {
			ctx.Response.Header.Set("Content-Type", "model/gltf-binary")
		}
		return
	}

	ctx.SetStatusCode(fasthttp.StatusNotFound)
	ctx.SetBodyString("Not Found")
}

// handleRegisteredConnection runs for clients with validated username.
func (s *Server) handleRegisteredConnection(conn *websocket.Conn, username string, sessionToken ...string) {
	tok := ""
	if len(sessionToken) > 0 {
		tok = sessionToken[0]
	}
	client := NewClient(username, conn, s.hub, ClientConfig{
		InactivityTimeout: s.config.InactivityTimeout,
		WriteTimeout:      s.config.WriteTimeout,
		SendBufferSize:    s.config.SendBufferSize,
	}, tok)

	if !s.hub.Register(client, tok) {
		// Second user with the same username rejected
		_ = conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(4409, "username already taken"),
			time.Now().Add(s.config.WriteTimeout),
		)
		client.CloseSocket()
		return
	}

	var writers sync.WaitGroup
	writers.Add(1)
	go func() {
		defer writers.Done()
		client.WritePump()
	}()

	client.ReadPump()
	writers.Wait()
}

// handleUnregisteredConnection waits for an immediate initial registration msgpack message.
func (s *Server) handleUnregisteredConnection(conn *websocket.Conn) {
	conn.SetReadLimit(maxMessageSize)
	_ = conn.SetReadDeadline(time.Now().Add(s.config.RegistrationTimeout))

	msgType, payload, err := conn.ReadMessage()
	if err != nil {
		_ = conn.Close()
		return
	}

	if msgType != websocket.BinaryMessage {
		_ = conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.ClosePolicyViolation, "expected binary msgpack registration"),
			time.Now().Add(s.config.WriteTimeout),
		)
		_ = conn.Close()
		return
	}

	regReq, err := ParseRegisterRequest(payload)
	if err != nil {
		_ = conn.WriteControl(
			websocket.CloseMessage,
			websocket.FormatCloseMessage(websocket.ClosePolicyViolation, err.Error()),
			time.Now().Add(s.config.WriteTimeout),
		)
		_ = conn.Close()
		return
	}

	s.handleRegisteredConnection(conn, regReq.Username, regReq.Token)
}

// startTelegramBot launches the long-polling goroutine when Telegram is configured.
func (s *Server) startTelegramBot() {
	if s.telegram == nil {
		return
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.telegram.Run(s.ctx)
	}()
}

// Start begins serving on the configured address.
func (s *Server) Start() error {
	ln, err := net.Listen("tcp", s.config.Addr)
	if err != nil {
		return err
	}

	s.mu.Lock()
	s.ln = ln
	s.mu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		_ = s.fastSrv.Serve(ln)
	}()

	s.startTelegramBot()

	return nil
}

// ServeListener serves on a pre-created listener (useful for tests).
func (s *Server) ServeListener(ln net.Listener) error {
	s.mu.Lock()
	s.ln = ln
	s.mu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		_ = s.fastSrv.Serve(ln)
	}()

	s.startTelegramBot()

	return nil
}

// Addr returns the listener address.
func (s *Server) Addr() net.Addr {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ln != nil {
		return s.ln.Addr()
	}
	return nil
}

// Shutdown gracefully shuts down the server, active connections, and hub.
func (s *Server) Shutdown() error {
	s.connMu.Lock()
	s.isShuttingDown = true
	s.connMu.Unlock()

	s.cancel()

	var err error
	if s.fastSrv != nil {
		err = s.fastSrv.Shutdown()
	}

	s.hub.Stop()
	s.connWg.Wait()
	s.wg.Wait()

	if s.fsCleanStop != nil {
		close(s.fsCleanStop)
		s.fsCleanStop = nil
	}

	s.mu.Lock()
	if s.ln != nil {
		_ = s.ln.Close()
	}
	s.mu.Unlock()

	return err
}

// ErrDuplicateUsername is returned when trying to register an already taken username.
var ErrDuplicateUsername = errors.New("username already taken")
