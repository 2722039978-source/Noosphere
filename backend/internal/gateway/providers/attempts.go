package providers

import (
	"context"
	"errors"
	"sync/atomic"
)

// MaxRequestAttempts is shared by parameter negotiation, tool transport
// negotiation and eligible retries of the same logical inference.
const MaxRequestAttempts = 4

type attemptKey struct{}
type AttemptBudget struct {
	count atomic.Int32
}

func WithAttempts(ctx context.Context) (context.Context, *AttemptBudget) {
	if budget, ok := ctx.Value(attemptKey{}).(*AttemptBudget); ok {
		return ctx, budget
	}
	budget := &AttemptBudget{}
	return context.WithValue(ctx, attemptKey{}, budget), budget
}

func (b *AttemptBudget) Count() int { return int(b.count.Load()) }

type beforeSendKey struct{}

type sendCheckError struct{ error }

func (e *sendCheckError) Unwrap() error { return e.error }

// WithBeforeSend rechecks a frozen role even when an HTTP compatibility
// adjustment occurs inside an adapter.
func WithBeforeSend(ctx context.Context, check func() error) context.Context {
	if check == nil {
		return ctx
	}
	if previous, ok := ctx.Value(beforeSendKey{}).(func() error); ok {
		next := check
		check = func() error {
			if err := previous(); err != nil {
				return err
			}
			return next()
		}
	}
	return context.WithValue(ctx, beforeSendKey{}, check)
}

func beginAttempt(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if check, ok := ctx.Value(beforeSendKey{}).(func() error); ok {
		if err := check(); err != nil {
			return &sendCheckError{err}
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	if budget, ok := ctx.Value(attemptKey{}).(*AttemptBudget); ok {
		for {
			n := budget.count.Load()
			if n >= MaxRequestAttempts {
				return errors.New("已达到本次模型请求的 HTTP 尝试上限")
			}
			if budget.count.CompareAndSwap(n, n+1) {
				break
			}
		}
	}
	return nil
}
