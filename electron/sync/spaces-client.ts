/**
 * Shared folders. A Library folder is bound to a "space" on a DAWLab server:
 * every project directly inside the folder is a project of the space, and
 * everyone in the space gets the same folder with the same projects.
 *
 * The binding (server address, space id, this member's token) lives only in
 * the local user dir, never in a project log.
 */
import { hubFetch } from './hub-fetch'
import { outsideSync } from './cancel'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { getUserDir, getUsername } from '../dawvcs/core/constants'
import { getUserConfigManager } from '../dawvcs/core/config'
import { loadLocalProjectLog, saveProjectLog } from '../dawvcs/core/log'
import { loadRegistry, getProjectPath } from '../dawvcs/core/registry'
import { getProjectStorageDirs } from '../dawvcs/core/storage-location'
import { commitExists } from '../dawvcs/core/commits'
import { writeJsonSync } from '../dawvcs/core/fs-utils'
import { isPreviewFolder } from '../dawvcs/operations/scan'
import {
  renameProject, findMovedProjects, relinkProject, checkProjectName, rememberFolderIdentities, recordRename, projectNamed,
  applyDawFileRenames, dawFileRenamePlan, finishInterruptedRenames, folderOffline, folderRenameBlocker, setOwnFolder, isOwnFolder,
  folderIdentity, unrecordedRename, renameSeenInVersions, type FolderRename,
} from '../dawvcs/operations/rename'
import { applyWorkingState, folderWorking, forgetWorking } from './working'
import { freeRoot, rootProblem, rootWarning, suggestRoot, type RootSuggestion } from './space-root'
import { nextRename, numberedName, projectNameProblem, type ProjectRename } from '../../shared/renames'
import { dawHoldingProject } from '../dawvcs/operations/guard'
import { projectIdle } from '../dawvcs/core/project-work'
import { stopDraftWatch } from '../watchers/draftWatcher'
import { renameParallelPreview } from '../dawvcs/operations/parallel-preview'
import {
  allCommits, parseFullInvite, buildFullInvite, parseJoinLink, toSharedLog,
  type CreatedInvite, type InviteInfo, type InvitePreview, type JoinResponse, type SpaceMember, type SpaceProject,
  type SpaceResponse, type SpaceRole, type SharedLog, type AssignableRole, canManage,
} from '../../shared/hub-protocol'
import {
  HubClient, checkOutLatest, createLocalProject, getHubSettings, safeInvitedHub, getProjectRemote, removeProjectRemote, hubError,
  syncProjectWith, renameProjectRemote, type SyncProgress,
} from './hub-client'

export interface LocalSpace {
  folderId: string
  hubUrl: string
  spaceId: string
  token: string
  memberId: string
  role: SpaceRole
  name: string
  /**
   * The shared folder's root on this Mac: projects that arrive from other
   * members are laid out in it (see space-root.ts). Never synced.
   */
  localRoot: string
  /** The root was picked, or settled when sharing or joining: DAWLab doesn't suggest another. */
  rootChosen?: boolean
  /** The root's identity on its disk, so a root renamed or moved in Finder is found again. */
  rootId?: string
  /** Hub project id -> local project name. */
  projects: Record<string, string>
  members?: SpaceMember[]
  lastSync?: string
  lastError?: string
  /** The hub no longer lets this Mac in: you were removed, or the owner stopped sharing. Copies stay. */
  accessClosed?: boolean
  /** Hub projects removed from this Mac's library: sync leaves them alone. */
  ignoredProjects?: string[]
  /** Cancel was pressed on a transfer: no automatic syncs, also after a restart, until "Sync now". */
  syncStopped?: boolean
}

export interface RenamedProject {
  from: string
  to: string
  /** The folder on this Mac was renamed too. */
  folderRenamed: boolean
  /** Why the folder kept its name although it should have followed. */
  folderKept?: string
}

export interface SpaceSyncResult {
  folderId: string
  pushedVersions: number
  pulledVersions: number
  /** Projects that arrived from other people. */
  addedProjects: string[]
  /** Projects of yours that were shared for the first time. */
  uploadedProjects: string[]
  /** Projects the owner deleted from the server: kept on this Mac, outside the folder. */
  removedProjects: string[]
  /** Projects renamed since the last sync, here or by the owner or an admin. */
  renamedProjects: RenamedProject[]
  /** Folders renamed to match their project's name (the name itself didn't change). */
  renamedFolders: Array<{ project: string; from: string }>
  /** Renames that wait until the project is closed in its DAW. */
  waitingRenames: Array<{ from: string; to: string; app: string }>
  /** Projects whose folder was deleted from this Mac, laid out again under their current name. */
  restoredProjects: string[]
  /** Deleted folders that couldn't be laid out again: another folder already has the project's name. */
  missingFolders: string[]
  /** Projects on a drive that isn't connected: left as they are until it is. */
  offlineProjects: string[]
  /** The root is on a drive that isn't connected: new projects wait for it. */
  rootOffline?: string
  /** The root is gone from this Mac and wasn't found again: new projects wait until another is picked. */
  rootMissing?: string
  /** The root was renamed or moved in Finder, and found again. */
  rootMoved?: { from: string; to: string }
  /** Your own projects are in another folder than the root (a folder shared before roots were settled). */
  rootSuggested?: string
  failed: Array<{ project: string; error: string }>
  space: LocalSpace
}

// ------------------------------------------------------------ local state

const spacesFile = () => path.join(getUserDir(), 'spaces.json')

export function listLocalSpaces(): LocalSpace[] {
  return Object.values(readSpaces())
}

export function getLocalSpace(folderId: string): LocalSpace | null {
  return readSpaces()[folderId] ?? null
}

/** The shared folder a project belongs to, if any. */
export function getSpaceForProject(projectName: string): LocalSpace | null {
  const entry = loadRegistry()[projectName]
  if (!entry) return null
  const folderId = folderManager().getProjectFolder(entry.project_id)
  return folderId ? getLocalSpace(folderId) : null
}

function readSpaces(): Record<string, LocalSpace> {
  try {
    return JSON.parse(fs.readFileSync(spacesFile(), 'utf8')) as Record<string, LocalSpace>
  } catch {
    return {}
  }
}

const spaceListeners = new Set<() => void>()

/** Called after any shared folder is added, changed or forgotten on this Mac. */
export function onSpacesChanged(listener: () => void): () => void {
  spaceListeners.add(listener)
  return () => { spaceListeners.delete(listener) }
}

function spacesChanged() {
  for (const listener of spaceListeners) {
    try {
      // Often called from inside a sync: what a listener starts must outlive that sync's Cancel.
      outsideSync(listener)
    } catch (err) {
      console.warn('[spaces] Listener failed:', (err as Error)?.message ?? err)
    }
  }
}

function writeSpace(space: LocalSpace) {
  const all = { ...readSpaces(), [space.folderId]: space }
  fs.mkdirSync(getUserDir(), { recursive: true })
  writeJsonSync(spacesFile(), all)
  spacesChanged()
}

/** Remembers or lifts a stop made with Cancel. */
export function setSyncStopped(folderId: string, stopped: boolean) {
  const space = getLocalSpace(folderId)
  if (!space || !!space.syncStopped === stopped) return
  const { syncStopped: _old, ...rest } = space
  writeSpace(stopped ? { ...rest, syncStopped: true } : rest)
}

function forgetSpace(folderId: string) {
  const { [folderId]: _gone, ...rest } = readSpaces()
  writeJsonSync(spacesFile(), rest)
  writeInviteCodes(folderId, {})
  forgetWorking(folderId)
  spacesChanged()
}

const folderManager = () => getUserConfigManager(getUsername())

// ------------------------------------------------------------- HTTP

