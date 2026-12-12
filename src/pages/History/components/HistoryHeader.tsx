import type { ReactNode } from 'react';
import { ChevronLeft, GalleryHorizontalEnd, Settings, Share2, Headphones, Users, RefreshCw } from 'lucide-react';
import logo from '@/assets/logo.png';
import { dawInfo } from '@/lib/daw';
import type { ProjectAccess } from '@/hooks/useProjectAccess';
import { relativeTime, type SyncStatus } from '@/components/Sharing/hub';
import { TransferBar } from '@/components/Sharing/TransferBar';
import { Presence } from '@/components/Sharing/Working';
import type { ProjectWorking } from '@/components/Sharing/hub';
import type { TransferProgress } from '../../../../shared/transfer-progress';

interface Props {
  projectName: string;
  alternative: string;
  daw?: string;
  isSyncing: boolean;
  showSettings: boolean;
  access: ProjectAccess;
  syncStatus?: SyncStatus;
  /** Rendered under the Alternatives button while its menu is open. */
  alternativesMenu: ReactNode;
  onBack: () => void;
  onToggleAlternatives: () => void;
  onOpenInDaw: () => void;
  onShare: () => void;
  onToggleSettings: () => void;
  /** Shared projects only: new versions waiting on the hub, and pulling them. */
  sync?: { incoming: number; pulling: boolean; pull: () => void; transfer?: TransferProgress | null };
  /** Shared projects on a server that keeps them: the "I'm working on it" flag. */
  workingFlag?: { working: ProjectWorking; busy: boolean; onToggle: () => void };
}

/**
 * Top bar of a project: where you are, who works on it (their avatar next to
 * the name) and how it's shared (the sync state is also Pull), then
 * Alternatives, Open in, Share and Settings. Saving and Discard are
 * on the Unsaved changes card of the rail.
 */
export function HistoryHeader(p: Props) {
  const daw = dawInfo(p.daw);
  const shared = p.access.folder;
  const sync = shared ? p.sync : undefined;
  const syncing = p.syncStatus?.state === 'syncing';
  // Someone else works on it: opening it here waits until you take it over.
  const claim = p.workingFlag?.working.claim;
  const busyWith = claim && !claim.mine ? claim.name : null;
  return (
    <div className="history-header">
      {/* Where you are */}
      <div className="history-header-title">
        <button
          type="button"
          onClick={p.onBack}
          aria-label="Back to Library"
          title="Back to Library"
          className="flex items-center gap-2 hover:opacity-80 transition-opacity no-underline text-white bg-transparent border-0 p-0 cursor-pointer"
        >
          <ChevronLeft size={18} className="text-gray-400" />
          <img src={logo} alt="" className="w-7 h-7 rounded-md" />
        </button>
        <div className="flex flex-col min-w-0">
          <h2 className="flex items-center m-0 leading-tight">
            <span className="text-white text-[17px] font-semibold truncate">{p.projectName || 'Project'}</span>
            <span className="text-[#444] mx-1.5 text-[17px] font-normal" aria-hidden>/</span>
            <span className="text-gray-400 text-[14px] font-medium whitespace-nowrap" title="Current alternative">{p.alternative || 'main'}</span>
            {p.workingFlag && !p.showSettings && (
              <Presence place="header" working={p.workingFlag.working} busy={p.workingFlag.busy} onToggle={p.workingFlag.onToggle} />
            )}
          </h2>
          {shared && (
            <span className="header-status">
              {p.access.isListener ? <Headphones size={12} aria-hidden /> : <Users size={12} aria-hidden />}
              <span className="truncate">{p.access.isListener ? 'Listening in' : 'Shared in'} “{shared.name}”</span>
              <span aria-hidden>·</span>
              {sync ? (
                <button
                  type="button"
                  className="header-status-link"
                  onClick={sync.pull}
                  disabled={sync.pulling}
                  aria-label={sync.pulling ? 'Pulling…' : sync.incoming > 0 ? `Pull, ${sync.incoming} new` : 'Pull'}
                  title={sync.incoming > 0
                    ? `${sync.incoming} new version${sync.incoming === 1 ? '' : 's'} from others. Get them and send yours`
                    : 'Get everyone’s latest versions and send yours'}
                >
                  <RefreshCw size={11} aria-hidden className={sync.pulling || syncing ? 'animate-spin' : ''} />
                  {sync.pulling ? 'pulling…' : syncing ? 'syncing…' : `synced ${relativeTime(p.syncStatus?.lastSync ?? shared.lastSync)}`}
                  {sync.incoming > 0 && !sync.pulling && <span className="header-status-new">{sync.incoming} new</span>}
                </button>
              ) : (
                <span>{syncing ? 'syncing…' : `synced ${relativeTime(p.syncStatus?.lastSync ?? shared.lastSync)}`}</span>
              )}
            </span>
          )}
        </div>
        {p.isSyncing && <div className="background-sync-spinner" role="status" aria-label="Syncing" />}
      </div>

      {/* Alternatives (listeners only hear what was shared on main) */}
      {!p.showSettings && !p.access.isListener && (
        <div className="history-header-center">
          <div className="relative">
            <button
              type="button"
              onClick={p.onToggleAlternatives}
              aria-haspopup="menu"
              title="Switch or create an alternative (⌘K)"
              className="btn-pill alternatives-btn"
            >
              <GalleryHorizontalEnd size={18} aria-hidden />
              <span>Alternatives</span>
              <kbd className="ml-1 text-[11px] text-gray-500 font-sans">⌘K</kbd>
            </button>
            {p.alternativesMenu}
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="history-header-actions">
        {sync?.pulling && sync.transfer && <TransferBar transfer={sync.transfer} compact />}
        {!p.showSettings && !p.access.isListener && (
          <button
            type="button"
            className="btn-pill group px-5"
            onClick={p.onOpenInDaw}
            disabled={!!busyWith}
            title={busyWith ? `${busyWith} is working on it. Take it over first` : `Open in ${daw.name}`}
          >
            <span className="text-gray-400 group-hover:text-white pill-label">Open in</span>
            {daw.logo ? <img src={daw.logo} alt={daw.name} className="w-[18px] h-[18px] object-contain" /> : <span>{daw.name}</span>}
          </button>
        )}
        <button
          type="button"
          className="btn-pill-icon"
          onClick={p.onShare}
          disabled={!p.projectName}
          aria-label={shared ? 'Sharing' : 'Share'}
          title={shared ? `Sharing: “${shared.name}”` : 'Share'}
        >
          <Share2 size={17} aria-hidden />
        </button>
        {!p.access.isListener && (
          <button
            type="button"
            className="btn-pill-icon"
            onClick={p.onToggleSettings}
            aria-label={p.showSettings ? 'Back to versions' : 'Project settings'}
            aria-pressed={p.showSettings}
            title={p.showSettings ? 'Back to versions' : 'Project settings'}
          >
            <Settings size={18} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
