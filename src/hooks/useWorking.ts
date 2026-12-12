import { useCallback, useEffect, useState } from 'react';
import { hub, onWorkingChanged, type ProjectWorking } from '@/components/Sharing/hub';
import { sinceText } from '@/components/Sharing/Working';
import { askConfirm } from '@/lib/confirm';
import { notify } from '@/lib/notify';

/**
 * "I'm working on this" flags of every shared project, by project name.
 * The main process pushes the list when it changes; nothing is polled.
 */
export function useWorkingFlags(): Record<string, ProjectWorking> {
  const [flags, setFlags] = useState<Record<string, ProjectWorking>>({});
  useEffect(() => {
    let cancelled = false;
    hub.getWorking().then((all) => { if (!cancelled) setFlags(all ?? {}); }).catch(() => {});
    const off = onWorkingChanged((all) => setFlags(all ?? {}));
    return () => { cancelled = true; off(); };
  }, []);
  return flags;
}

/** One project's flag, and setting or clearing yours. The main process pushes the result back as the new list. */
export function useProjectWorking(projectName: string | null | undefined) {
  const flags = useWorkingFlags();
  const [busy, setBusy] = useState(false);
  const working = projectName ? flags[projectName] ?? null : null;

  const set = useCallback(async (on: boolean) => {
    if (!projectName) return;
    setBusy(true);
    try {
      await hub.setWorking(projectName, on);
    } finally {
      setBusy(false);
    }
  }, [projectName]);

  /** The header checkbox: yours on or off; someone else's is taken over after asking. */
  const toggle = useCallback(async () => {
    const c = working?.claim;
    if (c && !c.mine) {
      const ok = await askConfirm({
        title: `Take over from ${c.name}?`,
        message: `${c.name} is working on this project (${sinceText(c.since)}). Everyone will see that you are working on it instead.`,
        confirmLabel: 'Take over',
      }, false);
      if (!ok) return;
    }
    await set(!c?.mine).catch((err) => notify.error('Couldn’t change your working flag', err));
  }, [working, set]);

  return { working, busy, toggle };
}
