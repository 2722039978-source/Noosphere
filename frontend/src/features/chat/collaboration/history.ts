import type { ChatMessage } from '../chat-store';
import type { ModelConfig } from '@/lib/api';
import { byteSize, localDestination } from './plan';

/** Kept on the user turn as well as its answer so switching a connection cannot leak either. */
export interface MessageScope {
  controller: string;
  origin: string;
  model: string;
  localOnly: boolean;
  fingerprint?: string;
}

export function recipientScope(model?: ModelConfig): MessageScope | undefined {
  if (!model) return;
  let origin = '';
  try { origin = new URL(model.base_url).origin; } catch { /* A provider default has no configured URL. */ }
  return { controller: model.id, origin, model: JSON.stringify([model.provider, model.model_name]), localOnly: localDestination(model),
    fingerprint: model.capabilities?.fingerprint };
}

export function sameRecipient(scope?: MessageScope, target?: MessageScope) {
  return !scope || !!target && scope.controller === target.controller && scope.origin === target.origin &&
    scope.model === target.model && (!scope.localOnly || target.localOnly) &&
    (!scope.fingerprint || scope.fingerprint === target.fingerprint);
}

export function shareableMessages(messages: ChatMessage[], target: MessageScope | undefined, projectPath: string) {
  return messages.filter(m => !m.error && !m.streaming && m.status !== 'cancelled' && m.status !== 'interrupted' &&
    m.status !== 'failed' && m.content && (m.sourceProjectPath === undefined || m.sourceProjectPath === projectPath) &&
    sameRecipient(m.shareScope, target));
}

export function collaborationHistory(messages: ChatMessage[], model: ModelConfig | undefined, projectPath: string, localOnly: boolean) {
  const target = recipientScope(model);
  const result: string[] = [];
  let remaining = 48000;
  // Include whole, settled pairs from this project only. Never copy thought fields,
  // task logs, pending tool calls, or raw attachments into a new role's context.
  for (let i = messages.length - 1; i > 0; i--) {
    const pair = [messages[i - 1], messages[i]];
    if (pair[0].role !== 'user' || pair[1].role !== 'assistant') continue;
    i--;
    if (pair.some(m => m.evidenceSnapshotOnly || m.shareScope?.localOnly && !localOnly) ||
      shareableMessages(pair, target, projectPath).length !== 2) continue;
    const block = pair.map(m => m.role + ': ' + m.content).join('\n');
    const size = byteSize(block) + (result.length ? 2 : 0);
    if (size > remaining) break;
    result.push(block);
    remaining -= size;
  }
  return result.reverse().join('\n\n');
}
