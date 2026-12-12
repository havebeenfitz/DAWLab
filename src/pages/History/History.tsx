/**
 * History.tsx
 *
 * A project's page: its versions (commit graph per alternative), the files
 * and plugins of the active version, and the preview player.
 *
 * State and actions live in ./hooks, presentational pieces in ./components.
 * The heavy logic for graph reconstruction is in utils/commitGraphUtils.ts
 */

import React, { useState, useEffect, useMemo } from "react";
import { notify } from "@/lib/notify";
import { createPortal } from "react-dom";
import { Link, useLocation, useParams, useNavigate } from "react-router-dom";
import type { ProjectLog } from "@/types/project.types";
import { CommitGraph } from "@/components/CommitGraph";
import { PathSelectionModal } from "@/components/PathSelectionModal";
import { MergeModal } from "@/components/MergeModal/MergeModal";
import { ProjectSettings } from "@/components/ProjectSettings/ProjectSettings";
import { useOptionalSharing } from "@/components/Sharing";
import { hub } from "@/components/Sharing/hub";
import { useProjectAccess } from "@/hooks/useProjectAccess";
import { useSharedProjectSync } from "@/hooks/useSharedProjectSync";
import { DismissDialog } from "./components/ParallelVersionBanner";
import { useParallelActions } from "./hooks/useParallelActions";
import { ForkNotice } from "./components/ForkNotice";
import { PreviewingBar, type ActivePreview } from "./components/PreviewingBar";
import { dawInfo } from "@/lib/daw";
import { openParallelVersions, dismissalOf, type ParallelVersion } from "../../../shared/forks";
import CompareView from "@/components/Compare/CompareView";
import { BranchMenu } from "@/components/BranchMenu/BranchMenu";
import { TagManagerPopover } from "@/components/TagManagerPopover/TagManagerPopover";
import { useUsername } from "@/hooks/useUsername";
import { HistoryHeader } from "./components/HistoryHeader";
import { VersionTagFilter } from "./components/VersionTagFilter";
import { HistoryBottomPanels, type BottomPanelTab } from "./components/HistoryBottomPanels";
import { PreviewBar } from "./components/PreviewBar";
import { HistoryWarningModals } from "./components/HistoryWarningModals";
import { useProjectLog } from "./hooks/useProjectLog";
import { usePathPrompt } from "./hooks/usePathPrompt";
import { useProjectPath } from "./hooks/useProjectPath";
import { useDraftWatch } from "./hooks/useDraftWatch";
import { useFollowRename } from "./hooks/useFollowRename";
import { useVersionTags } from "./hooks/useVersionTags";
import { usePreviewPlayer } from "./hooks/usePreviewPlayer";
import { useCompareSession } from "./hooks/useCompareSession";
import { usePreviewUpload } from "./hooks/usePreviewUpload";
import { useStorageWarning } from "./hooks/useStorageWarning";
import { useCommitActions } from "./hooks/useCommitActions";
import { useProjectWorking } from "@/hooks/useWorking";
import { useBranchActions } from "./hooks/useBranchActions";
import { useWorkingChanges, unsavedSummary } from "./hooks/useWorkingChanges";
import { UNSAVED_ID } from "@/hooks/useVersionChanges";
import { useHistoryColumn, HISTORY_COL_MIN, HISTORY_COL_MAX } from "./hooks/useHistoryColumn";
import { DiscardChangesDialog } from "./components/DiscardChangesDialog";
import "./History.css";
import { ensureClosedInDaw } from '@/lib/dawGuard';

/** The focused commit, falling back to the checked-out one. */
/** Newest version on an alternative, or null. */
function newestOn(projectLog: ProjectLog | null, branch: string): string | null {
  const commits = projectLog?.branches?.find((b) => b.name === branch)?.commits ?? [];
  const newest = [...commits].sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp))).pop();
  return newest ? String(newest.commit_id) : null;
}

