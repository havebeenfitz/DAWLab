import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { hub, errorText, loadHome, shortPath, type RootChange, type RootInfo } from './hub';

/** shortPath once the home folder is known (paths show in full until then). */
function useShortPath() {
  const [home, setHome] = useState('');
  useEffect(() => { loadHome().then(setHome); }, []);
  return (p: string) => shortPath(p, home);
}

const reasonHint: Record<NonNullable<RootInfo['reason']>, string> = {
  mixed: 'Your projects are in different folders. This one holds most of them. Pick another if you like.',
  none: 'This folder has no projects yet. Pick where projects from others should go.',
  unusable: 'Your projects are in a folder that can’t hold other people’s projects. Pick a folder for them.',
  taken: 'Another shared folder already puts its projects in the folder yours are in. Pick a folder for this one’s.',
};

/**
 * Before sharing: where projects others add will go on this Mac. It starts as
 * the folder your projects are already in; `onChange` reports what was picked.
 */
export function RootPicker({ folderId, info, root, onChange, busy }: {
  folderId: string
  info: RootInfo
  root: string
  onChange: (root: string) => void
  busy: boolean
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(info.warning);
  const short = useShortPath();
  const picked = root !== info.root;

  const pick = async () => {
    const chosen = await hub.pickFolder();
    if (!chosen) return;
    const check = await hub.checkRoot(folderId, chosen);
    setProblem(check.problem);
    setWarning(check.warning);
    if (!check.problem) onChange(chosen);
  };

  return (
    <section className="share-section" aria-label="Where projects go on this Mac">
      <div className="ui-label">On this Mac, projects others add go to</div>
      <div className="ui-input-row">
        <input className="ui-input ui-mono" aria-label="Folder for projects others add" value={root ? short(root) : ''} placeholder="Choose a folder" readOnly onClick={pick} disabled={busy} />
        <button type="button" className="ui-btn" onClick={pick} disabled={busy}><FolderOpen size={14} /> Choose…</button>
      </div>
      <p className={problem ? 'ui-hint ui-status-error' : 'ui-hint'} role={problem ? 'alert' : undefined}>
        {problem
          ?? (picked ? 'Each project gets a folder of its own in it.'
            : info.sure ? 'The folder your projects are already in. Each project gets a folder of its own in it.'
              : reasonHint[info.reason ?? 'none'])}
      </p>
      {warning && !problem && <p className="ui-hint share-warning">{warning}</p>}
    </section>
  );
}

/**
 * Once shared: the folder on this Mac, with Change. For a folder shared before
 * DAWLab settled this, it suggests the folder your projects are in, once.
 */
export function RootSettings({ folderId, info, busy, onChanged }: {
  folderId: string
  info: RootInfo
  busy: boolean
  onChanged: () => Promise<void> | void
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const short = useShortPath();
  const current = info.current ?? info.root;
  const suggestion = !info.chosen && info.sure && info.root !== current ? info.root : null;
  /** Projects DAWLab laid out outside `root`: they can move into it. */
  const outside = (root: string) => info.laidOut.filter((p) => trimSlash(p.folder) !== trimSlash(root)).map((p) => p.project);
  const movable = outside(current);
  const toSuggestion = suggestion ? outside(suggestion) : [];
  const one = (root: string) => outside(root).length === 1;
  const off = busy || working;

  const apply = async (root: string, move: boolean) => {
    setWorking(true); setProblem(null);
    try {
      setDone(describeChange(await hub.setRoot(folderId, root, move)));
      setAsking(null);
      await onChanged();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setWorking(false);
    }
  };

  const keep = async () => {
    setWorking(true); setProblem(null);
    try {
      await hub.keepRoot(folderId);
      await onChanged();
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setWorking(false);
    }
  };

  const change = async () => {
    const chosen = await hub.pickFolder();
    if (!chosen) return;
    const check = await hub.checkRoot(folderId, chosen);
    setProblem(check.problem); setWarning(check.warning); setDone(null);
    if (check.problem) return;
    if (outside(chosen).length) setAsking(chosen);
    else await apply(chosen, false);
  };

  return (
    <section className="share-section" aria-label="Where projects go on this Mac">
      <div className="ui-label">On this Mac</div>
      <div className="ui-input-row">
        <input className="ui-input ui-mono" aria-label="Folder for projects others add" value={short(current)} readOnly />
        <button type="button" className="ui-btn" onClick={change} disabled={off}><FolderOpen size={14} /> Change…</button>
      </div>
      <p className="ui-hint">Projects others add go here, each in a folder of its own. Projects you added stay where they are.</p>

      {suggestion && !asking && (
        <div className="share-callout" role="group" aria-label="Suggested folder">
          <strong>Your projects are in {short(suggestion)}</strong>
          <p className="ui-hint">
            Put new projects there too{toSuggestion.length ? `, and move ${listNames(toSuggestion)} there` : ''}?
            {' '}A project open in Logic stays where it is until you close it and press Move here.
          </p>
          <div className="share-invite-actions">
            <button type="button" className="ui-btn ui-btn-primary" onClick={() => apply(suggestion, true)} disabled={off}>
              {toSuggestion.length ? 'Move there' : 'Use that folder'}
            </button>
            <button type="button" className="ui-btn" onClick={keep} disabled={off}>Keep as it is</button>
          </div>
        </div>
      )}

      {!suggestion && !asking && movable.length > 0 && (
        <div className="share-callout" role="group" aria-label="Projects elsewhere">
          <strong>{listNames(movable)} {movable.length === 1 ? 'is' : 'are'} in another folder</strong>
          <p className="ui-hint">DAWLab put {movable.length === 1 ? 'it' : 'them'} there before. Projects open in Logic wait until you close them.</p>
          <div className="share-invite-actions">
            <button type="button" className="ui-btn" onClick={() => apply(current, true)} disabled={off}>Move here</button>
          </div>
        </div>
      )}

      {asking && (
        <div className="share-callout" role="group" aria-label="Move projects">
          <strong>Move {listNames(outside(asking))} to {short(asking)} too?</strong>
          <p className="ui-hint">DAWLab put {one(asking) ? 'it' : 'them'} in the old folder. Projects open in Logic wait until you close them.</p>
          <div className="share-invite-actions">
            <button type="button" className="ui-btn ui-btn-primary" onClick={() => apply(asking, true)} disabled={off}>Move {one(asking) ? 'it' : 'them'}</button>
            <button type="button" className="ui-btn" onClick={() => apply(asking, false)} disabled={off}>Leave {one(asking) ? 'it where it is' : 'them where they are'}</button>
            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => setAsking(null)} disabled={off}>Cancel</button>
          </div>
        </div>
      )}

      {problem && <p className="ui-hint ui-status-error" role="alert">{problem}</p>}
      {warning && !problem && <p className="ui-hint share-warning">{warning}</p>}
      {done && <p className="ui-hint" role="status">{done}</p>}
    </section>
  );
}

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

const listNames = (names: string[]) => {
  const quoted = names.map((n) => `“${n}”`);
  return quoted.length <= 2 ? quoted.join(' and ') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
};

/** One line for what a change of folder did. */
export function describeChange(c: RootChange): string {
  const parts = [`New projects now go to ${shortPath(c.root)}.`];
  if (c.moved.length) parts.push(`Moved ${listNames(c.moved)}.`);
  for (const w of c.waiting) parts.push(`“${w.project}” is open in ${w.app}: close it, then press Move here.`);
  for (const k of c.kept) parts.push(`“${k.project}” stays where it is: ${k.reason}.`);
  return parts.join(' ');
}
