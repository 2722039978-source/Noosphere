package secure

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"sync"
)

const (
	credTarget = "Noosphere/GatewayKey"
	keySize    = 32
)

type Status string

const (
	NotFound         Status = "not_found"
	Locked           Status = "locked"
	PermissionDenied Status = "permission_denied"
	Unavailable      Status = "unavailable"
	Corrupt          Status = "corrupt"
	alreadyExists    Status = "already_exists"
)

type StoreError struct {
	Provider string
	Status   Status
}

func (e *StoreError) Error() string {
	return fmt.Sprintf("%s credential store: %s", e.Provider, e.Status)
}

// SecretStore holds the single installation master key. Creation is attempted
// only after a successful lookup proves the key is absent.
type SecretStore interface {
	Provider() string
	Load(context.Context) ([]byte, error)
	Create(context.Context, []byte) error
}

func SystemStore() SecretStore { return platformStore{} }

func storeError(store SecretStore, status Status) *StoreError {
	return &StoreError{Provider: store.Provider(), Status: status}
}

func LoadKey(ctx context.Context, store SecretStore) ([]byte, error) {
	key, err := store.Load(ctx)
	if err == nil && len(key) != keySize {
		return nil, storeError(store, Corrupt)
	}
	return key, err
}

var createMu sync.Mutex

func GetOrCreateKey(ctx context.Context, store SecretStore) ([]byte, error) {
	createMu.Lock()
	defer createMu.Unlock()
	key, err := LoadKey(ctx, store)
	if err == nil {
		return key, nil
	}
	var failure *StoreError
	if !errors.As(err, &failure) || failure.Status != NotFound {
		return nil, err
	}
	key, err = GenerateKey()
	if err != nil {
		return nil, err
	}
	err = store.Create(ctx, key)
	clear(key)
	if err != nil && (!errors.As(err, &failure) || failure.Status != alreadyExists) {
		return nil, err
	}
	return LoadKey(ctx, store)
}

// ─── AES-256-GCM ───

// Encrypt encrypts plaintext with AES-256-GCM using the given 32-byte key.
// Returns base64-encoded ciphertext (nonce + encrypted data + tag).
func Encrypt(key []byte, plaintext string) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("aes: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("nonce: %w", err)
	}
	ciphertext := gcm.Seal(nonce, nonce, []byte(plaintext), nil)
	return base64.StdEncoding.EncodeToString(ciphertext), nil
}

// Decrypt decrypts a base64-encoded ciphertext using the given 32-byte key.
func Decrypt(key []byte, encoded string) (string, error) {
	ciphertext, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("base64: %w", err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("aes: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("gcm: %w", err)
	}
	nonceSize := gcm.NonceSize()
	if len(ciphertext) < nonceSize {
		return "", fmt.Errorf("ciphertext too short")
	}
	nonce, ciphertext := ciphertext[:nonceSize], ciphertext[nonceSize:]
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("decrypt: %w", err)
	}
	return string(plaintext), nil
}

// GenerateKey creates a random 32-byte AES-256 key.
func GenerateKey() ([]byte, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	return key, nil
}
