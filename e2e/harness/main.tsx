// Renders real app components in a plain browser for the UI tests, with the
// Electron bridge stubbed: previews are served by the harness dev server.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/index.css";
import "../../src/pages/History/History.css";
import CompareView from "../../src/components/Compare/CompareView";
import { PreviewBar } from "../../src/pages/History/components/PreviewBar";
import { ABPlayer } from "../../src/pages/ABPlayer/ABPlayer";
import { ShareFolderDialog } from "../../src/components/Sharing/ShareFolderDialog";
import { SharingProvider } from "../../src/components/Sharing/SharingContext";
import { Toaster } from "../../src/components/ui/Toaster";
import type { SharedFolder, SpaceMember } from "../../src/components/Sharing/hub";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const params = new URLSearchParams(location.search);

/** A shared folder kept in memory: the Share dialog's hub calls change it like the real hub would. */
const shareAs = (params.get("as") ?? "owner") as SharedFolder["role"];
const members: SpaceMember[] = [
  { id: "m1", name: "Max", role: "owner", joinedAt: "2026-11-01T00:00:00Z" },
  { id: "m2", name: "Lena", role: "edit", joinedAt: "2026-11-02T00:00:00Z" },
  { id: "m3", name: "Tom", role: "listen", joinedAt: "2026-11-03T00:00:00Z" },
];
const me = shareAs === "owner" ? "m1" : "m2";
if (me === "m2") members[1].role = shareAs;
const roleCalls: unknown[][] = [];
(window as unknown as { roleCalls: unknown[][] }).roleCalls = roleCalls;
const sharedFolder = (): SharedFolder => ({
  folderId: "f1", hubUrl: "https://hub.test", spaceId: "s1", memberId: me, role: members.find((m) => m.id === me)!.role,
  name: "Album", localRoot: "/Users/max/Music/Album", projectCount: 2, members: members.map((m) => ({ ...m })),
  lastSync: new Date().toISOString(),
});
function shareInvoke(channel: string, ...args: unknown[]): unknown {
  if (channel === "hub-space-details") {
    const local = sharedFolder();
    return { space: { id: "s1", name: "Album", createdAt: "2026-11-01T00:00:00Z" }, me: members.find((m) => m.id === me), members: local.members, projects: [], local };
  }
  if (channel === "hub-list-invites" || channel === "hub-list-spaces") return [];
  if (channel === "hub-server-storage") return { totalBytes: 10 * 1024 ** 3, freeBytes: 7 * 1024 ** 3 };
  if (channel === "hub-change-role") {
    roleCalls.push(args);
    const target = members.find((m) => m.id === args[1])!;
    target.role = args[2] as SpaceMember["role"];
    return { member: target };
  }
  return undefined;
}

/** Events from the "main process": a test sends one with window.emitIpc(channel, payload). */
const listeners = new Map<string, Array<(event: unknown, payload: unknown) => void>>();
(window as unknown as { emitIpc: (channel: string, payload: unknown) => void }).emitIpc = (channel, payload) => {
  for (const handler of listeners.get(channel) ?? []) handler({}, payload);
};

(window as unknown as { ipcRenderer: unknown }).ipcRenderer = {
  invoke: async (channel: string, a: string, id: string, ...rest: unknown[]) => {
    if (channel === "get-preview-sources") return { playUrl: `/${id}.wav`, fetchUrl: `/${id}.wav` };
    if (channel === "get-audio-file-sources") {
      const name = a.split("/").pop();
      return { playUrl: `/${name}`, fetchUrl: `/${name}` };
    }
    if (channel.startsWith("hub-")) return shareInvoke(channel, a, id, ...rest);
    if (channel === "pick-audio-files") return ["/Users/max/Mixes/quiet.wav", "/Users/max/Mixes/loud.wav"];
    return null;
  },
  on(channel: string, handler: (event: unknown, payload: unknown) => void) {
    listeners.set(channel, [...(listeners.get(channel) ?? []), handler]);
  },
  off() {}, removeListener() {}, send() {},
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

/** The Share dialog of a shared folder, opened by the owner or by someone else (?as=admin|edit). */
function Share() {
  const [shared] = useState(sharedFolder);
  return <ShareFolderDialog target={{ folderId: "f1", folderName: "Album" }} shared={shared} onClose={() => {}} onChanged={() => {}} />;
}

/** What a background sync tells you: the app's notices, fed by "hub-status" events. */
function SyncNotices() {
  return <SharingProvider><Toaster /></SharingProvider>;
}

const view = params.get("view");
const page = view === "share"
  ? <Share />
  : view === "sync"
  ? <SyncNotices />
  : view === "player"
  ? <Player />
  : view === "ab"
    ? <Routes><Route path="*" element={<ABPlayer />} /></Routes>
    : <CompareView projectName="Ghost Trail" version={versions[1]} versions={versions} onClose={() => {}} />;
ReactDOM.createRoot(document.getElementById("root")!).render(
  <MemoryRouter initialEntries={[view === "ab" ? "/ab" : "/"]}>{page}</MemoryRouter>,
);
