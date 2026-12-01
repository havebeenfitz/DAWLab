import type React from 'react';
import { Play, Pause, Rewind, GitCompareArrows, ListPlus, Check } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { addABPreview, previewItemId, useABItems } from '@/pages/ABPlayer/abStore';
import type { Commit } from '@/types/project.types';
import type { usePreviewPlayer } from '../hooks/usePreviewPlayer';
import type { usePreviewUpload } from '../hooks/usePreviewUpload';

type PreviewPlayer = ReturnType<typeof usePreviewPlayer>;
type PreviewUpload = ReturnType<typeof usePreviewUpload>;

interface Props {
  activeCommit: Commit | null;
  versionNumber: number | null;
  player: PreviewPlayer;
  upload: PreviewUpload;
  /** Another version of this alternative has a preview too. */
  canCompare: boolean;
  onCompare: () => void;
  /** Project name, for adding this preview to the A/B player. */
  projectName?: string;
}

interface PlayerContentProps {
  projectName?: string;
  commit: Commit;
  versionNumber: number | null;
  player: PreviewPlayer;
  canCompare: boolean;
  onCompare: () => void;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Rewind / play controls and the version label, shown once a preview is attached. */
function PreviewPlayerContent({ commit, versionNumber, player, canCompare, onCompare, projectName }: PlayerContentProps) {
  const navigate = useNavigate();
  const abItems = useABItems();
  const inAB = !!projectName && abItems.some((i) => i.id === previewItemId(projectName, String(commit.commit_id)));
  return (
    <div className="preview-player-container">
      <div className="preview-player-content">
        <div className="player-controls">
          <button
            className="play-icon-container rewind-btn"
            onClick={player.handleRewind}
            title="Rewind 10s"
          >
            <Rewind size={22} strokeWidth={1.5} />
          </button>
          <button
            className="play-icon-container"
            onClick={player.handleTogglePlay}
          >
            {player.isPlaying ? (
              <Pause size={22} strokeWidth={1.75} fill="currentColor" />
            ) : (
              <Play size={22} strokeWidth={1.75} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </button>
        </div>
        <div className="player-info">
          <span className="version-label">
            Version {versionNumber}
          </span>
          <span className="commit-message-preview">
            {commit.message}
          </span>
        </div>
        {player.duration > 0 && (
          <span className="player-time">{clock(player.currentTime)} / {clock(player.duration)}</span>
        )}
        {projectName && commit.preview_file && (
          <button
            type="button"
            className={`compare-btn ab-add-btn${inAB ? " is-added" : ""}`}
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              if (inAB) { navigate("/ab"); return; }
              addABPreview({
                project: projectName,
                commitId: String(commit.commit_id),
                previewFile: commit.preview_file!,
                label: `${projectName} · Version ${versionNumber ?? ""}${commit.message ? ` · ${commit.message}` : ""}`,
              });
            }}
            title={inAB ? "Open the A/B player" : "Add this preview to the A/B player, next to any other audio"}
          >
            {inAB ? <Check size={16} strokeWidth={2} aria-hidden /> : <ListPlus size={16} strokeWidth={2} aria-hidden />}
            <span>{inAB ? "In A/B" : "Add to A/B"}</span>
          </button>
        )}
        <button
          type="button"
          className="compare-btn"
          onClick={(e: React.MouseEvent) => { e.stopPropagation(); onCompare(); }}
          disabled={!canCompare}
          title={canCompare
            ? "Listen to this version and others side by side"
            : "Attach a preview to another version to compare them"}
        >
          <GitCompareArrows size={16} strokeWidth={2} aria-hidden />
          <span>Compare versions</span>
        </button>
      </div>
    </div>
  );
}

/** Hidden <audio> element plus the seekable progress bar under the dropzone. */
function PreviewAudio({ player }: { player: PreviewPlayer }) {
  const { duration, currentTime } = player;
  return (
    <>
      <audio
        ref={player.audioRef}
        src={player.audioUrl}
        preload="auto"
        onTimeUpdate={player.onAudioTimeUpdate}
        onLoadedMetadata={player.onAudioLoadedMetadata}
        onDurationChange={player.onAudioLoadedMetadata}
        onEnded={player.onAudioEnded}
        onError={player.onAudioError}
        style={{ display: "none" }}
      />
      <div
        className="audio-progress-container"
        ref={player.progressContainerRef}
        onMouseDown={player.handleProgressMouseDown}
      >
        <div
          className="audio-progress-bar"
          style={{
            width: `${duration > 0 ? (currentTime / duration) * 100 : 0}%`,
          }}
        />
      </div>
    </>
  );
}

/** Preview dropzone at the bottom of a project: drop audio to attach it, click to play. */
export function PreviewBar({ activeCommit, versionNumber, player, upload, canCompare, onCompare, projectName }: Props) {
  const { isDraggingFile, isUploadingPreview } = upload;
  const hasPreview = !!activeCommit?.preview_file;
  return (
    <>
      <div className={`preview-dropzone-container ${isDraggingFile ? 'dragging' : ''} ${isUploadingPreview ? 'uploading' : ''} ${hasPreview ? 'has-preview' : ''}`}>
        <div
          className="preview-dropzone"
          onDragOver={upload.handleDragOver}
          onDragLeave={upload.handleDragLeave}
          onDrop={upload.handlePreviewDrop}
          onClick={(e) => {
            // Only toggle if we have a preview file and we're not dragging
            if (hasPreview && !isDraggingFile) {
              player.handleTogglePlay(e);
            }
          }}
        >
          {isUploadingPreview ? (
            <span className="preview-uploading-label">Attaching preview...</span>
          ) : activeCommit?.preview_file && !isDraggingFile ? (
            <PreviewPlayerContent
              commit={activeCommit}
              versionNumber={versionNumber}
              player={player}
              canCompare={canCompare}
              onCompare={onCompare}
              projectName={projectName}
            />
          ) : (
            <span>
              {isDraggingFile
                ? "Drop to attach preview"
                : "Drop an audio file here to attach a preview"}
            </span>
          )}
        </div>
      </div>

      {hasPreview && <PreviewAudio player={player} />}
    </>
  );
}
