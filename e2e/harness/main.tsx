// Renders real app components in a plain browser for the UI tests, with the
// Electron bridge stubbed: previews are served by the harness dev server.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/index.css";
import "../../src/pages/History/History.css";
import CompareView from "../../src/components/Compare/CompareView";
import { PreviewBar } from "../../src/pages/History/components/PreviewBar";
import { ABPlayer } from "../../src/pages/ABPlayer/ABPlayer";
import { MemoryRouter, Route, Routes } from "react-router-dom";

(window as unknown as { ipcRenderer: unknown }).ipcRenderer = {
  invoke: async (channel: string, a: string, id: string) => {
    if (channel === "get-preview-sources") return { playUrl: `/${id}.wav`, fetchUrl: `/${id}.wav` };
    if (channel === "get-audio-file-sources") {
      const name = a.split("/").pop();
      return { playUrl: `/${name}`, fetchUrl: `/${name}` };
    }
    if (channel === "pick-audio-files") return ["/Users/max/Mixes/quiet.wav", "/Users/max/Mixes/loud.wav"];
    return null;
  },
  on() {}, off() {}, removeListener() {}, send() {},
};

const versions = [
  { commitId: "quiet", previewFile: "quiet.wav", label: "Version 1 · quiet mix" },
  { commitId: "loud", previewFile: "loud.wav", label: "Version 2 · loud master" },
];

/** The History preview player with a fake, seekable position. */
function Player() {
  const [clicks, setClicks] = useState({ player: 0, progress: 0 });
  const player = {
    audioRef: { current: null }, progressContainerRef: { current: null }, audioUrl: "",
    isPlaying: false, currentTime: 41, duration: 150,
    handleTogglePlay: (e: React.MouseEvent) => { e.stopPropagation(); setClicks((c) => ({ ...c, player: c.player + 1 })); },
    handleRewind() {},
    handleProgressMouseDown: () => setClicks((c) => ({ ...c, progress: c.progress + 1 })),
    onAudioTimeUpdate() {}, onAudioLoadedMetadata() {}, onAudioEnded() {}, onAudioError() {},
  };
  const upload = { isDraggingFile: false, isUploadingPreview: false };
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", justifyContent: "flex-end", padding: "0 24px" }}>
      <output data-testid="clicks">{JSON.stringify(clicks)}</output>
      <PreviewBar
        activeCommit={{ commit_id: "loud", message: "loud master", preview_file: "loud.wav" } as any}
        versionNumber={2}
        player={player as any}
        upload={upload as any}
        canCompare
        onCompare={() => {}}
        projectName="Ghost Trail"
      />
    </div>
  );
}

const view = new URLSearchParams(location.search).get("view");
const page = view === "player"
  ? <Player />
  : view === "ab"
    ? <Routes><Route path="*" element={<ABPlayer />} /></Routes>
    : <CompareView projectName="Ghost Trail" version={versions[1]} versions={versions} onClose={() => {}} />;
ReactDOM.createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={[view === "ab" ? "/ab" : "/"]}>{page}</MemoryRouter>,
);
