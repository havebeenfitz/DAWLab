// Renders real app components in a plain browser for the UI tests, with the
// Electron bridge stubbed: previews are served by the harness dev server.
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/index.css";
import "../../src/pages/History/History.css";
import "../../src/pages/Library/Library.css";
import CompareView from "../../src/components/Compare/CompareView";
import { PreviewBar } from "../../src/pages/History/components/PreviewBar";
import { ABPlayer } from "../../src/pages/ABPlayer/ABPlayer";
import { ShareFolderDialog } from "../../src/components/Sharing/ShareFolderDialog";
import { SharingProvider } from "../../src/components/Sharing/SharingContext";
import { Toaster } from "../../src/components/ui/Toaster";
import type { SharedFolder, SpaceMember } from "../../src/components/Sharing/hub";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HistoryHeader } from "../../src/pages/History/components/HistoryHeader";
import { CommitGraph } from "../../src/components/CommitGraph";
import { ConfirmHost } from "../../src/components/DawGuard/ConfirmHost";
import { ProjectTile } from "../../src/pages/Library/components/GridItems";
import { ContextMenu } from "../../src/components/ContextMenu";
import { buildProjectMenuItems } from "../../src/pages/Library/contextMenuItems";
import { toggleProjectWorking } from "../../src/hooks/useWorking";
import { useProjectWorking, useWorkingFlags } from "../../src/hooks/useWorking";
import type { ProjectWorking } from "../../src/components/Sharing/hub";

const params = new URLSearchParams(location.search);
const view = params.get("view");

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
/**
 * Where the folder's projects go on this Mac. ?root=legacy: shared before DAWLab put new projects
 * next to yours, with one it downloaded into the old folder.
 */
const legacyRoot = params.get("root") === "legacy";
const rootState = {
  current: legacyRoot ? "/Users/max/Music/DAWLab/Album" : "/Users/max/Music/Logic/Album",
  chosen: !legacyRoot,
  laidOut: legacyRoot ? [{ project: "test", folder: "/Users/max/Music/DAWLab/Album" }] : [],
};
const rootCalls: unknown[][] = [];
(window as unknown as { rootCalls: unknown[][] }).rootCalls = rootCalls;
/** The folder the next "Choose…" picks: ?pick=… */
const picks = (params.get("pick") ?? "").split(",").filter(Boolean);
function rootInvoke(channel: string, args: unknown[], notShared: boolean): unknown {
  if (channel === "hub-root-info") {
    if (notShared) {
      // ?root=none: a folder with no projects yet, so there is nothing to suggest.
      if (params.get("root") === "none") return { root: "", sure: false, reason: "none", current: null, chosen: false, warning: null, laidOut: [] };
      return { root: "/Users/max/Music/Logic", sure: false, reason: "mixed", current: null, chosen: false, warning: null, laidOut: [] };
    }
    return { root: "/Users/max/Music/Logic/Album", sure: true, current: rootState.current, chosen: rootState.chosen, warning: null, laidOut: rootState.laidOut };
  }
  if (channel === "hub-check-root") {
    const root = String(args[1]);
    if (root === "/Users/max") return { problem: "That’s a whole disk or your home folder. Pick a folder inside it.", warning: null };
    return { problem: null, warning: root.startsWith("/Users/max/Documents") ? "If iCloud Drive keeps Documents on this Mac, macOS can move Logic’s files to iCloud." : null };
  }
  if (channel === "hub-set-root") {
    rootCalls.push(["set", ...args]);
    const [, root, move] = args as [string, string, boolean];
    const moved = move ? rootState.laidOut.filter((p) => p.folder !== root).map((p) => p.project) : [];
    rootState.laidOut = rootState.laidOut.map((p) => (moved.includes(p.project) ? { ...p, folder: root } : p));
    rootState.current = root;
    rootState.chosen = true;
    return { root, moved, kept: [], waiting: [] };
  }
  if (channel === "hub-keep-root") { rootCalls.push(["keep", ...args]); rootState.chosen = true; return true; }
  if (channel === "hub-share-folder") { rootCalls.push(["share", ...args]); return sharedFolder(); }
  if (channel === "hub-get-settings") return { hubUrl: "https://hub.test", hasKey: true };
  return undefined;
}

/**
 * "I'm working on it" flags as the main process would push them. ?claim=mine|other|none (default),
 * ?listen=1 for a listener. Setting one answers like the hub and pushes the new list.
 */
const sinceIso = new Date(Date.now() - 2 * 3600_000).toISOString();
const claimParam = params.get("claim");
const canSet = params.get("listen") !== "1";
let working: Record<string, ProjectWorking> = {
  "Ghost Trail": {
    canSet,
    claim: claimParam === "mine" ? { name: "Max", since: sinceIso, mine: true } : claimParam === "other" ? { name: "Lena", since: sinceIso, mine: false } : null,
  },
  "Night Drive": { canSet, claim: { name: "Lena", since: sinceIso, mine: false } },
  "Snow": { canSet, claim: null },
};
const workingCalls: unknown[][] = [];
(window as unknown as { workingCalls: unknown[][] }).workingCalls = workingCalls;
function workingInvoke(channel: string, args: unknown[]): unknown {
  if (channel === "hub-get-working") return working;
  const [name, on] = args as [string, boolean];
  workingCalls.push([name, on]);
  working = { ...working, [name]: { ...working[name], claim: on ? { name: "Max", since: new Date().toISOString(), mine: true } : null } };
  setTimeout(() => (window as unknown as { emitIpc: (c: string, p: unknown) => void }).emitIpc("hub-working", working));
  return working[name];
}

