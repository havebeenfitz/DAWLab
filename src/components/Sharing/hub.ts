import type { ParallelPlacement } from '../../../shared/forks'
import type { TransferProgress } from '../../../shared/transfer-progress'
/** Renderer-side calls and events for DAWLab sharing (see electron/sync). Tokens never reach the renderer. */

export type SpaceRole = 'owner' | 'admin' | 'edit' | 'listen'
export type InviteRole = 'edit' | 'listen'
/** Roles the owner or an admin can give someone already in the folder. */
export type AssignableRole = 'admin' | InviteRole

/** Owner and admins manage the folder: people, invites, names, deleting projects. */
export const canManage = (role: SpaceRole | null | undefined) => role === 'owner' || role === 'admin'

export interface HubSettings { hubUrl: string; hasKey: boolean }
export interface ProjectRemote { hubUrl: string; role: 'edit' | 'listen'; editUrl: string; listenUrl?: string; lastSync?: string }
export interface SyncResult { pushed: number; pulled: number; uploadedFiles: number; downloadedFiles: number; remote: ProjectRemote }

export interface SpaceMember { id: string; name: string; role: SpaceRole; joinedAt: string }
export interface SpaceProject { id: string; name: string; daw: string; addedAt: string; addedBy: string; updatedAt?: string }

/** A shared folder as this Mac knows it. */
export interface SharedFolder {
  folderId: string
  hubUrl: string
  spaceId: string
  memberId: string
  role: SpaceRole
  name: string
  localRoot: string
  projectCount: number
  members: SpaceMember[]
  lastSync?: string
  lastError?: string
  /** You were removed or the owner stopped sharing; your copies are still on this Mac. */
  accessClosed?: boolean
}

export interface SpaceDetails {
  space: { id: string; name: string; createdAt: string }
  me: { id: string; name: string; role: SpaceRole }
  members: SpaceMember[]
  projects: SpaceProject[]
  local: SharedFolder
}

/** `code` is there when this Mac created the invite (the hub keeps only a hash). */
export interface InviteInfo { id: string; role: InviteRole; expiresAt: string; maxUses: number; uses: number; code?: string }
export interface CreatedInvite extends Omit<InviteInfo, 'code'> { code: string; link: string }
export interface InvitePreview {
  hubUrl: string
  space: { id: string; name: string }
  role: InviteRole
  invitedBy: string
  projectCount: number
  memberCount: number
  expiresAt: string
  /** You are already in this folder: joining syncs it and doesn't use up the invite. */
  alreadyIn?: { folderId: string; role: SpaceRole }
}

/** A shared project's "I'm working on this" flag. */
export interface ProjectWorking {
  /** The folder's server keeps flags and you may edit, so you can set yours. */
  canSet: boolean
  /** Who works on it now; null when nobody does. */
  claim: { name: string; since: string; mine: boolean } | null
}

/** A shared project renamed on this Mac by a sync. */
export interface RenamedProject { from: string; to: string; folderRenamed: boolean; folderKept?: string }
/** What a sync renamed on this Mac, and what waits for the project to be closed in its DAW. */
export interface RenameNotices {
  renamedProjects?: RenamedProject[]
  renamedFolders?: Array<{ project: string; from: string }>
  waitingRenames?: Array<{ from: string; to: string; app: string }>
  restoredProjects?: string[]
  missingFolders?: string[]
  offlineProjects?: string[]
  /** The shared folder's folder on this Mac is on a drive that isn't connected. */
  rootOffline?: string
  /** The shared folder's folder is gone from this Mac, with the folder it was in. */
  rootMissing?: string
  /** The shared folder's folder was renamed or moved in Finder, and found again. */
  rootMoved?: { from: string; to: string }
  /** Your own projects are in another folder than the one new projects go to. */
  rootSuggested?: string
}

/** Where a shared folder's projects go on this Mac, and what DAWLab suggests. */
export interface RootInfo {
  root: string
  /** The suggestion follows from where your projects are: nothing to ask. */
  sure: boolean
  reason?: 'mixed' | 'none' | 'unusable' | 'taken'
  /** The folder now (null before sharing). */
  current: string | null
  /** Picked or settled: no suggestion is shown. */
  chosen: boolean
  warning: string | null
  /** Projects DAWLab laid out, with the folder each is in: those outside a folder can move into it. */
  laidOut: Array<{ project: string; folder: string }>
}

export interface RootChange {
  root: string
  moved: string[]
  kept: Array<{ project: string; reason: string }>
  waiting: Array<{ project: string; app: string }>
}

/** This Mac's home folder, once loadHome() has asked for it. */
let homeDir = ''

