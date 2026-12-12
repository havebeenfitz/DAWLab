import { CheckSquare, Square, PenLine } from 'lucide-react';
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

/** Small read-only mark on a Library tile or row. */
export function WorkingBadge({ claim }: { claim: Claim | null | undefined }) {
  if (!claim) return null;
  return (
    <span className={`working-badge${claim.mine ? ' mine' : ''}`} title={`${claimText(claim)}, ${sinceText(claim.since)}`}>
      <PenLine size={11} aria-hidden />
      <span>{claim.mine ? 'You’re on it' : `${claim.name} is on it`}</span>
    </span>
  );
}

interface ToggleProps {
  working: ProjectWorking;
  busy: boolean;
  /** Mark (taking over when someone else has it) or clear yours. */
  onToggle: () => void;
}

/**
 * "I'm working" next to Open in: a checkbox button, green when it's you,
 * amber with their name when it's someone else (clicking offers to take
 * over). Listeners only see it.
 */
export function WorkingToggle({ working, busy, onToggle }: ToggleProps) {
  const c = working.claim;
  const other = !!c && !c.mine;
  if (!working.canSet && !c) return null;
  const text = !c || c.mine ? 'I’m working' : `${c.name} is working`;
  const title = !c
    ? 'Let everyone in the folder know you’re working on this project'
    : c.mine
      ? `Everyone sees you’re working on it (${sinceText(c.since)}). Click when you’re done`
      : `${claimText(c)}, ${sinceText(c.since)}${working.canSet ? '. Click to take over' : ''}`;
  return (
    <button
      type="button"
      className={`btn-pill group px-4 working-toggle${c?.mine ? ' mine' : ''}${other ? ' other' : ''}`}
      onClick={onToggle}
      disabled={busy || !working.canSet}
      role="checkbox"
      aria-checked={!!c?.mine}
      aria-label={text}
      title={title}
    >
      {other ? <span className="working-dot" aria-hidden /> : c?.mine ? <CheckSquare size={16} aria-hidden /> : <Square size={16} aria-hidden className="text-gray-400 group-hover:text-white" />}
      <span>{text}</span>
    </button>
  );
}
