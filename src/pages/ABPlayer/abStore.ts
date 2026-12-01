import { useSyncExternalStore } from "react";

/** One sound in the standalone A/B player: an audio file, or a project version's preview. */
export type ABItem =
  | { id: string; kind: "file"; label: string; path: string }
  | { id: string; kind: "preview"; label: string; project: string; commitId: string; previewFile: string };

const STORAGE_KEY = "dawlab.abPlayer.items";
const AUDIO_EXT = /\.(wav|mp3|aif|aiff|flac|m4a|ogg)$/i;

function read(): ABItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((i) => i && typeof i.id === "string") : [];
  } catch {
    return [];
  }
}

let items: ABItem[] = read();
const listeners = new Set<() => void>();

function set(next: ABItem[]) {
  items = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); } catch { /* kept for this session only */ }
  listeners.forEach((l) => l());
}

export const getABItems = () => items;

export function subscribeAB(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useABItems(): ABItem[] {
  return useSyncExternalStore(subscribeAB, getABItems);
}

const baseName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "");

/** Adds audio files (paths); skips non-audio and ones already in the list. Returns how many were added. */
export function addABFiles(paths: string[]): number {
  const have = new Set(items.flatMap((i) => (i.kind === "file" ? [i.path] : [])));
  const fresh = paths
    .filter((p) => AUDIO_EXT.test(p) && !have.has(p))
    .map((p): ABItem => ({ id: `file:${p}`, kind: "file", label: baseName(p), path: p }));
  if (fresh.length) set([...items, ...fresh]);
  return fresh.length;
}

export function addABPreview(p: { project: string; commitId: string; previewFile: string; label: string }): boolean {
  const id = `preview:${p.project}:${p.commitId}`;
  if (items.some((i) => i.id === id)) return false;
  set([...items, { id, kind: "preview", ...p }]);
  return true;
}

export const hasABItem = (id: string) => items.some((i) => i.id === id);
export const previewItemId = (project: string, commitId: string) => `preview:${project}:${commitId}`;

export function removeABItem(id: string) {
  set(items.filter((i) => i.id !== id));
}

export function clearAB() {
  set([]);
}
