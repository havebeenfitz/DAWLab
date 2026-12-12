/**
 * App-wide notices, shown by <Toaster/> in the Layout. Use instead of alert():
 * notices don't block the app and explain what to do next.
 */
export type NoticeKind = 'info' | 'success' | 'error';

export interface Notice {
  id: number;
  kind: NoticeKind;
  title: string;
  detail?: string;
  /** Milliseconds; 0 keeps it until dismissed. */
  timeout: number;
  /** Buttons; each one closes the notice when pressed. */
  actions?: NoticeAction[];
}

export interface NoticeAction {
  label: string;
  run: () => void | Promise<void>;
  primary?: boolean;
}

type Listener = (notices: Notice[]) => void;

let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

function publish(next: Notice[]) {
  notices = next;
  for (const l of listeners) l(notices);
}

export function subscribeNotices(listener: Listener): () => void {
  listeners.add(listener);
  listener(notices);
  return () => { listeners.delete(listener); };
}

export function dismissNotice(id: number) {
  publish(notices.filter((n) => n.id !== id));
}

/** Long enough to read: about 60 ms a character, at least the kind's base, at most 15 s. */
function readingTime(kind: NoticeKind, title: string, detail?: string): number {
  const base = kind === 'error' ? 8000 : 4000;
  return Math.min(15000, Math.max(base, (title.length + (detail?.length ?? 0)) * 60));
}

function push(kind: NoticeKind, title: string, detail?: string, timeout?: number, actions?: NoticeAction[]): number {
  const id = nextId++;
  const notice: Notice = { id, kind, title, detail, timeout: timeout ?? readingTime(kind, title, detail), actions };
  // At most four at once: the oldest timed notice goes first, a question stays.
  const kept = [...notices];
  while (kept.length > 3) {
    const i = kept.findIndex((n) => n.timeout > 0);
    kept.splice(i === -1 ? 0 : i, 1);
  }
  publish([...kept, notice]);
  if (notice.timeout > 0) setTimeout(() => dismissNotice(id), notice.timeout);
  return id;
}

/** Strips Electron's "Error invoking remote method '…': Error:" prefix. */
export function errorMessage(err: unknown): string {
  return String((err as Error)?.message ?? err ?? 'Something went wrong.')
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    .replace(/^Error: /, '');
}

export const notify = {
  info: (title: string, detail?: string) => push('info', title, detail),
  /** Stays until a button or the close button is pressed. */
  ask: (title: string, detail: string, actions: NoticeAction[]) => push('info', title, detail, 0, actions),
  success: (title: string, detail?: string) => push('success', title, detail),
  /** Goes away by itself like `info`, with buttons (e.g. Undo) until then. */
  withActions: (title: string, detail: string, actions: NoticeAction[]) => push('info', title, detail, undefined, actions),
  error: (title: string, detail?: unknown) =>
    push('error', title, detail === undefined ? undefined : typeof detail === 'string' ? detail : errorMessage(detail)),
};
