import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { hub, describeSync, loadHome, onJoinLink, onSyncStatus, onParallelPlacement, renameMessages, errorText, type SharedFolder, type SyncMessage, type SyncStatus } from './hub';
import { describePlacement } from '../../../shared/forks';
import { ShareFolderDialog } from './ShareFolderDialog';
import { JoinFolderDialog } from './JoinFolderDialog';
import { ShareProjectDialog } from './ShareProjectDialog';
import { describeChange } from './RootSection';
import { notify } from '@/lib/notify';

interface SharingContextValue {
  /** Shared folders on this Mac, by Library folder id. */
  folders: Record<string, SharedFolder>;
  /** Latest background sync state, by Library folder id. */
  status: Record<string, SyncStatus>;
  refresh: () => Promise<void>;
  shareFolder: (folderId: string, folderName: string) => void;
  shareProject: (projectName: string) => void;
  join: (prefill?: string) => void;
  /** Pull and push a shared folder now; reports the outcome as a notice. */
  syncNow: (folderId: string) => Promise<void>;
}

const SharingContext = createContext<SharingContextValue | null>(null);

/** Tells the Library to reload, and optionally to show a folder. */
export function announceLibraryChange(folderId?: string) {
  window.dispatchEvent(new CustomEvent('dawlab:library-changed', { detail: { folderId } }));
}

