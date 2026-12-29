package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	me "github.com/noosphere/backend/internal/middleware"
)

const managedReadyPrefix = "NOOSPHERE_READY "

func serve(app *App, managed bool, input io.Reader, output io.Writer) (err error) {
	parent := context.Background()
	if managed {
		parent = watchDesktopParent(input)
	}
	return serveWithParent(app, managed, parent, output)
}

func watchDesktopParent(input io.Reader) context.Context {
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		defer cancel()
		_, _ = io.Copy(io.Discard, input)
	}()
	return ctx
}

func serveWithParent(app *App, managed bool, parent context.Context, output io.Writer) (err error) {
	defer func() { err = errors.Join(err, app.Close()) }()
	if parent.Err() != nil {
		return nil
	}
	addr := net.JoinHostPort(app.Config.Server.Host, strconv.Itoa(app.Config.Server.Port))
	if managed {
		addr = "127.0.0.1:0"
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer listener.Close()

	var routes http.Handler = app.Mux
	if managed {
		var release func()
		routes, release = monitorDesktopRenderer(routes)
		defer release()
	}
	handler := me.Chain(
		routes,
		me.RequestID,
		me.Logger,
		me.Recovery,
		me.CORS(app.Config.Server.AllowedOrigins),
		me.BearerAuth(os.Getenv("NOOSPHERE_BACKEND_TOKEN")),
	)
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		// Streaming chat responses can outlast a fixed write deadline.
		IdleTimeout:    60 * time.Second,
		MaxHeaderBytes: 1 << 20,
	}
	if managed {
		if _, err := fmt.Fprintln(output, managedReadyPrefix+strconv.Itoa(listener.Addr().(*net.TCPAddr).Port)); err != nil {
			return fmt.Errorf("report managed listener: %w", err)
		}
	}
	log.Println("Noosphere Backend ready:", listener.Addr())

	signals, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()
	served := make(chan error, 1)
	go func() { served <- srv.Serve(listener) }()
	select {
	case err = <-served:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-signals.Done():
	case <-parent.Done():
	}

	if app.ModelLab != nil {
		app.ModelLab.StopAdmission()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		// Force HTTP connections closed, then let App.Close drain owned workers.
		log.Printf("HTTP shutdown: %v", err)
		return srv.Close()
	}
	return nil
}
