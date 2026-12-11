import { useSyncExternalStore } from 'react';

let startupRevealCount = 0;
let startupHolding = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setStartupHolding(value: boolean) {
  if (startupHolding === value) return;
  startupHolding = value;
  emit();
}

export function notifyStartupRevealed() {
  startupHolding = false;
  startupRevealCount += 1;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStartupRevealCount() {
  return useSyncExternalStore(subscribe, () => startupRevealCount, () => startupRevealCount);
}

export function useStartupHolding() {
  return useSyncExternalStore(subscribe, () => startupHolding, () => startupHolding);
}
