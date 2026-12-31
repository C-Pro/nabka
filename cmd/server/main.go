package main

import (
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"nabka/pkg/game"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	addr := ":" + port

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	slog.SetDefault(logger)

	cfg := game.ServerConfig{
		SeasonClock:         time.Now,
		Addr:                addr,
		InactivityTimeout:   30 * time.Second,
		WriteTimeout:        5 * time.Second,
		SendBufferSize:      512,
		RegistrationTimeout: 5 * time.Second,
		AllowAllOrigins:     true,
	}

	switch os.Getenv("NABKA_SEASON") {
	case "christmas":
		cfg.SeasonClock = func() time.Time { return time.Date(2026, time.December, 25, 0, 0, 0, 0, time.UTC) }
	case "normal":
		cfg.SeasonClock = nil
	}

	tgCfg := game.TelegramConfig{
		BotToken:        os.Getenv("TELEGRAM_BOT_TOKEN"),
		ChatID:          os.Getenv("TELEGRAM_CHAT_ID"),
		RollBotUsername: os.Getenv("TELEGRAM_ROLL_BOT_USERNAME"),
		EnableTestRoll:  os.Getenv("TELEGRAM_ENABLE_TEST_ROLL") == "1",
		APIBaseURL:      os.Getenv("TELEGRAM_API_BASE"),
	}
	if tgCfg.BotToken != "" && tgCfg.ChatID == "" {
		slog.Warn("TELEGRAM_BOT_TOKEN set without TELEGRAM_CHAT_ID; Telegram polling disabled")
		tgCfg.BotToken = ""
	}
	if tgCfg.ChatID != "" && tgCfg.BotToken == "" {
		slog.Warn("TELEGRAM_CHAT_ID set without TELEGRAM_BOT_TOKEN; Telegram polling disabled")
		tgCfg.ChatID = ""
	}
	cfg.Telegram = tgCfg
	if tgCfg.BotToken != "" && tgCfg.ChatID != "" {
		slog.Info("Telegram arena integration enabled",
			"chat_id", tgCfg.ChatID,
			"roll_bot", tgCfg.RollBotUsername,
			"test_roll", tgCfg.EnableTestRoll,
		)
	}
	if _, err := os.Stat("static/index.html"); err == nil {
		cfg.StaticFS = os.DirFS("static")
		slog.Info("Serving static assets from local disk directory (static/)")
	}

	server := game.NewServer(cfg)

	slog.Info("Starting multiplayer WebSocket game server",
		"addr", addr,
		"ws_endpoint", "/ws",
		"static_endpoint", "/",
		"inactivity_timeout", cfg.InactivityTimeout,
		"format", "msgpack",
	)

	if err := server.Start(); err != nil {
		slog.Error("Failed to start server", "error", err)
		os.Exit(1)
	}

	// Wait for termination signal
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	sig := <-sigCh

	slog.Info("Received signal, initiating graceful shutdown...", "signal", sig.String())

	if err := server.Shutdown(); err != nil {
		slog.Error("Error during shutdown", "error", err)
		os.Exit(1)
	}

	slog.Info("Server stopped successfully")
}