async function call<T>(space: Pick<LocalSpace, 'hubUrl' | 'token'>, p: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await hubFetch(`${space.hubUrl}/api${p}`, {
    method,
    headers: {
      'X-Hub-Token': space.token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw await hubError(res, 'You no longer have access to this shared folder. Ask its owner to invite you again.')
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

const projectClient = (space: LocalSpace, projectId: string) =>
  new HubClient(space.hubUrl, space.token, `/space/projects/${encodeURIComponent(projectId)}`)

const writeRole = (role: SpaceRole) => (role === 'listen' ? 'listen' : 'edit')

// ------------------------------------------------------------- operations

/** Creates a space for a Library folder and uploads every project in it. */
export async function shareFolder(folderId: string, onProgress: SyncProgress = () => {}, root?: string): Promise<SpaceSyncResult> {
  const existing = getLocalSpace(folderId)
  if (existing) return syncSpace(folderId, onProgress)

  const folder = folderManager().getFolders().find((f) => f.id === folderId)
  if (!folder) throw new Error('This folder no longer exists.')
  const { hubUrl, hubKey } = getHubSettings()
  if (!hubUrl) throw new Error('Connect a DAWLab server first: Settings → DAWLab server.')
  const picked = root ?? spaceRootInfo(folderId).root
  const problem = rootProblem(picked, otherRoots(folderId))
  if (problem) throw new Error(problem)
  const localRoot = path.resolve(picked)

  onProgress('Creating the shared folder...')
  const res = await hubFetch(`${hubUrl}/api/spaces`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(hubKey ? { 'X-Hub-Key': hubKey } : {}) },
    body: JSON.stringify({ name: folder.name, memberName: memberName() }),
  })
  if (!res.ok) throw await hubError(res, 'The DAWLab server did not accept the password. Check it in Settings → DAWLab server.')
  const created = (await res.json()) as JoinResponse
  writeSpace({
    folderId,
    hubUrl,
    spaceId: created.space.id,
    token: created.token,
    memberId: created.me.id,
    role: created.me.role,
    name: created.space.name,
    localRoot,
    rootChosen: true,
    projects: {},
  })
  return syncSpace(folderId, onProgress)
}

/**
 * Brings a shared folder up to date in both directions: uploads projects that
 * were added to the folder here, downloads projects others added, and syncs
 * versions of every project.
 */
export async function syncSpace(folderId: string, onProgress: SyncProgress = () => {}): Promise<SpaceSyncResult> {
  const start = getLocalSpace(folderId)
  if (!start) throw new Error('This folder is not shared.')
  let space = start
  try {
    const remote = await call<SpaceResponse>(space, '/space')
    applyWorkingState(folderId, remote.working)
    space = { ...space, name: remote.space.name, role: remote.me.role, members: remote.members }

    const result: SpaceSyncResult = { folderId, pushedVersions: 0, pulledVersions: 0, addedProjects: [], uploadedProjects: [], removedProjects: [], renamedProjects: [], renamedFolders: [], waitingRenames: [], restoredProjects: [], missingFolders: [], offlineProjects: [], failed: [], space }
    space = settleRoot(space, result)
    space = await followRenames(space, remote.projects, result)
    space = await linkKeptCopies(space, remote.projects)
    space = dropDeletedProjects(space, remote.projects, result)
    space = await uploadNewLocalProjects(space, onProgress, result)
    space = await downloadNewRemoteProjects(space, remote.projects, onProgress, result)

    for (const [projectId, projectName] of Object.entries(space.projects)) {
      if (isPreviewFolder(projectName) || !loadLocalProjectLog(projectName)) continue
      onProgress(`Syncing ${projectName}...`)
      try {
        await syncOneProject(space, projectId, projectName, onProgress, result)
      } catch (err) {
        result.failed.push({ project: projectName, error: messageOf(err) })
      }
    }

    // Folders laid out just now are known by their identity too, should they be renamed before the next sync.
    rememberFolderIdentities(Object.values(space.projects))
    space = rememberRoot(space)
    const info = spaceRootInfo(folderId, space)
    if (!info.chosen && info.sure && info.root !== path.resolve(space.localRoot)) result.rootSuggested = info.root
    space = { ...space, lastSync: new Date().toISOString(), lastError: describeFailures(result.failed), accessClosed: undefined }
    writeSpace(space)
    return { ...result, space }
  } catch (err) {
    // Only the hub's own "no such member" (an empty 404) closes access; being offline doesn't.
    const closed = (err as { status?: number })?.status === 404 || undefined
    writeSpace({ ...space, lastError: messageOf(err), accessClosed: closed ?? space.accessClosed })
    throw err
  }
}

/**
 * Copies kept on this Mac from an earlier time in this folder (you left, were
 * removed, or the owner stopped sharing and shared again) are linked back to
 * their hub projects by project id, so they are synced, not uploaded or
 * downloaded a second time. Runs before anything is uploaded.
 */
async function linkKeptCopies(space: LocalSpace, remoteProjects: SpaceProject[]): Promise<LocalSpace> {
  let projects = { ...space.projects }
  const unlinked = remoteProjects.filter((p) => !(projects[p.id] && loadLocalProjectLog(projects[p.id])))
  if (unlinked.length === 0) return space
  for (const project of unlinked) {
    let log: SharedLog
    try {
      log = (await projectClient(space, project.id).getProject()).log
    } catch {
      continue // the download step reports it
    }
    const kept = localCopyOf(log.id, new Set(Object.values(projects)))
    if (!kept) continue
    folderManager().moveProject(kept.projectId, space.folderId)
    projects = { ...projects, [project.id]: kept.projectName }
  }
  const next = { ...space, projects }
  writeSpace(next)
  return next
}

/**
 * Keeps names and folders in step before anything is synced:
 * 1. A project folder renamed or moved in Finder is found again (by its
 *    identity on disk, its versions folder or its files). When the owner or
 *    an admin renamed a folder that carried the project's name, the project
 *    takes the folder's new name, on the server too, unless it was renamed
 *    there meanwhile: then the server's name stands.
 * 2. A project renamed on the server is renamed here, with its folder (see
 *    folderRule). A copy DAWLab laid out always carries the project's name,
 *    so a member's folder renamed in Finder gets the project's name back.
 *    The DAW file follows once the project's log has the rename.
 * `remoteProjects` is updated in place with renames made here.
 */
async function followRenames(space: LocalSpace, remoteProjects: SpaceProject[], result: SpaceSyncResult): Promise<LocalSpace> {
  let projects = { ...space.projects }
  // A rename cut short (DAWLab was closed in the middle of it) is finished first.
  for (const done of finishRenames(Object.values(projects))) {
    const id = Object.keys(projects).find((k) => projects[k] === done.from)
    if (id) projects = { ...projects, [id]: done.to }
  }
  const byLocalName = new Map(Object.entries(projects).map(([id, name]) => [name, id]))
  noteOwnFolders({ ...space, projects }, remoteProjects)
  rememberFolderIdentities([...byLocalName.keys()])
  // What a folder DAWLab laid out was called before it was renamed or moved in Finder (see unrecordedRename).
  const formerFolders = new Map<string, string>()
  // Folders found renamed or moved just now: their new name is the user's, not one the project had.
  const movedNow = new Set<string>()
  for (const moved of findMovedProjects([...byLocalName.keys()])) {
    relinkProject(moved.name, moved.to)
    movedNow.add(moved.name)
    if (!isOwnFolder(moved.name)) formerFolders.set(moved.name, path.basename(moved.from))
    const folderName = path.basename(moved.to)
    // Only a folder that carried the project's name gives it its new one: a folder you named otherwise is just a folder.
    if (!canManage(space.role) || folderName === moved.name || path.basename(moved.from) !== moved.name) continue
    const id = byLocalName.get(moved.name)!
    const remote = remoteProjects.find((p) => p.id === id)
    // Renamed on the server since this Mac last looked: that name stands, the folder's doesn't override it.
    if (!remote || remote.name !== moved.name) continue
    try {
      const name = checkProjectName(folderName)
      await call(space, `/space/projects/${encodeURIComponent(id)}`, 'PATCH', { name })
      remote.name = name
    } catch (err) {
      result.failed.push({ project: moved.name, error: `Renamed to “${folderName}” in Finder, but the server kept the old name: ${messageOf(err)}` })
    }
  }
  for (const remote of remoteProjects) {
    const local = projects[remote.id]
    if (!local || isPreviewFolder(remote.name) || !loadLocalProjectLog(local)) continue
    const wanted = remote.name.normalize('NFC')
    // A name that can't be a folder's (an older DAWLab allowed some): this copy keeps the name it was given.
    if (projectNameProblem(wanted)) continue
    const projectPath = getProjectPath(local)
    // On a drive that isn't connected: left as it is, and renamed once the drive is back (syncOneProject says so).
    if (projectPath && folderOffline(projectPath)) continue
    const folder = folderRule(local)
    // The names this Mac knew the project by, kept until the hub's renames are in (followUnrecordedRename).
    // A folder that follows the project and wasn't renamed by hand still has a name the project had.
    const followedFolder = folder === 'follow' && projectPath && !movedNow.has(local) ? path.basename(projectPath) : ''
    const formerNames = [local, followedFolder, formerFolders.get(local) ?? '']
    noteFormerNames(local, formerNames, wanted)
    const name = freeName(wanted, local)
    const folderOff = folder === 'follow' && !!projectPath && fs.existsSync(projectPath) && path.basename(projectPath) !== name
    if (local === name && !folderOff) continue
    // Only its folder is off, and can't take the name (said when the project was renamed): nothing to do.
    if (local === name && folderRenameBlocker(projectPath!, name, local)) continue
    // Never move a project out from under its DAW: it waits for the next sync after it is closed.
    const app = await dawHoldingProject(local)
    if (app) {
      result.waitingRenames.push({ from: local, to: name, app })
      continue
    }
    try {
      // A save or a restore in flight finishes under the name it started with.
      await projectIdle(local)
      const renamed = renameLocalCopy(local, name, folder)
      if (renamed.name !== local) {
        projects = { ...projects, [remote.id]: renamed.name }
        writeSpace({ ...space, projects })
        result.renamedProjects.push({
          from: local, to: renamed.name, folderRenamed: renamed.folderRenamed,
          ...(renamed.folderKept ? { folderKept: renamed.folderKept } : {}),
        })
      } else if (renamed.folderRenamed) {
        result.renamedFolders.push({ project: local, from: path.basename(projectPath!) })
      }
    } catch (err) {
      result.failed.push({ project: local, error: `Couldn't rename it to “${name}”: ${messageOf(err)}` })
    }
  }
  const next = { ...space, projects }
  writeSpace(next)
  return next
}

/**
 * How a project's folder on this Mac follows its name. A copy DAWLab laid out
 * always carries the project's name. A folder of your own (you shared the
 * project from it, or pointed DAWLab at it) follows only while it carries the
 * project's name: what you call it otherwise is your choice.
 */
const folderRule = (projectName: string): FolderRename => (isOwnFolder(projectName) ? 'if-named-after' : 'follow')

/**
 * Projects you added to the shared folder were shared from folders of your own.
 * Noted on this Mac, so it still holds after you leave and are invited again
 * (the server then knows you as a new member).
 */
function noteOwnFolders(space: LocalSpace, remoteProjects: SpaceProject[]) {
  for (const remote of remoteProjects) {
    const local = space.projects[remote.id]
    if (local && remote.addedBy === space.memberId) setOwnFolder(local, true)
  }
}

/**
 * Finishes renames that were cut short (DAWLab was closed in the middle of
 * one), with everything that goes by the project's name. Returns what was finished.
 */
export function finishRenames(names?: string[]): Array<{ from: string; to: string }> {
  const finished = finishInterruptedRenames(names)
  for (const { from, to } of finished) {
    renameProjectRemote(from, to)
    renameParallelPreview(from, to)
    for (const space of listLocalSpaces()) {
      const id = Object.keys(space.projects).find((k) => space.projects[k] === from)
      if (id) writeSpace({ ...space, projects: { ...space.projects, [id]: to } })
    }
  }
  return finished
}

/** `name`, or `name (2)`, `name (3)`... when another project on this Mac already has it. */
function freeName(name: string, current: string): string {
  let candidate = name
  for (let i = 2; projectNamed(candidate, current); i++) candidate = numberedName(name, i)
  return candidate
}

/** Renames a project on this Mac, and its folder as `folder` says. Nothing may be in flight on it (projectIdle). */
function renameLocalCopy(oldName: string, newName: string, folder: FolderRename, record: ProjectRename | null = null) {
  const renamed = renameProject(oldName, newName, { folder, record })
  if (renamed.name !== oldName) stopDraftWatch(oldName) // the page watching it opens again under the new name
  renameProjectRemote(oldName, renamed.name)
  renameParallelPreview(oldName, renamed.name)
  return renamed
}

/**
 * Renames a project, with its folder when it carries the project's name (for a
 * shared copy DAWLab laid out, always). In a shared folder only the owner or
 * an admin may, and everyone gets the new name. `fromFinder`: the name comes
 * from a folder renamed in Finder, not typed in DAWLab, so it never overrides
 * a rename made on the server meanwhile.
 */
export async function renameAnyProject(projectName: string, newName: string, opts: { fromFinder?: boolean } = {}) {
  const name = checkProjectName(newName)
  const found = findSharedProject(projectName)
  if (!found) {
    await projectIdle(projectName)
    const record = name === projectName ? null : nextRename(loadLocalProjectLog(projectName)?.renames, projectName, name)
    const renamed = renameLocalCopy(projectName, name, 'if-named-after', record)
    await followDawFileRenamesNow(renamed.name)
    return renamed
  }
  const { space, projectId } = found
  if (!canManage(space.role)) throw new Error('Only the owner or an admin of the shared folder can rename its projects.')
  const other = name === projectName ? null : projectNamed(name, projectName)
  if (other) throw new Error(`There is already a project named “${other}”.`)
  const remote = (await call<SpaceResponse>(space, '/space')).projects.find((p) => p.id === projectId)
  if (!remote) throw new Error(`“${projectName}” is no longer in the shared folder.`)
  if (opts.fromFinder && remote.name !== projectName) throw new Error(`“${projectName}” was renamed to “${remote.name}” on the server meanwhile.`)
  noteOwnFolders(space, [remote])
  await projectIdle(projectName)
  const renamed = renameLocalCopy(projectName, name, folderRule(projectName))
  let answer: { rename?: ProjectRename | null }
  try {
    answer = await call(space, `/space/projects/${encodeURIComponent(projectId)}`, 'PATCH', { name: renamed.name })
  } catch (err) {
    // The server said no: put this Mac back as it was.
    await projectIdle(renamed.name)
    renameLocalCopy(renamed.name, projectName, renamed.folderRenamed ? 'follow' : 'keep')
    throw err
  }
  const latest = getLocalSpace(space.folderId) ?? space
  writeSpace({ ...latest, projects: { ...latest.projects, [projectId]: renamed.name } })
  // Only the server records a shared project's renames, so every Mac maps the same file names.
  // (A server from before renames were recorded sends none: the DAW file then keeps its name, here as everywhere.)
  if (answer?.rename) recordRename(renamed.name, answer.rename)
  await followDawFileRenamesNow(renamed.name)
  return renamed
}

/**
 * Gives the DAW file the project's name, as its log's renames say. Not while
 * the DAW has the project open (`app` says which), and not under a save or a
 * restore in flight. `failed` says what couldn't be renamed.
 */
async function settleDawFile(projectName: string): Promise<{ app: string | null; failed: string[] }> {
  if (!dawFileRenamePlan(projectName).length) return { app: null, failed: [] }
  const app = await dawHoldingProject(projectName)
  if (app) return { app, failed: [] }
  await projectIdle(projectName)
  return { app: null, failed: applyDawFileRenames(projectName).failed }
}

/**
 * Right after a rename, and whenever the project is opened: the DAW file takes
 * the project's name unless the DAW has it open. What can't be renamed now is
 * tried again the next time.
 */
export async function followDawFileRenamesNow(projectName: string) {
  for (const problem of (await settleDawFile(projectName)).failed) console.warn(`[rename] ${projectName}: ${problem}`)
}

/**
 * Projects the owner deleted from the server: the copy on this Mac stays, but
 * leaves the shared folder, so it isn't synced or uploaded again.
 */
function dropDeletedProjects(space: LocalSpace, remoteProjects: SpaceProject[], result: SpaceSyncResult): LocalSpace {
  const onHub = new Set(remoteProjects.map((p) => p.id))
  const gone = Object.entries(space.projects).filter(([id]) => !onHub.has(id))
  if (gone.length === 0) return space
  const projects = { ...space.projects }
  for (const [id, name] of gone) {
    delete projects[id]
    moveOutOfFolder(name, space.folderId)
    if (!isPreviewFolder(name) && loadLocalProjectLog(name)) result.removedProjects.push(name)
  }
  const next = { ...space, projects }
  writeSpace(next)
  return next
}

/** Moves a project from the shared folder to the top of the Library. */
function moveOutOfFolder(projectName: string, folderId: string) {
  const entry = loadRegistry()[projectName]
  if (!entry) return
  const manager = folderManager()
  if (manager.getProjectFolder(entry.project_id) === folderId) manager.moveProject(entry.project_id, null)
}

/** A single-project share made on this Mac (Share created both links), not one opened from a link. */
const sharedFromThisMac = (remote: { editUrl?: string; listenUrl?: string }) => !!remote.editUrl && !!remote.listenUrl

async function uploadNewLocalProjects(
  space: LocalSpace, onProgress: SyncProgress, result: SpaceSyncResult,
): Promise<LocalSpace> {
  if (space.role === 'listen') return space
  const mapped = new Set(Object.values(space.projects))
  const registry = loadRegistry()
  const folderMap = folderManager().getProjectFolderMap()
  let projects = { ...space.projects }
  for (const [name, entry] of Object.entries<any>(registry)) {
    if (folderMap[entry.project_id] !== space.folderId || mapped.has(name)) continue
    // A parallel-version preview is a look at someone's version, never a project of its own.
    if (isPreviewFolder(name) || (entry.path && isPreviewFolder(entry.path))) continue
    const remote = getProjectRemote(name)
    if (remote && !sharedFromThisMac(remote)) {
      // Opened from someone else's single-project link: it isn't ours to add to the folder.
      result.failed.push({ project: name, error: `${name} came from someone else's share link, so it can't be added to this folder. Move it out of the folder, or ask its owner to add it.` })
      continue
    }
    const log = loadLocalProjectLog(name)
    if (!log) continue
    onProgress(`Adding ${name} to the shared folder...`)
    try {
      const { project } = await call<{ project: SpaceProject }>(space, '/space/projects', 'POST', { log: toSharedLog(log) })
      projects = { ...projects, [project.id]: name }
      writeSpace({ ...space, projects })
      // You shared it on its own before folders existed; from now on it travels with the folder.
      if (remote) removeProjectRemote(name)
      setOwnFolder(name, true)
      result.uploadedProjects.push(name)
    } catch (err) {
      result.failed.push({ project: name, error: messageOf(err) })
    }
  }
  const next = { ...space, projects }
  writeSpace(next)
  return next
}

async function downloadNewRemoteProjects(
  space: LocalSpace, remoteProjects: SpaceProject[], onProgress: SyncProgress, result: SpaceSyncResult,
): Promise<LocalSpace> {
  let projects = { ...space.projects }
  const ignored = new Set(space.ignoredProjects ?? [])
  // Nowhere to put new projects now: they wait, and the notice says why.
  const rootAway = !!(result.rootOffline || result.rootMissing)
  for (const project of remoteProjects) {
    if (ignored.has(project.id)) continue
    if (isPreviewFolder(project.name)) {
      projects = await dropRemotePreview(space, project, projects)
      continue
    }
    if (projects[project.id] && loadLocalProjectLog(projects[project.id])) continue
    if (rootAway) continue
    onProgress(`Downloading ${project.name}...`)
    try {
      const client = projectClient(space, project.id)
      const { log } = await client.getProject()
      fs.mkdirSync(space.localRoot, { recursive: true })
      const created = createLocalProject(log, space.localRoot)
      folderManager().moveProject(created.projectId, space.folderId)
      projects = { ...projects, [project.id]: created.projectName }
      writeSpace({ ...space, projects })
      await syncProjectWith(created.projectName, client, writeRole(space.role), onProgress)
      await checkOutLatest(created.projectName, created.projectPath, writeRole(space.role), onProgress)
      result.addedProjects.push(created.projectName)
    } catch (err) {
      result.failed.push({ project: project.name, error: messageOf(err) })
    }
  }
  return { ...space, projects }
}

/**
 * A preview an older DAWLab uploaded by mistake ("<song> (preview · name)"):
 * never downloaded. The owner takes it off the hub so nobody gets it.
 */
async function dropRemotePreview(space: LocalSpace, project: SpaceProject, projects: Record<string, string>): Promise<Record<string, string>> {
  if (canManage(space.role)) {
    try {
      await call<void>(space, `/space/projects/${encodeURIComponent(project.id)}`, 'DELETE')
    } catch (err) {
      console.warn(`[spaces] Could not take the preview ${project.name} off the hub:`, messageOf(err))
    }
  }
  const { [project.id]: _gone, ...rest } = projects
  return rest
}

/**
 * One project of a shared folder: its versions both ways, then its folder.
 * Where the folder belongs is settled before anything is written, because
 * versions kept next to the project would bring the old folder back:
 * - deleted from this Mac: it is laid out again under the project's name
 *   today, never under an old one;
 * - on a drive that isn't connected: left as it is until the drive is back.
 */
async function syncOneProject(
  space: LocalSpace, projectId: string, projectName: string, onProgress: SyncProgress, result: SpaceSyncResult,
) {
  const role = writeRole(space.role)
  const registered = getProjectPath(projectName)
  let folder = registered && registered !== 'NA' && registered !== '/' ? registered : null
  // With versions kept next to the project, no folder means nowhere to put versions either.
  const besideProject = getProjectStorageDirs(projectName).mode === 'project'
  let restoring = false
  if (folder && !fs.existsSync(folder)) {
    if (folderOffline(folder)) {
      result.offlineProjects.push(projectName)
      if (besideProject) return
      folder = null
    } else if (role === 'edit') {
      // A folder of your own comes back where it was; a copy DAWLab laid out, in the shared folder's root.
      const own = isOwnFolder(projectName)
      const rootAway = !own && !!(result.rootOffline || result.rootMissing)
      const home = own ? path.dirname(folder) : path.resolve(space.localRoot)
      let fresh = path.join(home, projectName)
      // A copy that had a number ("hannah (2)", another folder has the name) comes back under that number.
      const numbered = path.join(home, path.basename(folder))
      if (fs.existsSync(fresh) && !isEmptyWorkingCopy(fresh) && isNumberedAfter(path.basename(folder), projectName) && !fs.existsSync(numbered)) fresh = numbered
      if (rootAway) {
        // The root's notice says why: it comes back once the root is there again.
        if (besideProject) return
        folder = null
      } else if (fresh !== folder && fs.existsSync(fresh) && !isEmptyWorkingCopy(fresh)) {
        result.missingFolders.push(projectName)
        if (besideProject) return
        folder = null
      } else if (folder) {
        restoring = wasLaidOut(projectName)
        if (fresh !== folder) relinkProject(projectName, fresh)
        folder = fresh
      }
    }
  }

  const counts = await syncProjectWith(projectName, projectClient(space, projectId), role, onProgress)
  result.pushedVersions += counts.pushed
  result.pulledVersions += counts.pulled
  if (!folder) return
  followUnrecordedRename(projectName)
  // A folder that was deleted, or a listener made a collaborator: lay out the newest version.
  if (role === 'edit' && isEmptyWorkingCopy(folder)) {
    await checkOutLatest(projectName, folder, 'edit', onProgress)
    if (restoring) result.restoredProjects.push(projectName)
  }
  await followDawFileRenames(projectName, result)
}

/** "hannah (2)": the folder a copy got because another folder had the project's name. */
const isNumberedAfter = (folderName: string, name: string) =>
  folderName.startsWith(`${name} (`) && /^ \(\d+\)$/.test(folderName.slice(name.length))

/**
 * The project had its folder on this Mac at some point (DAWLab saw it, or
 * laid a version out into it). A listener's copy promoted to collaborator has
 * none yet: its first layout isn't a folder coming back.
 */
function wasLaidOut(projectName: string): boolean {
  return !!loadRegistry()[projectName]?.folder_id || !!loadLocalProjectLog(projectName)?.lastCheckout
}

/**
 * Notes the names this Mac knew a project by, when they differ from the name
 * the hub gives it now, in the project's log (never shared). After the next
 * pull, followUnrecordedRename uses them, should the hub have no record of the rename.
 */
function noteFormerNames(projectName: string, names: string[], to: string) {
  const formers = [...new Set(names.filter((n) => n && n !== to))]
  // Only when its DAW file still carries one of them: nothing to note (and no log written every sync) otherwise.
  if (!formers.length || !unrecordedRename(projectName, formers, to)) return
  const log = loadLocalProjectLog(projectName)
  if (!log) return
  const known: string[] = Array.isArray(log.formerNames?.names) && log.formerNames.to === to ? log.formerNames.names : []
  const all = [...new Set([...known, ...formers])]
  if (all.length === known.length) return
  saveProjectLog(projectName, { ...log, formerNames: { names: all, to } })
}

/**
 * A rename made by a DAWLab from before renames were recorded has no record on
 * the hub, so the DAW file wouldn't follow it. Once the hub's renames are in,
 * the names this Mac knew (noteFormerNames) tell its old name, and the rename
 * is recorded on this Mac only (see unrecordedRename). Kept until the folder is
 * there to look at.
 */
function followUnrecordedRename(projectName: string) {
  const folder = getProjectPath(projectName)
  if (!folder || !fs.existsSync(folder)) return
  const log = loadLocalProjectLog(projectName)
  const noted = log?.formerNames
  let rename: ProjectRename | null = null
  if (noted) {
    const names: string[] = Array.isArray(noted.names) ? noted.names.filter((n: unknown) => typeof n === 'string') : []
    rename = typeof noted.to === 'string' ? unrecordedRename(projectName, names, noted.to) : null
    const { formerNames: _done, ...rest } = log
    saveProjectLog(projectName, rest)
  }
  // A Mac that already took the new name and folder (DAWLab 1.10.0 got that far) knows no old name: the versions may.
  rename ??= renameSeenInVersions(projectName)
  if (rename) recordRename(projectName, rename)
}

/** The DAW file takes the project's name once the log has the rename, unless the DAW has the project open. */
async function followDawFileRenames(projectName: string, result: SpaceSyncResult) {
  const { app, failed } = await settleDawFile(projectName)
  if (app) result.waitingRenames.push({ from: projectName, to: projectName, app })
  for (const error of failed) result.failed.push({ project: projectName, error })
}

/** True when a project folder holds no files of its own (DAWLab's storage folder doesn't count). */
export function isEmptyWorkingCopy(projectPath: string): boolean {
  // A folder that isn't there counts as empty: callers check wasLaidOut first.
  try {
    return fs.readdirSync(projectPath).every((n) => n === '.dawlabproject' || n === '.DS_Store')
  } catch {
    return true
  }
}

/** A local project with the same project id as a hub project's log, not yet linked to another hub project. */
function localCopyOf(id: unknown, taken: Set<string>): { projectName: string; projectId: string } | null {
  if (typeof id !== 'string' || !id) return null
  for (const [name, entry] of Object.entries<any>(loadRegistry())) {
    if (entry?.project_id !== id || taken.has(name)) continue
    if (findSharedProject(name)) continue // already linked to a shared folder
    if (loadLocalProjectLog(name)) return { projectName: name, projectId: id }
  }
  return null
}

/** The project ids (log ids) behind a space's hub projects; unreadable ones are skipped. */
async function remoteLogIds(access: Pick<LocalSpace, 'hubUrl' | 'token'>, hubProjectIds: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const id of hubProjectIds) {
    try {
      const { log } = await new HubClient(access.hubUrl, access.token, `/space/projects/${encodeURIComponent(id)}`).getProject()
      if (typeof log.id === 'string' && log.id) ids.push(log.id)
    } catch {
      /* decided by the others */
    }
  }
  return ids
}

/**
 * Local links to shares on this hub that no longer let you in (you were removed,
 * or the owner stopped sharing and shared again) and that hold copies of the
 * projects being joined. They can never sync again, so they are let go and the
 * copies are picked up by the new share instead of being downloaded twice.
 */
async function releaseDeadLinks(hubUrl: string, joiningSpaceId: string, logIds: string[]) {
  const wanted = new Set(logIds)
  const registry = loadRegistry()
  for (const space of listLocalSpaces()) {
    if (space.hubUrl !== hubUrl || space.spaceId === joiningSpaceId) continue
    const holdsCopies = Object.values(space.projects).some((name) => wanted.has(String(registry[name]?.project_id)))
    if (holdsCopies && !(await stillMember(space))) forgetSpace(space.folderId)
  }
}

/**
 * The Library folder that already holds local copies of the projects being
 * joined, when they all sit in one folder that isn't linked to a share. Joining
 * again then reuses it instead of making a second folder with the same name.
 */
function folderOfKeptCopies(logIds: string[]): string | null {
  const folderMap = folderManager().getProjectFolderMap()
  const folders = new Set<string | null>()
  for (const id of logIds) {
    const kept = localCopyOf(id, new Set())
    if (kept) folders.add(folderMap[kept.projectId] ?? null)
  }
  if (folders.size !== 1) return null
  const [folderId] = [...folders]
  if (!folderId || getLocalSpace(folderId)) return null
  return folderManager().getFolders().some((f: { id: string }) => f.id === folderId) ? folderId : null
}

// ------------------------------------------------------------- one project

/** The shared folder and hub project id behind a local project, if it is in a shared folder. */
export function findSharedProject(projectName: string): { space: LocalSpace; projectId: string } | null {
  const idIn = (space: LocalSpace) => Object.entries(space.projects).find(([, name]) => name === projectName)?.[0]
  const space = getSpaceForProject(projectName)
  const projectId = space && idIn(space)
  if (space && projectId) return { space, projectId }
  // Its library entry may already be gone (a folder deleted in Finder): look in every shared folder.
  for (const other of listLocalSpaces()) {
    const id = idIn(other)
    if (id) return { space: other, projectId: id }
  }
  return null
}

/** A shared folder's projects on the hub, with when each one's history was last written. No files. */
export async function listSpaceProjects(folderId: string): Promise<SpaceProject[]> {
  const space = getLocalSpace(folderId)
  if (!space || space.accessClosed) return []
  const ignored = new Set(space.ignoredProjects ?? [])
  const remote = await call<SpaceResponse>(space, '/space')
  // Also how a reconnect catches up on flags set or cleared while the stream was down.
  applyWorkingState(folderId, remote.working)
  return remote.projects.filter((p) => !ignored.has(p.id) && !isPreviewFolder(p.name))
}

/** One shared project's version history on the hub (no files). */
export async function readSpaceProjectLog(folderId: string, hubProjectId: string): Promise<SharedLog> {
  const space = getLocalSpace(folderId)
  if (!space) throw new Error('This folder is not shared.')
  return (await projectClient(space, hubProjectId).getProject()).log
}

/** The name a shared folder's project has on this Mac, if it is here. */
export function localNameOf(folderId: string, hubProjectId: string): string | null {
  return getLocalSpace(folderId)?.projects[hubProjectId] ?? null
}

/** Names of every project listed in this Mac's shared folders. */
export function sharedProjectNames(): string[] {
  return listLocalSpaces().flatMap((space) => Object.values(space.projects))
}

/**
 * Stops syncing a shared project on this Mac after it is removed from the
 * library: the folder sync never downloads it again. It stays on the hub for
 * everyone else. Returns false when the project isn't shared.
 */
export function forgetSharedProject(projectName: string): boolean {
  const found = findSharedProject(projectName)
  if (!found) return false
  const { space, projectId } = found
  const { [projectId]: _gone, ...projects } = space.projects
  const ignoredProjects = [...new Set([...(space.ignoredProjects ?? []), projectId])]
  writeSpace({ ...space, projects, ignoredProjects })
  return true
}

export interface ProjectSyncResult {
  pulledVersions: number
  pushedVersions: number
}

/**
 * Pulls one project's new versions and alternatives from the hub and
 * sends this Mac's new ones. A project not yet uploaded to its shared folder
 * goes through a folder sync, which uploads it first.
 */
export async function syncSharedProject(projectName: string, onProgress: SyncProgress = () => {}): Promise<ProjectSyncResult> {
  const found = findSharedProject(projectName)
  const folder = getProjectPath(projectName)
  // A folder that is gone is found or laid out again by a folder sync, which knows where it belongs.
  const folderGone = !!found && writeRole(found.space.role) === 'edit'
    && !!folder && folder !== 'NA' && folder !== '/' && !fs.existsSync(folder)
  if (!found || folderGone) {
    const space = found?.space ?? getSpaceForProject(projectName)
    if (!space) throw new Error(`'${projectName}' is not in a shared folder.`)
    const r = await syncSpace(space.folderId, onProgress)
    return { pulledVersions: r.pulledVersions, pushedVersions: r.pushedVersions }
  }
  const counts = await syncProjectWith(projectName, projectClient(found.space, found.projectId), writeRole(found.space.role), onProgress)
  return { pulledVersions: counts.pulled, pushedVersions: counts.pushed }
}

/** How many versions others put on the hub that this Mac doesn't have yet. Reads only the version list. */
export async function countIncomingVersions(projectName: string): Promise<number> {
  const found = findSharedProject(projectName)
  if (!found) return 0
  const { log } = await projectClient(found.space, found.projectId).getProject()
  const { commitsDir } = getProjectStorageDirs(projectName)
  return allCommits(log).filter((c) => !commitExists(projectName, c.commit_id, commitsDir)).length
}

/**
 * Accepts the full invite (code + server, what Share produces), a
 * `dawlab://join?...` link, or a bare `DAWL-XXXX-XXXX-XXXX`, which uses the
 * server from Settings.
 */
export function parseInvite(input: string): { hubUrl: string; code: string } {
  const text = String(input || '').trim()
  if (text.toLowerCase().startsWith('dawlab://')) {
    const { hubUrl, code } = parseJoinLink(text)
    return { hubUrl: safeInvitedHub(hubUrl), code }
  }
  const parsed = parseFullInvite(text)
  if (!parsed) throw new Error('That is not a DAWLab invite. Copy the whole invite code you were sent, starting with DAWL-.')
  if (parsed.hubUrl) return { hubUrl: safeInvitedHub(parsed.hubUrl), code: parsed.code }
  const { hubUrl } = getHubSettings()
  if (!hubUrl) throw new Error('This invite code is incomplete. Ask for the invite again and copy the whole code.')
  return { hubUrl, code: parsed.code }
}

/** What an invite opens, before joining. Doesn't use up the invite. */
export interface InvitePreviewResult extends InvitePreview {
  hubUrl: string
  /** You are already in this folder: joining just syncs it, without using up the invite. */
  alreadyIn?: { folderId: string; role: SpaceRole }
}

export async function previewInvite(input: string): Promise<InvitePreviewResult> {
  const { hubUrl, code } = parseInvite(input)
  const res = await hubFetch(`${hubUrl}/api/invite/peek`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  if (!res.ok) throw await hubError(res, 'This invite is not valid. It may have expired or been used up; ask for a new one.')
  const preview = (await res.json()) as InvitePreview
  const joined = findJoined(hubUrl, preview.space.id)
  if (joined && (await stillMember(joined))) {
    return { ...preview, hubUrl, alreadyIn: { folderId: joined.folderId, role: joined.role } }
  }
  return { ...preview, hubUrl }
}

/**
 * False when the hub no longer knows this Mac's token: the owner removed you.
 * A network error is not proof of that, so it counts as still a member.
 */
async function stillMember(space: LocalSpace): Promise<boolean> {
  try {
    const res = await hubFetch(`${space.hubUrl}/api/space`, { headers: { 'X-Hub-Token': space.token } })
    return res.status !== 404
  } catch {
    return true
  }
}

const findJoined = (hubUrl: string, spaceId: string) =>
  listLocalSpaces().find((s) => s.hubUrl === hubUrl && s.spaceId === spaceId) ?? null

/** Joins a shared folder: creates the Library folder and downloads its projects into `parentDir/<folder name>`. */
export async function joinSpace(input: string, parentDir: string, onProgress: SyncProgress = () => {}): Promise<SpaceSyncResult> {
  const { hubUrl, code } = parseInvite(input)
  onProgress('Checking the invite...')
  // Already in this folder (say the old invite was revoked and a new one sent):
  // don't spend the invite or add yourself twice, just bring the folder up to date.
  const preview = await previewInvite(input)
  if (preview.alreadyIn) {
    const space = getLocalSpace(preview.alreadyIn.folderId)
    if (space) return syncSpace(ensureLibraryFolder(space).folderId, onProgress)
  }
  // Where its projects will go, checked before the invite is used up: never another shared folder's, nor a place that can't hold them.
  const rejoining = findJoined(hubUrl, preview.space.id)
  const others = listLocalSpaces().filter((s) => s.folderId !== rejoining?.folderId && s.localRoot).map((s) => s.localRoot)
  const root = freeRoot(path.join(path.resolve(parentDir || '.'), safeFolderName(preview.space.name)), others)
  const problem = rejoining ? null : rootProblem(parentDir && path.isAbsolute(parentDir) ? root : '', others)
  if (problem) throw new Error(problem)
  const res = await hubFetch(`${hubUrl}/api/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, memberName: memberName() }),
  })
  if (!res.ok) throw await hubError(res, 'This invite is not valid. It may have expired or been used up; ask for a new one.')
  const joined = (await res.json()) as JoinResponse

  // Invited again after being removed: keep the folder and the local copies,
  // take the new access, and sync so everything missed since comes down.
  const already = findJoined(hubUrl, joined.space.id)
  if (already) {
    writeSpace({ ...already, token: joined.token, memberId: joined.me.id, role: joined.me.role, name: joined.space.name, lastError: undefined, accessClosed: undefined })
    return syncSpace(ensureLibraryFolder(getLocalSpace(already.folderId)!).folderId, onProgress)
  }

  const access = { hubUrl, token: joined.token }
  const { projects: remoteProjects } = await call<SpaceResponse>(access, '/space')
  const logIds = await remoteLogIds(access, remoteProjects.map((p) => p.id))
  await releaseDeadLinks(hubUrl, joined.space.id, logIds)
  const reused = folderOfKeptCopies(logIds)
  const folderId = reused ?? folderManager().createFolder(joined.space.name, null).id
  writeSpace({
    folderId,
    hubUrl,
    spaceId: joined.space.id,
    token: joined.token,
    memberId: joined.me.id,
    role: joined.me.role,
    name: joined.space.name,
    localRoot: root,
    rootChosen: true,
    projects: {},
  })
  return syncSpace(folderId, onProgress)
}

/**
 * The Library folder of a shared folder you deleted from the Library is made
 * again, with the same name, and the folder's projects go back into it.
 */
function ensureLibraryFolder(space: LocalSpace): LocalSpace {
  const manager = folderManager()
  if (manager.getFolders().some((f) => f.id === space.folderId)) return space
  const folder = manager.createFolder(space.name, null)
  const registry = loadRegistry()
  for (const name of Object.values(space.projects)) {
    const id = registry[name]?.project_id
    if (id) manager.moveProject(String(id), folder.id)
  }
  const moved = { ...space, folderId: folder.id }
  const { [space.folderId]: _old, ...rest } = readSpaces()
  writeJsonSync(spacesFile(), { ...rest, [folder.id]: moved })
  spacesChanged()
  return moved
}

// ------------------------------------------------------------- working flags

/** One shared project's flag as the window shows it. */
export interface ProjectWorking {
  /** This folder's hub keeps flags, and you may edit: you can set yours. */
  canSet: boolean
  /** Who works on it now; null when nobody does. */
  claim: { name: string; since: string; mine: boolean } | null
}

/** The flag of every shared project on this Mac, by local project name. */
export function workingByProject(): Record<string, ProjectWorking> {
  const out: Record<string, ProjectWorking> = {}
  for (const space of listLocalSpaces()) {
    const w = folderWorking(space.folderId)
    if (!w?.supported || space.accessClosed) continue
    const canSet = space.role !== 'listen'
    for (const [projectId, projectName] of Object.entries(space.projects)) {
      const c = w.claims[projectId]
      const member = c && space.members?.find((m) => m.id === c.by)
      out[projectName] = {
        canSet,
        claim: c ? { name: member?.name || c.name || 'Someone', since: c.since, mine: c.by === space.memberId } : null,
      }
    }
  }
  return out
}

/**
 * Sets your flag on a shared project (taking it over from anyone else) or
 * clears it. One request; the others hear it from the hub as one event.
 */
export async function setProjectWorking(projectName: string, working: boolean): Promise<ProjectWorking | null> {
  const found = findSharedProject(projectName)
  if (!found) throw new Error('This project is not in a shared folder.')
  const { space, projectId } = found
  const res = await call<{ working: unknown }>(space, `/space/projects/${encodeURIComponent(projectId)}/working`, working ? 'PUT' : 'DELETE')
  applyWorkingState(space.folderId, res?.working)
  return workingByProject()[projectName] ?? null
}

// ------------------------------------------------------------- people

export async function getSpaceDetails(folderId: string): Promise<SpaceResponse & { local: LocalSpace }> {
  const space = mustSpace(folderId)
  const details = await call<SpaceResponse>(space, '/space')
  applyWorkingState(folderId, details.working)
  const next = { ...space, name: details.space.name, role: details.me.role, members: details.members }
  writeSpace(next)
  return { ...details, local: next }
}

// The hub keeps only a hash of each invite code, so the owner's Mac remembers
// the codes it created (in their own file, so a sync writing spaces.json can't drop them).
const inviteCodesFile = () => path.join(getUserDir(), 'invite-codes.json')

function readInviteCodes(): Record<string, Record<string, string>> {
  try {
    return JSON.parse(fs.readFileSync(inviteCodesFile(), 'utf8')) as Record<string, Record<string, string>>
  } catch {
    return {}
  }
}

function writeInviteCodes(folderId: string, codes: Record<string, string>) {
  const all = readInviteCodes()
  if (Object.keys(codes).length) all[folderId] = codes
  else delete all[folderId]
  fs.mkdirSync(getUserDir(), { recursive: true })
  writeJsonSync(inviteCodesFile(), all)
}

/** Open invites, each with its full code when this Mac created it. Codes of invites that are gone are forgotten. */
export async function listInvites(folderId: string): Promise<Array<InviteInfo & { code?: string }>> {
  const invites = await call<InviteInfo[]>(mustSpace(folderId), '/space/invites')
  const known = readInviteCodes()[folderId] ?? {}
  const kept: Record<string, string> = {}
  for (const inv of invites) if (known[inv.id]) kept[inv.id] = known[inv.id]
  if (Object.keys(kept).length !== Object.keys(known).length) writeInviteCodes(folderId, kept)
  return invites.map((inv) => (kept[inv.id] ? { ...inv, code: kept[inv.id] } : inv))
}

export interface ServerStorage { kind: string; totalBytes: number | null; freeBytes: number | null }

/** How full the hub's disk is. Only the folder's owner may ask. */
export const getServerStorage = (folderId: string) => call<ServerStorage>(mustSpace(folderId), '/space/storage')

export async function createInvite(folderId: string, role: 'edit' | 'listen', expiresInDays = 7, maxUses = 10) {
  const space = mustSpace(folderId)
  const invite = await call<CreatedInvite>(space, '/space/invites', 'POST', { role, expiresInDays, maxUses })
  const link = `dawlab://join?hub=${encodeURIComponent(space.hubUrl)}&code=${encodeURIComponent(invite.code)}`
  // The code people send carries the server address, so joiners set up nothing.
  const code = buildFullInvite(space.hubUrl, invite.code)
  writeInviteCodes(folderId, { ...(readInviteCodes()[folderId] ?? {}), [invite.id]: code })
  return { ...invite, code, link }
}

export async function revokeInvite(folderId: string, inviteId: string) {
  await call<void>(mustSpace(folderId), `/space/invites/${encodeURIComponent(inviteId)}`, 'DELETE')
  const { [inviteId]: _gone, ...rest } = readInviteCodes()[folderId] ?? {}
  writeInviteCodes(folderId, rest)
}

export const changeMemberRole = (folderId: string, memberId: string, role: AssignableRole) =>
  call<{ member: SpaceMember }>(mustSpace(folderId), `/space/members/${encodeURIComponent(memberId)}`, 'PATCH', { role })

export const removeMember = (folderId: string, memberId: string) =>
  call<void>(mustSpace(folderId), `/space/members/${encodeURIComponent(memberId)}`, 'DELETE')

/** Leaves a folder someone else shared. Local copies of the projects stay. */
export async function leaveSpace(folderId: string) {
  const space = mustSpace(folderId)
  if (space.role === 'owner') throw new Error('You own this folder. Use "Stop sharing" instead.')
  await call<void>(space, `/space/members/${encodeURIComponent(space.memberId)}`, 'DELETE').catch(() => undefined)
  forgetSpace(folderId)
}

/** Owner only: removes everyone's access. Local copies of the projects stay. */
export async function stopSharing(folderId: string) {
  const space = mustSpace(folderId)
  if (space.role !== 'owner') throw new Error('Only the owner can stop sharing this folder.')
  await call<void>(space, '/space', 'DELETE')
  forgetSpace(folderId)
}

// ------------------------------------------------------------- helpers

function mustSpace(folderId: string): LocalSpace {
  const space = getLocalSpace(folderId)
  if (!space) throw new Error('This folder is not shared.')
  return space
}

function memberName(): string {
  try {
    return getUsername() || os.userInfo().username || 'DAWLab user'
  } catch {
    return 'DAWLab user'
  }
}

/** Where DAWLab before 1.10.2 put a shared folder's projects on the sharer's Mac. There is no such folder any more: you pick. */
const legacyRootParent = () => path.join(os.homedir(), 'Music', 'DAWLab')

/**
 * The root was picked by someone, not by DAWLab: chosen (or kept) in the Share
 * dialog, or, for a folder shared before that, picked when joining. Before
 * 1.10.1 only the sharer's root was DAWLab's pick, in ~/Music/DAWLab.
 */
function rootSettled(space: LocalSpace): boolean {
  if (space.rootChosen) return true
  return space.role !== 'owner' && path.dirname(path.resolve(space.localRoot)) !== legacyRootParent()
}

// ------------------------------------------------------------- root

/** The roots of the other shared folders on this Mac. */
function otherRoots(folderId: string): string[] {
  return listLocalSpaces().filter((s) => s.folderId !== folderId && s.localRoot).map((s) => s.localRoot)
}

/**
 * Your own project folders in a Library folder: all its projects before it is
 * shared; once shared, the ones you added (not copies DAWLab laid out).
 */
function ownProjectPaths(folderId: string, space: LocalSpace | null): string[] {
  const registry = loadRegistry()
  const folderOf = folderManager().getProjectFolderMap()
  const names = space
    ? Object.values(space.projects)
    : Object.keys(registry).filter((n) => folderOf[registry[n]?.project_id] === folderId)
  return names
    .filter((n) => registry[n] && !isPreviewFolder(n) && (!space || registry[n].own_folder))
    .map((n) => String(registry[n].path))
}

export interface SpaceRootInfo extends RootSuggestion {
  /** The root now (null before the folder is shared). */
  current: string | null
  /** The root was picked or settled: no suggestion is made. */
  chosen: boolean
  /** A caution about the suggested root (iCloud). */
  warning: string | null
  /** Projects DAWLab laid out, with the folder each is in: those outside a root can move into it. */
  laidOut: Array<{ project: string; folder: string }>
}

/** Where a Library folder's projects go on this Mac, and what DAWLab suggests (see space-root.ts). */
export function spaceRootInfo(folderId: string, space: LocalSpace | null = getLocalSpace(folderId)): SpaceRootInfo {
  const others = otherRoots(folderId)
  // Not shared yet and no folder of your projects to go by: nothing is suggested, you pick one.
  const fallback = space ? path.resolve(space.localRoot) : ''
  const suggestion = suggestRoot(ownProjectPaths(folderId, space), fallback, others)
  const registry = loadRegistry()
  const current = space ? path.resolve(space.localRoot) : null
  const laidOut = Object.values(space?.projects ?? {})
    .filter((n) => {
      const e = registry[n]
      // Only copies with a folder on this Mac: nothing to move for a listener's copy or a deleted one.
      return e && !e.own_folder && !isPreviewFolder(n) && typeof e.path === 'string' && e.path !== 'NA' && e.path !== '/' && fs.existsSync(e.path)
    })
    .map((n) => ({ project: n, folder: path.dirname(path.resolve(String(registry[n].path))) }))
  return { ...suggestion, current, chosen: !!space && rootSettled(space), warning: suggestion.root ? rootWarning(suggestion.root) : null, laidOut }
}

/**
 * Where the root is before anything is downloaded into it. On a drive that
 * isn't connected: new projects wait for it. Renamed or moved in Finder (next
 * to where it was): found again by its identity, with the projects in it.
 * Deleted: made again. Gone with the folder it was in: new projects wait until
 * another root is picked. The notices say which.
 */
function settleRoot(space: LocalSpace, result: SpaceSyncResult): LocalSpace {
  const root = path.resolve(space.localRoot)
  if (fs.existsSync(root)) return space
  if (folderOffline(root)) {
    result.rootOffline = root
    return space
  }
  if (!space.rootId) return space // never made yet: the first download makes it
  const found = siblingsWithIdentity(root, space.rootId)
  if (found.length !== 1) {
    // Deleted: it is made again, and deleted projects come back into it, as any deleted folder does.
    if (fs.existsSync(path.dirname(root))) return { ...space, rootId: undefined }
    // Not even the folder it was in is there (a Mac set up again, under another user name, say): ask.
    result.rootMissing = root
    return space
  }
  const to = found[0]
  const registry = loadRegistry()
  for (const n of Object.values(space.projects)) {
    const p = registry[n]?.path
    if (typeof p !== 'string' || !p.startsWith(root + path.sep)) continue
    const moved = path.join(to, path.relative(root, p))
    if (fs.existsSync(moved)) relinkProject(n, moved)
  }
  result.rootMoved = { from: root, to }
  const next = { ...space, localRoot: to }
  writeSpace(next)
  return next
}

function siblingsWithIdentity(dir: string, id: string): string[] {
  const parent = path.dirname(dir)
  let names: string[]
  try { names = fs.readdirSync(parent) } catch { return [] }
  return names.map((n) => path.join(parent, n)).filter((d) => d !== dir && folderIdentity(d) === id)
}

/** Notes the root's identity once it exists, so a rename in Finder is recognised later. */
function rememberRoot(space: LocalSpace): LocalSpace {
  const id = folderIdentity(path.resolve(space.localRoot))
  return id && id !== space.rootId ? { ...space, rootId: id } : space
}

export interface RootChange {
  root: string
  /** Projects moved into the new root. */
  moved: string[]
  /** Projects that stay where they are, and why. */
  kept: Array<{ project: string; reason: string }>
  /** Projects open in their DAW: they stay; change the folder again after closing them. */
  waiting: Array<{ project: string; app: string }>
}

/**
 * Makes `root` the shared folder's root on this Mac (the same root again: just
 * the move). With `move`, the projects DAWLab laid out elsewhere move into it, each only when that is a plain
 * move on the same disk and nothing is in its place; your own folders stay
 * where they are. Callers keep syncs of this folder out of the way (whileFolderIdle).
 */
export async function setSpaceRoot(folderId: string, root: string, opts: { move: boolean }): Promise<RootChange> {
  const space = mustSpace(folderId)
  const problem = rootProblem(root, otherRoots(folderId))
  if (problem) throw new Error(problem)
  const target = path.resolve(root)
  if (folderOffline(target)) throw new Error('That folder is on a drive that isn’t connected.')
  fs.mkdirSync(target, { recursive: true })
  const next = rememberRoot({ ...space, localRoot: target, rootChosen: true, rootId: undefined })
  writeSpace(next)
  const movable = opts.move ? spaceRootInfo(folderId, next).laidOut.filter((p) => p.folder !== target).map((p) => p.project) : []
  const change: RootChange = { root: target, moved: [], kept: [], waiting: [] }
  const rootDisk = fs.statSync(target).dev
  for (const name of movable) {
    const from = String(loadRegistry()[name]?.path ?? '')
    const to = path.join(target, path.basename(from))
    if (!from || !fs.existsSync(from)) {
      change.kept.push({ project: name, reason: folderOffline(from) ? 'it’s on a drive that isn’t connected' : 'its folder isn’t on this Mac' })
      continue
    }
    if (fs.existsSync(to)) {
      change.kept.push({ project: name, reason: `there is already a folder named “${path.basename(from)}” there` })
      continue
    }
    if (fs.statSync(from).dev !== rootDisk) {
      change.kept.push({ project: name, reason: 'it’s on another drive, and DAWLab only moves folders within a drive' })
      continue
    }
    const app = await dawHoldingProject(name)
    if (app) {
      change.waiting.push({ project: name, app })
      continue
    }
    await projectIdle(name)
    try {
      fs.renameSync(from, to)
      relinkProject(name, to)
      stopDraftWatch(name) // the page watching it opens again at the new place
      change.moved.push(name)
    } catch (err) {
      change.kept.push({ project: name, reason: messageOf(err) })
    }
  }
  return change
}

/** What stands against `root` as the shared folder's root (null when nothing), and a caution that doesn't stop it. */
export function checkSpaceRoot(folderId: string, root: string): { problem: string | null; warning: string | null } {
  const problem = rootProblem(root, otherRoots(folderId))
  return { problem, warning: problem ? null : rootWarning(root) }
}

/** Keeps the root as it is: DAWLab stops suggesting the folder your projects are in. */
export function keepSpaceRoot(folderId: string) {
  writeSpace({ ...mustSpace(folderId), rootChosen: true })
}

function safeFolderName(name: string) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').replace(/^[.\s]+/, '').trim().slice(0, 80)
  return cleaned || 'Shared folder'
}

/** What went wrong with individual projects, for the folder bar: the first problem, and how many more. */
export function describeFailures(failed: Array<{ project: string; error: string }>): string | undefined {
  if (!failed.length) return undefined
  const first = failed[0].error.includes(failed[0].project) ? failed[0].error : `${failed[0].project}: ${failed[0].error}`
  return failed.length === 1 ? first : `${first} (and ${failed.length - 1} more project${failed.length === 2 ? '' : 's'})`
}

const messageOf = (err: unknown) =>
  String((err as Error)?.message ?? err)

/**
 * Takes a project out of its shared folder on this Mac, and on the hub too when
 * you own or administer the folder. Used to clean up projects that should never have been
 * shared (a preview folder added by mistake). Returns whether it was shared.
 */
export async function removeProjectFromSpace(projectName: string): Promise<{ removedOnHub: boolean } | null> {
  const found = findSharedProject(projectName)
  if (!found) return null
  const { space, projectId } = found
  let removedOnHub = false
  if (canManage(space.role)) {
    await call<void>(space, `/space/projects/${encodeURIComponent(projectId)}`, 'DELETE')
    removedOnHub = true
  }
  const { [projectId]: _gone, ...projects } = space.projects
  writeSpace({ ...space, projects })
  return { removedOnHub }
}

/**
 * Folder owner only: deletes a project from the server with every version and
 * file, for everyone in the folder. The copy on this Mac stays, with its
 * history, moved out of the shared folder so the next sync doesn't upload it again.
 */
export async function deleteProjectFromServer(projectName: string): Promise<{ folderId: string }> {
  const found = findSharedProject(projectName)
  if (!found) throw new Error(`${projectName} isn't in a shared folder.`)
  const { space, projectId } = found
  if (!canManage(space.role)) throw new Error('Only the owner or an admin of the folder can delete its projects from the server.')
  await call<void>(space, `/space/projects/${encodeURIComponent(projectId)}`, 'DELETE')
  const { [projectId]: _gone, ...projects } = space.projects
  writeSpace({ ...space, projects })
  moveOutOfFolder(projectName, space.folderId)
  return { folderId: space.folderId }
}
