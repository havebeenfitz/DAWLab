import { Plus } from 'lucide-react';
import type { ProjectWorking } from './hub';
import './Working.css';

type Claim = NonNullable<ProjectWorking['claim']>;

/** "since 14:05" today, "since yesterday", "since 3 Dec" before that. */
export function sinceText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000);
  if (days <= 0) return `since ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'since yesterday';
  return `since ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
}

export const claimText = (c: Claim) => (c.mine ? 'You’re working on it' : `${c.name} is working on it`);

/** Each person keeps one color everywhere, picked from their name. */
const COLORS = ['#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4', '#10b981', '#f97316', '#3b82f6', '#ef4444'];
export function personColor(name: string): string {
  let h = 2166136261;
  for (const ch of name.trim().toLowerCase()) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return COLORS[h % COLORS.length];
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

interface PresenceProps {
  working: ProjectWorking | null | undefined;
  /** Your flag on or off; someone else's is taken over (after asking). Absent: only shows. */
  onToggle?: () => void;
  busy?: boolean;
  /** tile: corner of a Library tile (the empty spot shows on hover); header: next to the project's name. */
  place: 'tile' | 'header' | 'row';
}

/**
 * Who works on a shared project, as presence: their avatar. With nobody on
 * it, a dashed "+" spot to say you are (on a tile only while hovering).
 */
export function Presence({ working, onToggle, busy, place }: PresenceProps) {
  if (!working) return null;
  const c = working.claim;
  const canClick = !!onToggle && working.canSet && !busy;
  if (!c && !working.canSet) return null;
  const title = !c
    ? 'I’m working on it: let everyone in the folder know'
    : c.mine
      ? `You’re working on it, ${sinceText(c.since)}${canClick ? '. Click when you’re done' : ''}`
      : `${claimText(c)}, ${sinceText(c.since)}${canClick ? '. Click to take over' : ''}`;
  const label = !c ? 'I’m working on it' : c.mine ? 'You’re working on it' : `${c.name} is working on it`;
  const click = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (canClick) onToggle!();
  };
  return (
    <button
      type="button"
      className={`presence presence-${place}${c ? (c.mine ? ' mine' : ' other') : ' empty'}`}
      style={c ? ({ '--person': personColor(c.name) } as React.CSSProperties) : undefined}
      onClick={click}
      onDoubleClick={(e) => e.stopPropagation()}
      disabled={!canClick}
      role="checkbox"
      aria-checked={!!c?.mine}
      aria-label={label}
      title={title}
    >
      {c ? <span className="presence-avatar">{initial(c.name)}</span> : <span className="presence-avatar"><Plus size={place === 'header' ? 14 : 12} aria-hidden /></span>}
      {place === 'header' && <span className="presence-text">{!c ? 'Working on it?' : c.mine ? 'You’re working' : `${c.name} is working`}</span>}
    </button>
  );
}