/** Asks the main process for the home folder, once. */
export async function loadHome(): Promise<string> {
  if (!homeDir) homeDir = (await invoke<string | null>('hub-home').catch(() => null)) ?? ''
  return homeDir
}

/** "~/Music/Logic/Chigura" for a path in your home folder; any other path as it is. */
export function shortPath(p: string, home = homeDir): string {
  return home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p
}

/**
 * The toasts for what a sync renamed or couldn't find. What waits (a rename for
 * its DAW, a missing folder, a project for its drive) is told once per `seen` set.
 */
export interface SyncMessage {
  title: string
  body: string
  /** A notice that needs a choice: it stays, with buttons. */
  ask?: { kind: 'useFolder'; root: string } | { kind: 'pickFolder' }
}

export function renameMessages(r: RenameNotices, seen: Set<string>): SyncMessage[] {
  const out: SyncMessage[] = []
  for (const p of r.renamedProjects ?? []) {
    seen.delete(`${p.from}\u0000${p.to}`)
    const body = p.folderKept
      ? `Its folder on this Mac keeps its name: ${p.folderKept}.`
      : p.folderRenamed ? 'Its folder on this Mac has the new name too.' : 'Everyone in the shared folder sees the new name.'
    out.push({ title: `“${p.from}” is now “${p.to}”`, body })
  }
  for (const f of r.renamedFolders ?? []) {
    seen.delete(`${f.project}\u0000${f.project}`)
    out.push({ title: `Folder renamed to “${f.project}”`, body: `It was “${f.from}”. In a shared folder, a project’s folder carries the project’s name.` })
  }
  for (const w of r.waitingRenames ?? []) {
    const key = `${w.from}\u0000${w.to}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      title: w.from === w.to ? `“${w.from}” keeps its old file names for now` : `“${w.from}” is now “${w.to}” for everyone`,
      body: `It’s open in ${w.app}. Close it there, and DAWLab renames it on this Mac at the next sync, or press Sync now.`,
    })
  }
  for (const name of r.restoredProjects ?? []) {
    seen.delete(`missing\u0000${name}`)
    out.push({
      title: `“${name}” is back`,
      body: 'Its folder was gone from this Mac, so DAWLab laid out the newest version again, under the project’s name.',
    })
  }
  for (const name of r.missingFolders ?? []) {
    const key = `missing\u0000${name}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      title: `“${name}” can’t come back yet`,
      body: `Its folder was gone from this Mac, and another folder called “${name}” is in its place. Rename or move that one, then press Sync now.`,
    })
  }
  if (r.rootMoved) {
    out.push({ title: 'Shared folder found at its new place', body: `New projects now go to ${shortPath(r.rootMoved.to)}.` })
  }
  if (r.rootOffline && !seen.has(`root\u0000offline\u0000${r.rootOffline}`)) {
    seen.add(`root\u0000offline\u0000${r.rootOffline}`)
    out.push({
      title: 'New projects are waiting for a drive',
      body: `They go to ${shortPath(r.rootOffline)}, on a drive that isn’t connected. Connect it, and they come down.`,
    })
  }
  if (r.rootMissing && !seen.has(`root\u0000missing\u0000${r.rootMissing}`)) {
    seen.add(`root\u0000missing\u0000${r.rootMissing}`)
    out.push({
      title: 'New projects have nowhere to go',
      body: `${shortPath(r.rootMissing)} isn’t on this Mac anymore. Choose a folder for projects others add.`,
      ask: { kind: 'pickFolder' },
    })
  }
  if (r.rootSuggested && !seen.has(`root\u0000suggested\u0000${r.rootSuggested}`)) {
    seen.add(`root\u0000suggested\u0000${r.rootSuggested}`)
    out.push({
      title: `Put new projects in ${shortPath(r.rootSuggested)}?`,
      body: 'Your projects in this shared folder are there. Projects others add go to another folder on this Mac now.',
      ask: { kind: 'useFolder', root: r.rootSuggested },
    })
  }
  for (const name of r.offlineProjects ?? []) {
    const key = `offline\u0000${name}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      title: `“${name}” is on a drive that isn’t connected`,
      body: 'DAWLab leaves it as it is. Connect the drive, and it syncs again.',
    })
  }
  return out
}

export interface SyncNowResult extends RenameNotices {
  ok: boolean
  pulledVersions?: number
  pushedVersions?: number
  addedProjects?: string[]
  uploadedProjects?: string[]
  removedProjects?: string[]
  failed?: Array<{ project: string; error: string }>
  error?: string
}

/** One line for what a manual sync did: "Up to date", "3 new versions pulled", "1 new project"… */
export function describeSync(r: SyncNowResult): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const parts = [
    r.addedProjects?.length ? `${plural(r.addedProjects.length, 'new project')}` : '',
    r.pulledVersions ? `${plural(r.pulledVersions, 'new version')} pulled` : '',
    r.uploadedProjects?.length ? `${plural(r.uploadedProjects.length, 'project')} shared` : '',
    r.pushedVersions ? `${plural(r.pushedVersions, 'version')} sent` : '',
    r.removedProjects?.length ? `${plural(r.removedProjects.length, 'project')} deleted from the server` : '',
    r.renamedProjects?.length ? `${plural(r.renamedProjects.length, 'project')} renamed` : '',
    r.renamedFolders?.length ? `${plural(r.renamedFolders.length, 'folder')} renamed` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(', ') : 'Up to date'
}

export type SyncState = 'syncing' | 'synced' | 'error'
export interface SyncStatus {
  folderId: string
  state: SyncState
  message?: string
  /** Files and bytes moving right now. */
  transfer?: TransferProgress
  lastSync?: string
  error?: string
  /** The folder synced over and over on its own; automatic syncs are slowed down. */
  looping?: boolean
  /** Automatic syncs were stopped by hand (Stop syncing or Cancel) until "Sync now". */
  paused?: boolean
  result?: RenameNotices & { pushedVersions: number; pulledVersions: number; addedProjects: string[]; uploadedProjects?: string[]; removedProjects?: string[]; failed: Array<{ project: string; error: string }> }
}

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => window.ipcRenderer.invoke(channel, ...args)

export const hub = {
  // server connection
  getSettings: () => invoke<HubSettings>('hub-get-settings'),
  saveSettings: (s: { hubUrl?: string; hubKey?: string }) => invoke<HubSettings>('hub-save-settings', s),
  testConnection: (s: { hubUrl?: string; hubKey?: string }) => invoke<{ ok: boolean; message: string }>('hub-test-connection', s),

  // projects shared one by one, before shared folders
  getRemote: (projectName: string) => invoke<ProjectRemote | null>('hub-get-remote', projectName),
  syncProject: (projectName: string) => invoke<SyncResult>('hub-sync-project', projectName),
  unlinkProject: (projectName: string) => invoke<{ success: boolean }>('hub-unlink-project', projectName),

  // shared folders
  listFolders: () => invoke<SharedFolder[]>('hub-list-spaces'),
  getFolder: (folderId: string) => invoke<SharedFolder | null>('hub-get-space', folderId),
  getProjectFolder: (projectName: string) => invoke<SharedFolder | null>('hub-get-project-space', projectName),
  details: (folderId: string) => invoke<SpaceDetails>('hub-space-details', folderId),
  shareFolder: (folderId: string, root?: string) => invoke<SharedFolder>('hub-share-folder', folderId, root),
  /** Where the folder's projects go on this Mac, and what DAWLab suggests. */
  rootInfo: (folderId: string) => invoke<RootInfo>('hub-root-info', folderId),
  /** A new folder for the shared folder's projects; `move` takes the ones DAWLab put in the old one along. */
  setRoot: (folderId: string, root: string, move: boolean) => invoke<RootChange>('hub-set-root', folderId, root, move),
  /** Keeps the folder as it is: no more suggestions. */
  keepRoot: (folderId: string) => invoke<boolean>('hub-keep-root', folderId),
  /** Whether a folder can be the shared folder's folder, and a caution about it. */
  checkRoot: (folderId: string, root: string) => invoke<{ problem: string | null; warning: string | null }>('hub-check-root', folderId, root),
  pickFolder: () => invoke<string | null>('pick-folder'),
  syncFolder: (folderId: string) => invoke<SharedFolder | null>('hub-sync-space', folderId),
  syncAll: () => invoke<boolean>('hub-sync-all'),
  syncNow: (folderId: string) => invoke<SyncNowResult>('hub-sync-space-now', folderId),
  pauseSync: (folderId: string) => invoke<boolean>('hub-pause-sync', folderId),
  /** Stops the transfer running now, and automatic syncs of the folder until "Sync now". */
  cancelSync: (folderId: string) => invoke<boolean>('hub-cancel-sync', folderId),
  /** Pull and push one project of a shared folder. */
  syncProjectNow: (projectName: string) => invoke<{ pulledVersions: number; pushedVersions: number }>('hub-sync-project-now', projectName),
  /** Versions others put on the hub that this Mac doesn't have yet. */
  incomingVersions: (projectName: string) => invoke<number>('hub-project-incoming', projectName),
  previewInvite: (input: string) => invoke<InvitePreview>('hub-preview-invite', input),
  join: (input: string, parentDir: string) =>
    invoke<SharedFolder & { addedProjects: string[]; failed: Array<{ project: string; error: string }> }>('hub-join-space', input, parentDir),
  /** Owner only: the hub's disk size and free space (null on S3). */
  serverStorage: (folderId: string) => invoke<{ kind: string; totalBytes: number | null; freeBytes: number | null }>('hub-server-storage', folderId),
  listInvites: (folderId: string) => invoke<InviteInfo[]>('hub-list-invites', folderId),
  createInvite: (folderId: string, role: InviteRole, days?: number, uses?: number) =>
    invoke<CreatedInvite>('hub-create-invite', folderId, role, days, uses),
  revokeInvite: (folderId: string, inviteId: string) => invoke<boolean>('hub-revoke-invite', folderId, inviteId),
  changeRole: (folderId: string, memberId: string, role: AssignableRole) => invoke('hub-change-role', folderId, memberId, role),
  removeMember: (folderId: string, memberId: string) => invoke<boolean>('hub-remove-member', folderId, memberId),
  leave: (folderId: string) => invoke<boolean>('hub-leave-space', folderId),
  stopSharing: (folderId: string) => invoke<boolean>('hub-stop-sharing', folderId),
  /** Folder owner only: deletes a project from the server for everyone; your copy stays. */
  deleteFromServer: (projectName: string) => invoke<{ folderId: string }>('hub-delete-project-from-server', projectName),
  takePendingJoin: () => invoke<string | null>('hub-take-pending-join'),
  /** "I'm working on this" flags of shared projects, by project name. */
  getWorking: () => invoke<Record<string, ProjectWorking>>('hub-get-working'),
  /** Sets your flag (taking it over from anyone else) or clears it. */
  setWorking: (projectName: string, working: boolean) => invoke<ProjectWorking | null>('hub-set-working', projectName, working),
}

// ---------------------------------------------------------------- events
// The preload wraps listeners, so `off` can't remove them. Subscribe to each
// channel once and fan out here instead.

type Listener<T> = (payload: T) => void
const listeners = new Map<string, Set<Listener<any>>>()

function subscribe<T>(channel: string, cb: Listener<T>): () => void {
  let set = listeners.get(channel)
  if (!set) {
    set = new Set()
    listeners.set(channel, set)
    window.ipcRenderer.on(channel, (_e: unknown, payload: T) => {
      for (const l of listeners.get(channel) ?? []) l(payload)
    })
  }
  set.add(cb)
  return () => { set!.delete(cb) }
}

/** Progress text for one operation key: a project name, a folder id, 'open' or 'join'. */
export function onHubProgress(key: string, cb: (message: string, transfer?: TransferProgress) => void) {
  return subscribe<{ key: string; message: string; transfer?: TransferProgress }>('hub-sync-progress', (data) => { if (data?.key === key) cb(data.message, data.transfer) })
}

/** Background sync state of shared folders. */
export const onSyncStatus = (cb: Listener<SyncStatus>) => subscribe<SyncStatus>('hub-status', cb)

/** A sync moved versions of yours into a parallel alternative. */
export const onParallelPlacement = (cb: Listener<{ projectName: string; moves: ParallelPlacement[] }>) =>
  subscribe<{ projectName: string; moves: ParallelPlacement[] }>('hub-parallel-placed', cb)

/** The list of collaborators' new versions changed (main process keeps it). */
export const onNoticesChanged = <T,>(cb: Listener<T>) => subscribe<T>('notifications-changed', cb)

/** New versions arrived while DAWLab is in front: shown as toasts. */
export const onVersionAlerts = (cb: Listener<Array<{ title: string; body: string }>>) =>
  subscribe<Array<{ title: string; body: string }>>('version-alerts', cb)

/** Someone set or cleared a working flag (or names changed): the whole list. */
export const onWorkingChanged = (cb: Listener<Record<string, ProjectWorking>>) =>
  subscribe<Record<string, ProjectWorking>>('hub-working', cb)

/** A dawlab://join link opened while the app was running. */
export const onJoinLink = (cb: Listener<string>) => subscribe<string>('join-shared', cb)

export const errorText = (err: unknown) =>
  String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const roleLabel: Record<SpaceRole, string> = { owner: 'Owner', admin: 'Admin', edit: 'Collaborator', listen: 'Listener' }
export const roleHint: Record<AssignableRole, string> = {
  admin: 'Everything the owner can do, except stopping the share',
  edit: 'Opens projects, saves versions',
  listen: 'Plays previews',
}

/** "2 min ago", "yesterday", or a date. */
export function relativeTime(iso?: string): string {
  if (!iso) return 'never'
  const diff = Date.now() - new Date(iso).getTime()
  const min = Math.round(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d === 1) return 'yesterday'
  if (d < 7) return `${d} days ago`
  return new Date(iso).toLocaleDateString()
}
