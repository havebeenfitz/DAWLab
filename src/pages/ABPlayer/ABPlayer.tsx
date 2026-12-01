import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { FilePlus2, X } from "lucide-react";
import CompareView, { type CompareVersion, type PreviewSources } from "@/components/Compare/CompareView";
import "@/components/Compare/Compare.css";
import { addABFiles, removeABItem, useABItems, type ABItem } from "./abStore";
import "./ABPlayer.css";

/** Paths of dropped files (Electron), skipping anything it can't place on disk. */
function droppedPaths(files: File[]): string[] {
  return files.flatMap((f) => {
    try {
      const p = window.electronAPI?.getPathForFile?.(f);
      return p ? [p] : [];
    } catch {
      return [];
    }
  });
}

async function pickFiles() {
  const paths: string[] = await window.ipcRenderer.invoke("pick-audio-files").catch(() => []);
  addABFiles(paths ?? []);
}

/**
 * Standalone A/B player: any audio files and project previews, all playing in
 * sync, with loudness stats. Opened from the Library sidebar.
 */
export function ABPlayer() {
  const navigate = useNavigate();
  const items = useABItems();
  const [dragging, setDragging] = useState(false);

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const versions = useMemo<CompareVersion[]>(
    () => items.map((i) => ({ commitId: i.id, previewFile: i.kind === "file" ? i.path : i.previewFile, label: i.label })),
    [items],
  );
  const resolve = useCallback((v: CompareVersion): Promise<PreviewSources | null> => {
    const item: ABItem | undefined = byId.get(v.commitId);
    if (!item) return Promise.resolve(null);
    return item.kind === "file"
      ? window.ipcRenderer.invoke("get-audio-file-sources", item.path)
      : window.ipcRenderer.invoke("get-preview-sources", item.project, item.commitId, item.previewFile);
  }, [byId]);

  const close = useCallback(() => navigate("/"), [navigate]);
  const empty = items.length === 0;
  useEffect(() => {
    if (!empty) return; // CompareView handles Esc itself
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [empty, close]);
  const onDrop = (files: File[]) => addABFiles(droppedPaths(files));

  const page = versions.length > 0 ? (
    <CompareView
      projectName="A/B player"
      version={versions[0]}
      versions={versions}
      resolve={resolve}
      loadAll
      onRemoveVersion={removeABItem}
      onAddFiles={() => { void pickFiles(); }}
      onDropFiles={onDrop}
      onClose={close}
    />
  ) : (
    <div
      className={`compare-page compare-overlay ab-empty${dragging ? " ab-empty--drag" : ""}`}
      role="dialog"
      aria-label="A/B player"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); onDrop(Array.from(e.dataTransfer.files)); }}
    >
      <div className="compare-titlebar" />
      <div className="ab-empty__bar">
        <span className="ab-empty__title">A/B player</span>
        <button type="button" className="ab-empty__close" onClick={close} aria-label="Close the player" title="Close the player (Esc)">
          <X size={20} strokeWidth={2.5} />
        </button>
      </div>
      <div className="ab-empty__drop">
        <FilePlus2 size={56} strokeWidth={1.25} aria-hidden />
        <h1>Drop audio files here</h1>
        <p>Compare any mixes or masters side by side, with loudness, peaks and stereo for each. Previews from a project can be added with “Add to A/B” under its player.</p>
        <button type="button" className="ab-empty__browse" onClick={() => { void pickFiles(); }}>Browse files</button>
      </div>
    </div>
  );
  return createPortal(page, document.body);
}

export default ABPlayer;