function shareInvoke(channel: string, ...args: unknown[]): unknown {
  if (channel === "hub-home") return "/Users/max";
  if (channel === "hub-get-working" || channel === "hub-set-working") return workingInvoke(channel, args);
  if (/^hub-(root-info|check-root|set-root|keep-root|share-folder|get-settings)$/.test(channel)) return rootInvoke(channel, args, view === "share-new");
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
    if (channel === "pick-folder") return picks.shift() ?? null;
    if (channel === "commit-project") {
      (window as unknown as { commitCalls: unknown[][] }).commitCalls.push([a, id, ...rest]);
      return {};
    }
    if (channel === "pick-audio-files") return ["/Users/max/Mixes/quiet.wav", "/Users/max/Mixes/loud.wav"];
    return null;
  },
  on(channel: string, handler: (event: unknown, payload: unknown) => void) {
    listeners.set(channel, [...(listeners.get(channel) ?? []), handler]);
  },
  off() {}, removeListener() {}, send() {},
};

(window as unknown as { commitCalls: unknown[][] }).commitCalls = [];

const noop = () => {};
/** What a Library tile needs that these tests don't use. */
const tileCtx = {
  tagColors: {}, selectionKeys: new Set<string>(), playingId: null, loadingId: null, activeId: null, getAudioElement: () => null,
  isBeingDragged: () => false, onDragStart: noop, onDragEnterItem: noop, onDropOnItem: noop, onDragEnd: noop,
  onItemSelect: noop, onOpenProject: noop, onProjectContextMenu: noop, onTogglePreview: noop,
};

/** A shared project's header and Save card with the "I'm working on it" flag, and Library tiles with it. */
function Working() {
  const flag = useProjectWorking("Ghost Trail");
  const flags = useWorkingFlags();
  const [keep, setKeep] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  const [message, setMessage] = useState("");
  const claim = flag.working?.claim ?? null;
  const folder = sharedFolder();
  const access = { folder, role: folder.role, isListener: !canSet };
  const commits = [
    { commit_id: "c2", message: "louder chorus", author: "Lena", timestamp: "20261211184500", parent: "c1" },
    { commit_id: "c1", message: "first take", author: "Max", timestamp: "20261209121000", parent: null },
  ];
  return (
    <div className="history-page px-6 pt-2 pb-6" style={{ minHeight: "100vh" }}>
      <ConfirmHost />
      <output data-testid="saved">{message}</output>
      <HistoryHeader
        projectName="Ghost Trail" alternative="main" daw="Logic Pro" isSyncing={false} showSettings={false} access={access}
        alternativesMenu={null} onBack={() => {}} onToggleAlternatives={() => {}} onOpenInDaw={() => {}}
        onShare={() => {}} onToggleSettings={() => {}}
        sync={{ incoming: Number(params.get("incoming") ?? 0), pulling: false, pull: () => {} }}
        workingFlag={flag.working && (flag.working.canSet || claim) ? { working: flag.working, busy: flag.busy, onToggle: () => { void flag.toggle(); } } : undefined}
      />
      <div style={{ display: "flex", gap: 24, marginTop: 16 }}>
        <div style={{ width: 440 }}>
          <CommitGraph
            commits={commits as any}
            onCheckout={() => {}}
            currentCommitId="c2"
            projectName="Ghost Trail"
            currentBranch="main"
            hasUnsavedChanges={canSet}
            unsavedCount={3}
            unsavedSummary={["Guitar: new region", "Vocals: volume changed"]}
            readOnly={!canSet}
            onSaveCommit={async (m) => {
              await window.ipcRenderer.invoke("commit-project", "Ghost Trail", m, "main", "Max", { releaseWorking: !keep && !!claim?.mine });
              setMessage(m);
              setKeep(true);
            }}
            workingOnSave={!claim ? undefined : claim.mine
              ? { mine: true, keep, setKeep }
              : { mine: false, name: claim.name, since: claim.since, takeOver: () => { void flag.toggle(); } }}
          />
        </div>
        <div className="items-container grid" style={{ display: "grid", gridTemplateColumns: "repeat(3, 170px)", gap: 16, alignItems: "start" }} aria-label="Library">
          {Object.keys(flags).map((name) => (
            <div key={name} data-testid={`tile-${name}`}>
              <ProjectTile
                ctx={{ ...tileCtx, working: flags, onToggleWorking: (n: string) => { void toggleProjectWorking(n, flags[n]); }, onProjectContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, name }); } } as any}
                item={{ id: name, name, daw: "Logic Pro", created_at: "20261211184500", tags: [], hasPreview: true } as any}
              />
            </div>
          ))}
        </div>
        {menu && (() => {
          const w = flags[menu.name];
          const items = buildProjectMenuItems({
            close: () => setMenu(null), open: noop, share: noop, manageTags: noop, rename: noop,
            working: w?.canSet ? { mine: !!w.claim?.mine, takeFrom: w.claim && !w.claim.mine ? w.claim.name : undefined, toggle: () => { void toggleProjectWorking(menu.name, w); } } : undefined,
          });
          return <ContextMenu x={menu.x} y={menu.y} items={items} />;
        })()}
      </div>
    </div>
  );
}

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

/** The Share dialog of a folder that isn't shared yet. */
function ShareNew() {
  return <ShareFolderDialog target={{ folderId: "f1", folderName: "Album" }} shared={null} onClose={() => {}} onChanged={() => {}} />;
}

/** What a background sync tells you: the app's notices, fed by "hub-status" events. */
function SyncNotices() {
  return <SharingProvider><Toaster /></SharingProvider>;
}

const page = view === "working"
  ? <Working />
  : view === "share"
  ? <Share />
  : view === "share-new"
  ? <ShareNew />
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
