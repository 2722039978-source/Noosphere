//go:build !linux

package main

import "net/http"

func monitorDesktopRenderer(next http.Handler) (http.Handler, func()) {
	return next, func() {}
}