function findActiveCommit(projectLog: ProjectLog | null, focusedCommitId: string | null) {
  if (!projectLog?.branches) return null;
  const targetId = focusedCommitId || projectLog.lastCheckout?.commitId;
  if (!targetId) return null;
  for (const branch of projectLog.branches) {
    const commit = branch.commits.find((c) => String(c.commit_id) === String(targetId));
    if (commit) return commit;
  }
  return null;
}

/** 1-based position of `commitId` on `branchName` (commits are oldest first). */
function findVersionNumber(projectLog: ProjectLog | null, branchName: string, commitId: string | undefined) {
  if (!commitId || !projectLog?.branches) return null;
  const branch = projectLog.branches.find((b) => b.name === branchName);
  if (!branch) return null;
  const index = branch.commits.findIndex((c) => String(c.commit_id) === String(commitId));
  return index !== -1 ? index + 1 : null;
}

/** Opens the project in its DAW; true when it opened. */
async function openInDaw(projectPath: string): Promise<boolean> {
  try {
    const result = await window.ipcRenderer.invoke("open-project", projectPath);
    if (!result.success) {
      notify.error("Couldn't open the project", result.error);
    }
    return !!result.success;
  } catch (error) {
    console.error("Error opening project:", error);
    notify.error("Couldn't open the project", "Check that the project folder still exists, or set its location in Project settings.");
    return false;
  }
}

