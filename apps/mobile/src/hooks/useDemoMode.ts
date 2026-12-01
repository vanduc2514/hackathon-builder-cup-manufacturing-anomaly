/**
 * Demo mode: the technician app ships with curated demo work orders and a scripted Copilot.
 * Turning demo mode off switches the app to production behaviour for the live incident:
 * only real work orders from the backend, and the real Gemini Live Copilot (audio + AR video).
 * Persisted so a demo laptop and a real phone can keep different settings.
 */
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'kaizen.demo-mode';
const listeners = new Set<() => void>();

function read(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return localStorage.getItem(STORAGE_KEY) !== 'off';
}

let demoMode = read();

function emit(): void {
  listeners.forEach((fn) => fn());
}

export function setDemoMode(next: boolean): void {
  demoMode = next;
  if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, next ? 'on' : 'off');
  emit();
}

export function toggleDemoMode(): void {
  setDemoMode(!demoMode);
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): boolean {
  return demoMode;
}

export function useDemoMode(): { demoMode: boolean; setDemoMode: typeof setDemoMode } {
  return { demoMode: useSyncExternalStore(subscribe, getSnapshot), setDemoMode };
}
