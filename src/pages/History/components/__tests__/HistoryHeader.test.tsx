import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HistoryHeader } from '../HistoryHeader';
import type { ProjectAccess } from '@/hooks/useProjectAccess';
import { sharedFolder } from '@/components/Sharing/__tests__/fixtures';

const notShared: ProjectAccess = { folder: null, role: null, isListener: false };
const collaborator: ProjectAccess = { folder: sharedFolder({ role: 'edit' }), role: 'edit', isListener: false };
const listener: ProjectAccess = { folder: sharedFolder({ role: 'listen' }), role: 'listen', isListener: true };

function renderHeader(overrides: Partial<Parameters<typeof HistoryHeader>[0]> = {}) {
  const props = {
    projectName: 'Song',
    alternative: 'louder chorus',
    daw: 'Logic Pro X',
    isSyncing: false,
    showSettings: false,
    access: notShared,
    alternativesMenu: null,
    onBack: vi.fn(),
    onToggleAlternatives: vi.fn(),
    onOpenInDaw: vi.fn(),
    onShare: vi.fn(),
    onToggleSettings: vi.fn(),
    ...overrides,
  };
  render(<HistoryHeader {...props} />);
  return props;
}

const statusLine = () => screen.getByText(/Shared in|Listening in/).closest('.header-status') as HTMLElement;