export const History: React.FC = () => {
  const { username } = useUsername();
  const location = useLocation();
  const navigate = useNavigate();
  const passedProject = location.state?.projectName;
  const { projectId } = useParams();
  const sharing = useOptionalSharing();
  const access = useProjectAccess(passedProject);

  const log = useProjectLog(passedProject, projectId);
  // Shared projects: new versions from others, and Pull.
  const sharedSync = useSharedProjectSync(passedProject, access.folder?.folderId, log.refreshProjectLog);
  const { projectLog, selectedBranch, loadProjectLog } = log;
  // A sync renamed this project or its folder: stay on it.
  useFollowRename(passedProject, projectId, () => { void log.refreshProjectLog(); });
  const pathPrompt = usePathPrompt();
  const projectPath = useProjectPath(passedProject, projectLog, () => pathPrompt.requestPath(null));
  // What differs from the last saved version of this alternative (noise ignored): drives the Save/Discard tile.
  const working = useWorkingChanges(
    passedProject, !access.isListener && !!projectPath,
    `${selectedBranch}|${projectLog?.lastCheckout?.commitId ?? ""}|${newestOn(projectLog, selectedBranch || "main") ?? ""}`,
  );
  const hasUnsavedChanges = working.changes.length > 0;
  const tags = useVersionTags({ passedProject, projectLog, setProjectLog: log.setProjectLog, selectedBranch });

  /** Currently focused commit for preview/actions (independent of checkout) */
  const [focusedCommitId, setFocusedCommitId] = useState<string | null>(location.state?.focusedCommitId ?? null);
  // Opened from a notification or a link: show that version. Opening the project reads its notices.
  useEffect(() => {
    const target = location.state?.focusedCommitId;
    if (target) setFocusedCommitId(String(target));
  }, [location.state?.focusedCommitId, location.key]);
  useEffect(() => {
    if (passedProject) window.ipcRenderer.invoke("notifications-mark-read", passedProject).catch((err: unknown) => console.warn("[History] Could not mark notices read:", err));
  }, [passedProject]);
  /** Mobile tab state for the Files/Plugins toggle */
  const [activeMobileTab, setActiveMobileTab] = useState<BottomPanelTab>("files");
  /** Alternatives menu open/close state */
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  /** Controls whether the merge modal is visible */
  const [isMerging, setIsMerging] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(location.state?.openSettings === true);

  // With unsaved changes the right side shows them, compared with the last saved version, until a version is picked.
  // New unsaved changes bring them back to the right side (not while a version opened from a notification is shown).
  const showUnsaved = hasUnsavedChanges && !access.isListener && (focusedCommitId === null || focusedCommitId === UNSAVED_ID);
  useEffect(() => {
    if (hasUnsavedChanges && !location.state?.focusedCommitId) setFocusedCommitId(UNSAVED_ID);
    // Only when unsaved changes appear.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUnsavedChanges]);
  const versionFocus = focusedCommitId === UNSAVED_ID ? null : focusedCommitId;
  const activeCommit = useMemo(() => findActiveCommit(projectLog, versionFocus), [projectLog, versionFocus]);
  const unsavedKey = working.changes.map((c) => `${c.kind[0]}${c.path}`).join("|");
  const baseMessage = useMemo(() => {
    const id = working.baseCommitId;
    for (const b of projectLog?.branches ?? []) for (const c of b.commits) if (String(c.commit_id) === String(id)) return c.message;
    return null;
  }, [projectLog, working.baseCommitId]);
  const versionNumber = useMemo(
    () => findVersionNumber(projectLog, selectedBranch, activeCommit?.commit_id),
    [activeCommit, projectLog, selectedBranch],
  );

  const player = usePreviewPlayer(activeCommit, passedProject);
  const compare = useCompareSession(player, activeCommit, tags.branchCommits);
  const upload = usePreviewUpload(activeCommit, passedProject, log.refreshProjectLog);
  const storage = useStorageWarning();
  // "I'm working on it": shared projects only. Saving keeps yours unless "Keep working" is unchecked.
  const flag = useProjectWorking(access.folder ? passedProject : null);
  const [keepWorking, setKeepWorking] = useState(true);
  const flagClaim = flag.working?.claim ?? null;
  const commits = useCommitActions({
    passedProject, projectLog, projectPath, selectedBranch, username, hasUnsavedChanges,
    loadProjectLog, requestPath: pathPrompt.requestPath, storage,
    releaseWorking: !keepWorking && !!flagClaim?.mine, onCommitted: () => setKeepWorking(true),
  });
  const branches = useBranchActions({
    passedProject, projectId, projectLog, projectPath, username, loadProjectLog,
    setProjectLog: log.setProjectLog, setSelectedBranch: log.setSelectedBranch,
    invalidatePendingLoads: log.invalidatePendingLoads, requestPath: pathPrompt.requestPath,
    closeBranchMenu: () => setIsDropdownOpen(false), setFocusedCommitId,
  });
  useDraftWatch({ passedProject, projectPath, selectedBranch, username, isListener: access.isListener });

  // "Discard changes": shown only when the folder differs from the last saved version of this alternative.
  const [showDiscard, setShowDiscard] = useState(false);
  const historyCol = useHistoryColumn();
  const [dismissTarget, setDismissTarget] = useState<ParallelVersion | null>(null);
  // Every line that split off this alternative, folded into the rail where it split:
  // parallel versions (dismissed ones stay hidden) and alternatives made from it.
  const openParallel = openParallelVersions(projectLog ?? {}, selectedBranch || "main", username || undefined);
  const branchCommits = (name: string) => ((projectLog?.branches ?? []).find((b: any) => b.name === name)?.commits ?? []) as any[];
  const hereIds = new Set(branchCommits(selectedBranch || "main").map((c: any) => String(c.commit_id)));
  const railForks = [
    ...openParallel.map((p) => ({ branch: p.branch, kind: "parallel" as const, author: p.author, parent: p.parent, commits: branchCommits(p.branch) })),
    ...(projectLog?.branches ?? [])
      .filter((b: any) => !b.forkOf && b.name !== (selectedBranch || "main") && (b.commits ?? []).length > 0)
      .map((b: any) => {
        const first = [...b.commits].sort((x: any, y: any) => String(x.timestamp).localeCompare(String(y.timestamp)))[0];
        return { branch: b.name as string, kind: "alternative" as const, author: "", parent: String(first?.parent ?? ""), commits: b.commits as any[] };
      })
      .filter((f: any) => hereIds.has(f.parent)),
  ];
  const parallelActions = useParallelActions(passedProject || "", username || "You", newestOn(projectLog, selectedBranch || "main"), log.refreshProjectLog);
  const forkMenu = (f: { branch: string; kind?: string }) => {
    if (f.kind === "alternative") return [{ label: `Switch to “${f.branch}”`, onClick: () => { void branches.handleSwitchBranch(f.branch); } }];
    const p = openParallel.find((x) => x.branch === f.branch);
    return p ? parallelActions.menu(p) : [];
  };

  // "Preview whole project": someone else's version laid out next to yours.
  const [preview, setPreview] = useState<ActivePreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  useEffect(() => {
    if (!passedProject) return;
    window.ipcRenderer.invoke("get-parallel-preview", passedProject).then((p) => setPreview(p ?? null)).catch(() => setPreview(null));
  }, [passedProject]);
  const startPreview = async (branch: string) => {
    if (!passedProject) return;
    setPreviewBusy(true);
    try {
      const p = await window.ipcRenderer.invoke("start-parallel-preview", passedProject, branch);
      setPreview(p);
      await openInDaw(p.path);
    } catch (err) {
      notify.error("Couldn't preview that version", String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setPreviewBusy(false);
    }
  };
  const endPreview = async () => {
    if (!passedProject) return;
    setPreviewBusy(true);
    try {
      await window.ipcRenderer.invoke("end-parallel-preview", passedProject);
      setPreview(null);
      notify.info("Back to yours", "The preview folder is in the Trash. Close it in your DAW if it's still open.");
    } catch (err) {
      notify.error("Couldn't close the preview", String((err as Error)?.message ?? err));
    } finally {
      setPreviewBusy(false);
    }
  };
  const discardChanges = async () => {
    if (!passedProject || !working.baseCommitId) return;
    if (!(await ensureClosedInDaw(passedProject, "discard"))) return;
    const r = await window.ipcRenderer.invoke("discard-working-changes", passedProject, working.baseCommitId);
    setShowDiscard(false);
    await working.recheck();
    await loadProjectLog(passedProject);
    notify.success("Changes discarded", r?.trashedAs ? `Your previous files are in the Trash, in “${r.trashedAs}”.` : "Deleted files were brought back.");
  };

  // Cmd+K (or Ctrl+K) opens the alternatives menu
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (compare.openRef.current) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsDropdownOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [compare.openRef]);

  // Back navigation: from project settings, step back to the project view;
  // otherwise return to the library (which restores the folder you came from).
  const handleBack = () => {
    if (showSettings) {
      setShowSettings(false);
      return;
    }
    navigate("/");
  };

  const handleOpenInDaw = async () => {
    if (!projectLog) return;
    if (!projectPath || projectPath === "/") {
      pathPrompt.requestPath({ type: "checkout" });
      return;
    }
    if (await openInDaw(projectPath)) claimOnOpen();
  };

  /** Opening a shared project in its DAW says you're working on it, with Undo. Someone else's flag stays theirs. */
  const claimOnOpen = () => {
    const w = flag.working;
    if (!passedProject || !w?.canSet || w.claim) return;
    hub.setWorking(passedProject, true).then(() => {
      notify.withActions("Everyone sees you’re working on it", "Untick Keep working when you save, or click your avatar, to let go.", [
        { label: "Undo", run: () => { void hub.setWorking(passedProject, false); } },
      ]);
    }).catch((err) => console.warn("[History] Could not set the working flag:", err));
  };

  /** Saves the chosen location, then continues whatever was waiting on it. */
  const handleConfirmPath = async (path: string, setLoading: (loading: boolean) => void) => {
    const { pendingAction } = pathPrompt;
    try {
      // The picked folder is the project itself when it holds the song (or carries its name); else the project goes inside it.
      const detected = await window.ipcRenderer.invoke("detect-daw", path).catch(() => null);
      const isProjectFolder = !!detected?.isValid || path.split("/").pop() === passedProject;
      const updated = await window.ipcRenderer.invoke("update-project-path", projectId || passedProject, isProjectFolder ? path : `${path}/${passedProject}`);
      if (updated?.renamedTo && projectId) {
        // The folder carries another name and the project took it: reopen the page under it.
        pathPrompt.closePathModal();
        navigate(`/history/${projectId}`, { replace: true, state: { ...location.state, projectName: updated.renamedTo } });
        return;
      }
      await loadProjectLog(passedProject);

      if (pendingAction?.type === "checkout" && (await ensureClosedInDaw(passedProject, "restore it"))) {
        await window.ipcRenderer.invoke("rollback-project", passedProject, pendingAction.commitId);
      }
      if (pendingAction?.type === "commit") {
        await commits.resumeCommitAfterPath();
      }
      if (pendingAction?.type === "branch" && !(await branches.resumeBranchAfterPath())) {
        return;
      }
      pathPrompt.closePathModal();
    } finally {
      setLoading(false);
    }
  };

  const handleMerge = async (fromBranch: string, toBranch: string) => {
    try {
      if (!(await ensureClosedInDaw(passedProject, "merge"))) return;
      await window.ipcRenderer.invoke(
        "merge-branches",
        passedProject,
        projectId || "",
        fromBranch,
        toBranch,
        username || "unknown",
      );
      setIsMerging(false);
    } catch (error) {
      console.error("Merge failed:", error);
    }
  };

  if (!projectLog) {
    return (
      <div className="history-page history-loading-container">
        <div className="history-loading-content">
          <div className="history-loading-spinner" />
          <div className="history-loading-text">Loading project...</div>
        </div>
      </div>
    );
  }

  if (!projectLog.branches) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-gray-400">
        <div className="text-xl mb-4">Oops, this project doesn't exist</div>
        <Link
          to="/"
          className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
        >
          Go back to Library
        </Link>
      </div>
    );
  }

  const { visibleCommits, versionTagPopover } = tags;

  return (
    <div className="history-page px-6 pt-2 pb-6">
      <HistoryHeader
        projectName={passedProject || ""}
        alternative={selectedBranch || "main"}
        daw={projectLog.daw ?? undefined}
        isSyncing={log.isSyncing}
        showSettings={showSettings}
        access={access}
        syncStatus={access.folder ? sharing?.status[access.folder.folderId] : undefined}
        onBack={handleBack}
        onToggleAlternatives={() => setIsDropdownOpen(!isDropdownOpen)}
        alternativesMenu={isDropdownOpen && (
          <BranchMenu
            branches={projectLog.branches}
            selectedBranch={selectedBranch}
            onSwitchBranch={branches.handleSwitchBranch}
            onCreateBranch={(name) => {
              commits.setIsCreatingCommit(false);
              branches.handleCreateBranch(name);
            }}
            onClose={() => setIsDropdownOpen(false)}
            error={branches.branchError}
            isCreating={branches.isCreatingBranch}
          />
        )}
        onOpenInDaw={handleOpenInDaw}
        onShare={() => passedProject && sharing?.shareProject(passedProject)}
        onToggleSettings={() => setShowSettings(!showSettings)}
        workingFlag={flag.working && (flag.working.canSet || flagClaim) ? { working: flag.working, busy: flag.busy, onToggle: () => { void flag.toggle(); } } : undefined}
        sync={access.folder ? { incoming: sharedSync.incoming, pulling: sharedSync.pulling, transfer: sharedSync.transfer, pull: () => { void sharedSync.pull(); } } : undefined}
      />
      {parallelActions.dialogs}
      <DismissDialog
        projectName={passedProject || ""}
        version={dismissTarget}
        username={username || "You"}
        onClose={() => setDismissTarget(null)}
        onDone={async () => { setDismissTarget(null); await log.refreshProjectLog(); }}
      />
      <DiscardChangesDialog
        open={showDiscard && working.changes.length > 0}
        projectName={passedProject || ""}
        alternative={selectedBranch || "main"}
        changes={working.changes}
        dawOpen={working.dawOpen}
        onDiscard={discardChanges}
        onClose={() => setShowDiscard(false)}
      />

      {!showSettings && (() => {
        const current = projectLog?.branches?.find((b: any) => b.name === (selectedBranch || "main")) as any;
        const from = current?.forkOf ? projectLog?.branches?.find((b: any) => b.name === current.forkOf.branch) : null;
        return (
          <ForkNotice
            dismissed={current?.forkOf ? dismissalOf(current, String(newestOn(projectLog, selectedBranch || "main") ?? "")) : null}
            forkOf={from ? current.forkOf : null}
            branchName={selectedBranch || "main"}
            fromCount={from?.commits?.length ?? 0}
            onGoTo={(b) => { void branches.handleSwitchBranch(b); }}
          />
        );
      })()}

      <div
        className={showSettings ? "history-settings" : "history-main"}
        style={{ ["--history-col" as string]: `${historyCol.width}px` }}
      >
        {showSettings ? (
          <ProjectSettings
            projectId={projectId || ""}
            projectName={passedProject || "Project"}
            onBack={() => setShowSettings(false)}
          />
        ) : (
          <>
            <PreviewingBar
              preview={preview}
              dawName={dawInfo(projectLog?.daw ?? undefined).name}
              busy={previewBusy}
              onOpen={() => preview && openInDaw(preview.path)}
              onBack={() => { void endPreview(); }}
              onMakeMain={async () => {
                if (!preview || !passedProject) return;
                if (!(await ensureClosedInDaw(passedProject, "make it main"))) return;
                try {
                  await window.ipcRenderer.invoke("make-parallel-version-main", passedProject, preview.branch, username || "You");
                  await endPreview();
                  await log.refreshProjectLog();
                  notify.success(`${preview.author || "Their"} version is now main`, "Your version stays in the history.");
                } catch (err) {
                  notify.error("Couldn't make it main", String((err as Error)?.message ?? err));
                }
              }}
            />
            <VersionTagFilter
              tags={tags.branchVersionTags}
              tagColors={tags.tagColors}
              activeTags={tags.activeVersionTags}
              onToggle={tags.toggleVersionTagFilter}
              effectiveFilterCount={tags.effectiveVersionFilter.length}
              visibleCount={visibleCommits.length}
              totalCount={tags.branchCommits.length}
            />

            {visibleCommits.length > 0 ? (
              <CommitGraph
                commits={visibleCommits}
                tagColors={tags.tagColors}
                onEditTags={(commitId, x, y) => tags.setVersionTagPopover({ commitId, x, y })}
                onCheckout={commits.handleCheckout}
                onDeleteCommit={commits.handleDeleteCommitRequest}
                onBranchCreate={branches.handleBranchFromCommit}
                currentCommitId={projectLog.lastCheckout?.commitId}
                selectedCommitId={versionFocus}
                onCommitSelect={setFocusedCommitId}
                unsavedSelected={showUnsaved}
                onSelectUnsaved={() => setFocusedCommitId(UNSAVED_ID)}
                unsavedBaseMessage={baseMessage}
                workingOnSave={!flagClaim ? undefined : flagClaim.mine
                  ? { mine: true, keep: keepWorking, setKeep: setKeepWorking }
                  : { mine: false, name: flagClaim.name, since: flagClaim.since, takeOver: flag.working?.canSet ? () => { void flag.toggle(); } : undefined }}
                lastCheckoutTimestamp={projectLog.lastCheckout?.timestamp}
                hasUnsavedChanges={hasUnsavedChanges}
                restoringCommitId={commits.restoringCommitId}
                projectName={passedProject}
                projectId={projectId || ""}
                currentBranch={selectedBranch}
                onSaveCommit={commits.handleSaveCommit}
                onCancelSave={commits.cancelCommitForm}
                isCommitting={commits.isCommitting}
                isCreatingCommit={commits.isCreatingCommit}
                unsavedCount={working.changes.length}
                unsavedSummary={unsavedSummary(working)}
                onDiscard={() => setShowDiscard(true)}
                readOnly={access.isListener}
                me={username}
                forks={railForks}
                forkMenu={forkMenu}
                onPreviewFork={access.isListener ? undefined : (b) => { void startPreview(b); }}
                canCompare={compare.canCompare}
                onCompare={(id) => { setFocusedCommitId(id); compare.open(id); }}
                onDismissFork={(b) => setDismissTarget(openParallelVersions(projectLog, selectedBranch || "main", username || undefined).find((p) => p.branch === b) ?? null)}
              />
            ) : (
              <div className="text-white text-center py-10">
                {branches.isCreatingBranch
                  ? "Loading branch..."
                  : "No versions in this branch"}
              </div>
            )}
          </>
        )}

        {/* Bottom panels and the preview dropzone are hidden in the settings view */}
        {!showSettings && (
          <HistoryBottomPanels
            activeTab={activeMobileTab}
            onTabChange={setActiveMobileTab}
            projectName={passedProject}
            fileCommitId={showUnsaved ? UNSAVED_ID : activeCommit?.commit_id || projectLog.lastCheckout?.commitId}
            changesKey={showUnsaved ? unsavedKey : undefined}
            projectPath={projectPath}
            onSelectPath={pathPrompt.openPathModal}
            plugins={(projectLog as any).metadata?.plugins || []}
          />
        )}

        {!showSettings && (
          <PreviewBar
            activeCommit={activeCommit}
            versionNumber={versionNumber}
            player={player}
            upload={upload}
            canCompare={compare.versions.length > 1}
            onCompare={() => compare.open()}
            projectName={passedProject}
          />
        )}
        {!showSettings && (
          <div
            className="history-divider"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the history column"
            aria-valuenow={historyCol.width}
            aria-valuemin={HISTORY_COL_MIN}
            aria-valuemax={HISTORY_COL_MAX}
            tabIndex={0}
            onPointerDown={historyCol.startDrag}
            onKeyDown={historyCol.onKey}
          />
        )}
      </div>

      {/* Compare versions: full screen over everything, including the app chrome */}
      {compare.session && compare.version &&
        createPortal(
          <CompareView
            key={compare.version.commitId}
            projectName={passedProject}
            version={compare.version}
            versions={compare.versions}
            getStartTime={compare.getStartTime}
            autoPlay={compare.session.autoPlay}
            onTakeover={compare.handleTakeover}
            onClose={compare.handleClose}
          />,
          document.body,
        )}

      {/* Version tag editor */}
      {versionTagPopover && (
        <TagManagerPopover
          title="Version Tags"
          x={versionTagPopover.x}
          y={versionTagPopover.y}
          tags={tags.findCommitTags(versionTagPopover.commitId)}
          tagColors={tags.tagColors}
          suggestions={tags.versionTagSuggestions}
          onAddTag={(tag, color) => tags.handleAddVersionTag(versionTagPopover.commitId, tag, color)}
          onRemoveTag={(tag) => tags.handleRemoveVersionTag(versionTagPopover.commitId, tag)}
          onClose={() => tags.setVersionTagPopover(null)}
        />
      )}

      <PathSelectionModal
        isOpen={pathPrompt.showPathModal}
        onClose={pathPrompt.closePathModal}
        onConfirm={handleConfirmPath}
      />
      <MergeModal
        isOpen={isMerging}
        onClose={() => setIsMerging(false)}
        onSubmit={handleMerge}
        projectName={passedProject}
        projectId={projectId || ""}
      />
      <HistoryWarningModals
        commits={commits}
        storage={storage}
        onManageSettings={() => navigate("/settings")}
      />
    </div>
  );
};
