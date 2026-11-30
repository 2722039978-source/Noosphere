import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './load-source.mjs';

const { imageInputBlocker } = await loadSource('../src/lib/model-capabilities.ts');

test('supported visual adapters can send images in chat and in Agent mode', () => {
  for (const provider of ['deepseek', 'claude', 'anthropic', 'gemini', 'google', 'openai', 'openai_compatible', 'ollama']) {
    const model = { provider, model_name: 'fixture', protocol_options: { vision: true } };
    assert.equal(imageInputBlocker(model, false), '', provider);
    assert.equal(imageInputBlocker(model, true), '', provider);
  }
});

test('DeepSeek Flash defaults to visual input and explicit disables take precedence', () => {
  const flash = { provider: 'deepseek', model_name: 'deepseek-flash' };
  assert.equal(imageInputBlocker(flash, true), '');
  assert.ok(imageInputBlocker({ ...flash, protocol_options: { vision: false } }, true));
  assert.ok(imageInputBlocker({ ...flash, metadata: { features: { vision: 'unsupported' } } }, false));
  assert.ok(imageInputBlocker({ ...flash, model_name: 'deepseek-v4-pro' }, false));
  assert.ok(imageInputBlocker({ ...flash, provider: 'openai_compatible' }, false));
  assert.ok(imageInputBlocker({ ...flash, provider: 'openvino', protocol_options: { vision: true } }, false));
});