describe('HistoryHeader', () => {
  it('shows the project and alternative', () => {
    renderHeader();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Song/louder chorus');
  });

  it('falls back to "Project" and "main"', () => {
    renderHeader({ projectName: '', alternative: '' });
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Project/main');
  });

  it('labels its icon buttons', () => {
    renderHeader();
    expect(screen.getByRole('button', { name: 'Back to Library' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Project settings' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: /Alternatives/ })).toHaveAttribute('aria-haspopup', 'menu');
  });

  it('settings button reads "Back to versions" while settings are open', () => {
    renderHeader({ showSettings: true });
    expect(screen.getByRole('button', { name: 'Back to versions' })).toHaveAttribute('aria-pressed', 'true');
    // Settings view hides Open in and alternatives.
    expect(screen.queryByRole('button', { name: /Open in/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Alternatives/ })).not.toBeInTheDocument();
  });

  it('keeps saving and discarding on the rail: only Alternatives, Open in, Share and Settings are buttons', () => {
    renderHeader();
    expect(screen.queryByRole('button', { name: 'Save version' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Back to Library', 'Alternatives⌘K', 'Open in', 'Share', 'Project settings',
    ]);
  });

  it('says "Open in" with the DAW logo', () => {
    renderHeader();
    const open = screen.getByRole('button', { name: 'Open in Logic Pro' });
    expect(open).toHaveAttribute('title', 'Open in Logic Pro');
    expect(screen.getByRole('img', { name: 'Logic Pro' })).toBeInTheDocument();
  });

  it('names an unknown DAW in text', () => {
    renderHeader({ daw: 'Bitwig' });
    expect(screen.getByRole('button', { name: 'Open in Bitwig' })).toBeInTheDocument();
  });

  it('says "your DAW" when the DAW is not known', () => {
    renderHeader({ daw: undefined });
    expect(screen.getByRole('button', { name: 'Open in your DAW' })).toBeInTheDocument();
  });

  it('fires each callback', () => {
    const p = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
    fireEvent.click(screen.getByRole('button', { name: /Alternatives/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Logic Pro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(p.onBack).toHaveBeenCalledTimes(1);
    expect(p.onToggleAlternatives).toHaveBeenCalledTimes(1);
    expect(p.onOpenInDaw).toHaveBeenCalledTimes(1);
    expect(p.onShare).toHaveBeenCalledTimes(1);
    expect(p.onToggleSettings).toHaveBeenCalledTimes(1);
  });

  it('renders the alternatives menu next to its button', () => {
    renderHeader({ alternativesMenu: <div role="menu">alts</div> });
    expect(screen.getByRole('menu')).toHaveTextContent('alts');
  });

  it('disables Share without a project name', () => {
    renderHeader({ projectName: '' });
    expect(screen.getByRole('button', { name: 'Share' })).toBeDisabled();
  });

  it('shows a syncing spinner', () => {
    renderHeader({ isSyncing: true });
    expect(screen.getByRole('status', { name: 'Syncing' })).toBeInTheDocument();
  });

  it('has no shared line when not shared', () => {
    renderHeader();
    expect(screen.queryByText(/Shared in/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Listening in/)).not.toBeInTheDocument();
  });

  it('shows where a shared project lives and when it synced, and says Sharing', () => {
    renderHeader({ access: collaborator });
    expect(statusLine()).toHaveTextContent(/^Shared in “Album”·synced 5 min ago$/);
    expect(screen.getByRole('button', { name: 'Sharing' })).toBeInTheDocument();
  });

  it('shows the live sync state in the shared line', () => {
    renderHeader({ access: collaborator, syncStatus: { folderId: 'f1', state: 'syncing' } });
    expect(statusLine()).toHaveTextContent('·syncing…');
  });

  it('uses the live sync time when there is one', () => {
    renderHeader({ access: collaborator, syncStatus: { folderId: 'f1', state: 'synced', lastSync: new Date().toISOString() } });
    expect(statusLine()).toHaveTextContent('synced just now');
  });

  describe('listener', () => {
    it('says "Listening in"', () => {
      renderHeader({ access: listener });
      expect(screen.getByText(/Listening in “Album”/)).toBeInTheDocument();
    });

    it('hides Save, Open, Alternatives and Settings but keeps Share', () => {
      renderHeader({ access: listener });
      expect(screen.queryByRole('button', { name: /Open in/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Alternatives/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Project settings' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sharing' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Back to Library' })).toBeInTheDocument();
    });

    it('a legacy listener (no folder) also loses the edit actions', () => {
      renderHeader({ access: { folder: null, role: 'listen', isListener: true } });
      expect(screen.queryByRole('button', { name: /Open in/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
      expect(screen.queryByText(/Listening in/)).not.toBeInTheDocument();
    });
  });

  describe('Pull for shared projects', () => {
    it('the sync state is the Pull button, with how many new versions others saved', () => {
      const pull = vi.fn();
      renderHeader({ access: collaborator, sync: { incoming: 3, pulling: false, pull } });
      const button = screen.getByRole('button', { name: 'Pull, 3 new' });
      expect(button).toHaveTextContent('synced 5 min ago3 new');
      fireEvent.click(button);
      expect(pull).toHaveBeenCalled();
    });

    it('is disabled while pulling and has no badge then', () => {
      renderHeader({ access: collaborator, sync: { incoming: 3, pulling: true, pull: vi.fn() } });
      const button = screen.getByRole('button', { name: /Pulling/ });
      expect(button).toBeDisabled();
      expect(button).toHaveTextContent('pulling…');
      expect(button).not.toHaveTextContent('3 new');
    });

    it('is not shown for projects that are not shared', () => {
      renderHeader({ sync: { incoming: 1, pulling: false, pull: vi.fn() } });
      expect(screen.queryByRole('button', { name: /Pull/ })).not.toBeInTheDocument();
    });
  });

  describe("I'm working on it", () => {
    const flag = (claim: { name: string; since: string; mine: boolean } | null, canSet = true) =>
      ({ working: { canSet, claim }, busy: false, onToggle: vi.fn() });

    it('an empty spot next to the name says you are', () => {
      const workingFlag = flag(null);
      renderHeader({ access: collaborator, workingFlag });
      const spot = screen.getByRole('checkbox', { name: 'I’m working on it' });
      expect(spot).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByRole('heading', { level: 2 })).toContainElement(spot);
      fireEvent.click(spot);
      expect(workingFlag.onToggle).toHaveBeenCalled();
    });

    it("shows your avatar, or someone else's with their name", () => {
      renderHeader({ access: collaborator, workingFlag: flag({ name: 'Max', since: new Date().toISOString(), mine: true }) });
      expect(screen.getByRole('checkbox', { name: 'You’re working on it' })).toHaveTextContent('MYou’re working');
    });

    it('Open in waits while someone else works on it', () => {
      renderHeader({ access: collaborator, workingFlag: flag({ name: 'Lena', since: new Date().toISOString(), mine: false }) });
      const open = screen.getByRole('button', { name: /Open in/ });
      expect(open).toBeDisabled();
      expect(open).toHaveAttribute('title', 'Lena is working on it. Take it over first');
    });

    it('a listener sees it but cannot change it', () => {
      renderHeader({ access: listener, workingFlag: flag({ name: 'Lena', since: new Date().toISOString(), mine: false }, false) });
      expect(screen.getByRole('checkbox', { name: 'Lena is working on it' })).toBeDisabled();
    });

    it('is hidden in settings', () => {
      renderHeader({ access: collaborator, showSettings: true, workingFlag: flag(null) });
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });
  });
});