export function SharingProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [folders, setFolders] = useState<Record<string, SharedFolder>>({});
  const [status, setStatus] = useState<Record<string, SyncStatus>>({});
  const [shareTarget, setShareTarget] = useState<{ folderId: string; folderName: string } | null>(null);
  const [projectTarget, setProjectTarget] = useState<string | null>(null);
  const [joinPrefill, setJoinPrefill] = useState<string | null>(null);
  // Folders synced by hand: their outcome is reported by syncNow, not by the background notice.
  const manual = useRef(new Set<string>());
  /** Waiting renames and missing folders already told: each is told once. */
  const waitingAnnounced = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      const list = await hub.listFolders();
      setFolders(Object.fromEntries(list.map((f) => [f.folderId, f])));
    } catch {
      // No user yet, or the main process is still starting: nothing is shared.
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // Notices show paths in your home folder as ~/…
  useEffect(() => { void loadHome(); }, []);

  const handOverToFolder = useCallback((folderId: string, folderName: string) => {
    setProjectTarget(null);
    setShareTarget({ folderId, folderName });
  }, []);

  const foldersRef = useRef(folders);
  foldersRef.current = folders;

  /** A notice that needs a choice stays, with buttons that make it. */
  const askAbout = useCallback((folderId: string, m: SyncMessage) => {
    const openSettings = () => setShareTarget({ folderId, folderName: foldersRef.current[folderId]?.name ?? 'Shared folder' });
    if (m.ask?.kind === 'useFolder') {
      const root = m.ask.root;
      notify.ask(m.title, m.body, [
        {
          label: 'Use that folder',
          primary: true,
          run: async () => {
            try {
              notify.success('Done', describeChange(await hub.setRoot(folderId, root, false)));
            } catch (err) {
              notify.error('Couldn’t change the folder', errorText(err));
            }
          },
        },
        {
          label: 'Keep as it is',
          run: async () => {
            try { await hub.keepRoot(folderId); } catch (err) { notify.error('Couldn’t save that', errorText(err)); }
          },
        },
      ]);
    } else {
      notify.ask(m.title, m.body, [{ label: 'Choose a folder', primary: true, run: openSettings }]);
    }
  }, []);

  useEffect(() => onSyncStatus((s) => {
    setStatus((prev) => ({ ...prev, [s.folderId]: s }));
    if (s.state === 'syncing') return;
    refresh();
    const added = s.result?.addedProjects ?? [];
    const pulled = s.result?.pulledVersions ?? 0;
    const removed = s.result?.removedProjects ?? [];
    const renamed = (s.result?.renamedProjects?.length ?? 0) + (s.result?.renamedFolders?.length ?? 0) + (s.result?.restoredProjects?.length ?? 0);
    if (added.length || pulled || removed.length || renamed) announceLibraryChange();
    for (const m of renameMessages(s.result ?? {}, waitingAnnounced.current)) {
      if (m.ask) askAbout(s.folderId, m);
      else notify.info(m.title, m.body);
    }
    for (const name of removed) {
      notify.info(`“${name}” was deleted from the server`, 'The folder’s owner or an admin deleted it for everyone. Your copy stays here, outside the shared folder.');
    }
    if (s.state === 'synced' && (added.length || pulled) && !manual.current.has(s.folderId)) {
      const parts = [
        added.length ? `${added.length} new project${added.length > 1 ? 's' : ''}` : '',
        pulled ? `${pulled} new version${pulled > 1 ? 's' : ''}` : '',
      ].filter(Boolean);
      notify.info('Shared folder updated', parts.join(', '));
    }
  }), [refresh, askAbout]);

  // A save of yours went into a parallel alternative: say where and why, every time.
  useEffect(() => onParallelPlacement(({ projectName, moves }) => {
    for (const m of moves) notify.info(`${projectName}: saved as a parallel version`, describePlacement(m));
    announceLibraryChange();
  }), []);

  // dawlab://join links, both while running and the one that launched the app.
  useEffect(() => {
    const off = onJoinLink((link) => setJoinPrefill(link));
    hub.takePendingJoin().then((link) => { if (link) setJoinPrefill(link); }).catch(() => {});
    return off;
  }, []);

  const syncNow = useCallback(async (folderId: string) => {
    manual.current.add(folderId);
    const name = folders[folderId]?.name ?? 'Shared folder';
    try {
      const r = await hub.syncNow(folderId);
      if (r.ok) notify.success(`“${name}” synced`, describeSync(r));
      else notify.error(`Couldn’t sync “${name}”`, r.error ?? 'Try again in a moment.');
    } catch (err) {
      notify.error(`Couldn’t sync “${name}”`, err);
    } finally {
      manual.current.delete(folderId);
      refresh();
    }
  }, [folders, refresh]);

  const value = useMemo<SharingContextValue>(() => ({
    folders,
    status,
    refresh,
    shareFolder: (folderId, folderName) => setShareTarget({ folderId, folderName }),
    shareProject: (projectName) => setProjectTarget(projectName),
    join: (prefill) => setJoinPrefill(prefill ?? ''),
    syncNow,
  }), [folders, status, refresh, syncNow]);

  return (
    <SharingContext.Provider value={value}>
      {children}
      <ShareFolderDialog
        target={shareTarget}
        shared={shareTarget ? folders[shareTarget.folderId] ?? null : null}
        syncStatus={shareTarget ? status[shareTarget.folderId] : undefined}
        onClose={() => setShareTarget(null)}
        onChanged={refresh}
      />
      <ShareProjectDialog
        projectName={projectTarget}
        onClose={() => setProjectTarget(null)}
        onShareFolder={handOverToFolder}
      />
      <JoinFolderDialog
        prefill={joinPrefill}
        onClose={() => setJoinPrefill(null)}
        onJoined={async (folderId) => {
          setJoinPrefill(null);
          await refresh();
          sessionStorage.setItem('dawlab-current-folder', folderId);
          navigate('/');
          announceLibraryChange(folderId);
        }}
      />
    </SharingContext.Provider>
  );
}

export function useSharing(): SharingContextValue {
  const ctx = useContext(SharingContext);
  if (!ctx) throw new Error('useSharing must be used inside <SharingProvider>');
  return ctx;
}

/** Same as useSharing, but returns null outside the provider (for components also used in tests). */
export function useOptionalSharing(): SharingContextValue | null {
  return useContext(SharingContext);
}
