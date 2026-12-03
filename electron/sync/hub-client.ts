/**
 * Desktop side of DAWLab Hub sharing: share a local project to a hub, sync it
 * (push local versions, pull everyone else's), and open a project someone
 * shared with you. Local storage is unchanged: pulled versions land in the
 * same CAS + commits dirs a local commit would use, so history, rollback and
 * previews work exactly as for local versions.
 */
import { hubFetch, stallWatchdog } from './hub-fetch'
import fs from 'fs'
import path from 'path'
import { folderHasFiles } from './space-root'
import crypto from 'crypto'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'

import { getUserDir } from '../dawvcs/core/constants'
import { loadLocalProjectLog, saveProjectLog, buildProjectLog } from '../dawvcs/core/log'
import { loadRegistry, registerProject } from '../dawvcs/core/registry'
import { getProjectStorageDirs } from '../dawvcs/core/storage-location'
import { commitExists, getCommitFileMap, getCommitPath, saveCommit } from '../dawvcs/core/commits'
import { ensureCasDir, getCasPath } from '../dawvcs/core/cas'
import { writeJsonSync } from '../dawvcs/core/fs-utils'
import { rollbackProject } from '../dawvcs/operations/rollback'
import { projectNamed } from '../dawvcs/operations/rename'
import { projectWork } from '../dawvcs/core/project-work'
import { numberedName } from '../../shared/renames'
import {
  allCommits, isCommitId, isHash, mergeLogs, parseShareLink, toSharedLog, privateSnapshotIds,
  type CreateProjectResponse, type HubRole, type ProjectResponse, type SharedLog,
} from '../../shared/hub-protocol'
import { adoptHubPlacement, placementMoves, type ParallelPlacement } from '../../shared/forks'
import { createTransferTracker, describeTransfer, type TransferProgress } from '../../shared/transfer-progress'

export interface HubSettings {
  hubUrl: string
  hubKey: string
}

export interface ProjectRemote {
  hubUrl: string
  /** The link's token: an edit token lets this machine push and pull, a listen token only fetches previews. */
  token: string
  /** Missing on remotes saved before listen links opened in the app: those are edit links. */
  role?: HubRole
  editUrl: string
  listenUrl?: string
  lastSync?: string
}

export interface SyncResult {
  pushed: number
  pulled: number
  uploadedFiles: number
  downloadedFiles: number
  remote: ProjectRemote
}

export type SyncProgress = (message: string, transfer?: TransferProgress) => void

/** Told when a sync moves your versions into a parallel alternative, so the app can say so. */
let placementListener: (projectName: string, moves: ParallelPlacement[]) => void = () => {}
export function onParallelPlacement(fn: (projectName: string, moves: ParallelPlacement[]) => void) {
  placementListener = fn
}

// ------------------------------------------------------------ local config

const settingsFile = () => path.join(getUserDir(), 'hub.json')
const remotesFile = () => path.join(getUserDir(), 'remotes.json')

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function getHubSettings(): HubSettings {
  return { hubUrl: '', hubKey: '', ...readJson<Partial<HubSettings>>(settingsFile(), {}) }
}

export function saveHubSettings(settings: Partial<HubSettings>): HubSettings {
  const next = { ...getHubSettings(), ...settings }
  next.hubUrl = normalizeHubUrl(next.hubUrl)
  fs.mkdirSync(getUserDir(), { recursive: true })
  writeJsonSync(settingsFile(), next)
  return next
}

/** Remotes hold tokens, so they live in the local user dir, never in the shared log. */
export function getProjectRemote(projectName: string): ProjectRemote | null {
  return readJson<Record<string, ProjectRemote>>(remotesFile(), {})[projectName] ?? null
}

function saveProjectRemote(projectName: string, remote: ProjectRemote) {
  const all = readJson<Record<string, ProjectRemote>>(remotesFile(), {})
  all[projectName] = remote
  fs.mkdirSync(getUserDir(), { recursive: true })
  writeJsonSync(remotesFile(), all)
}

export { saveProjectRemote }

/** Keeps a single-project share with its project after a rename. */
export function renameProjectRemote(oldName: string, newName: string) {
  const all = readJson<Record<string, ProjectRemote>>(remotesFile(), {})
  if (!all[oldName] || oldName === newName) return
  all[newName] = all[oldName]
  delete all[oldName]
  writeJsonSync(remotesFile(), all)
}

export function removeProjectRemote(projectName: string) {
  const all = readJson<Record<string, ProjectRemote>>(remotesFile(), {})
  delete all[projectName]
  writeJsonSync(remotesFile(), all)
}

export function normalizeHubUrl(url: string) {
  const trimmed = (url || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const parsed = new URL(/^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`)
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

// ------------------------------------------------------------- HTTP client

/**
 * Talks to one project on a hub. `base` is `/project` for a legacy project
 * link, or `/space/projects/<id>` for a project in a shared folder.
 */
export class HubClient {
  readonly hubUrl: string
  readonly token: string
  readonly base: string
  constructor(hubUrl: string, token: string, base = '/project') {
    this.hubUrl = hubUrl
    this.token = token
    this.base = base
  }

  private async request(p: string, init: RequestInit & { duplex?: 'half' } = {}): Promise<Response> {
    const res = await hubFetch(`${this.hubUrl}/api${p}`, {
      ...init,
      headers: { 'X-Hub-Token': this.token, ...(init.headers as Record<string, string>) },
    })
    if (!res.ok) throw await hubError(res, 'You no longer have access to this on the DAWLab server. Ask the owner to invite you again.')
    return res
  }

  private async json<T>(p: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await this.request(p, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    })
    return (await res.json()) as T
  }

  getProject = () => this.json<ProjectResponse>(this.base)
  putLog = (log: SharedLog) => this.json<ProjectResponse>(`${this.base}/log`, 'PUT', log)
  missing = (hashes: string[]) => this.json<{ missing: string[] }>(`${this.base}/objects/missing`, 'POST', { hashes })
  putFilemap = (commitId: string, filemap: unknown) => this.json(`${this.base}/commits/${commitId}/filemap`, 'PUT', filemap)
  getFilemap = (commitId: string) => this.json<Array<{ path: string; hash: string }>>(`${this.base}/commits/${commitId}/filemap`)

  /** Sizes of files on the hub; empty when the hub is too old to say. */
  async sizes(hashes: string[]): Promise<Record<string, number | null>> {
    if (!hashes.length) return {}
    try {
      return (await this.json<{ sizes: Record<string, number | null> }>(`${this.base}/objects/sizes`, 'POST', { hashes })).sizes ?? {}
    } catch {
      return {}
    }
  }

  async uploadObject(hash: string, file: string, onBytes: (n: number) => void = () => {}) {
    const size = fs.statSync(file).size
    const counted = fs.createReadStream(file)
    const watch = stallWatchdog()
    counted.on('data', (chunk) => { watch.touch(); onBytes(chunk.length) })
    try {
      await this.request(`${this.base}/objects/${hash}`, {
        method: 'PUT',
        body: Readable.toWeb(counted) as any,
        duplex: 'half',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
        signal: watch.signal,
      })
    } finally {
      watch.done()
      counted.destroy()
    }
  }

  /** Downloads to a temp file, checks the hash, then moves it into CAS. */
  async downloadObject(hash: string, target: string, onBytes: (n: number) => void = () => {}, onSize: (size: number) => void = () => {}) {
    const watch = stallWatchdog()
    const res = await this.request(`${this.base}/objects/${hash}`, { signal: watch.signal })
    const length = Number(res.headers.get('content-length'))
    if (Number.isFinite(length) && length >= 0) onSize(length)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.${process.pid}.download`
    const hasher = crypto.createHash('sha256')
    try {
      await pipeline(
        Readable.fromWeb(res.body as any),
        async function* (source) {
          for await (const chunk of source) {
            watch.touch()
            hasher.update(chunk)
            onBytes(chunk.length)
            yield chunk
          }
        },
        fs.createWriteStream(tmp),
      )
      if (hasher.digest('hex') !== hash) throw new Error(`Downloaded file does not match ${hash}`)
      fs.renameSync(tmp, target)
    } finally {
      watch.done()
      fs.rmSync(tmp, { force: true })
    }
  }
}

// ------------------------------------------------------------- operations

/** Creates the project on the configured hub (first share) and pushes everything. */
export async function shareProject(projectName: string, onProgress: SyncProgress = () => {}): Promise<SyncResult> {
  const existing = getProjectRemote(projectName)
  if (existing) return syncProject(projectName, onProgress)

  const { hubUrl, hubKey } = getHubSettings()
  if (!hubUrl) throw new Error('Connect a DAWLab server first: Settings → DAWLab server.')
  const log = loadLocalProjectLog(projectName)
  if (!log) throw new Error(`Project '${projectName}' not found`)

  onProgress('Creating the project on the hub...')
  const res = await hubFetch(`${hubUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(hubKey ? { 'X-Hub-Key': hubKey } : {}) },
    body: JSON.stringify({ log: toSharedLog(log) }),
  })
  if (!res.ok) throw await hubError(res, 'The DAWLab server did not accept the password. Check it in Settings → DAWLab server.')
  const created = (await res.json()) as CreateProjectResponse
  saveProjectRemote(projectName, {
    hubUrl, token: created.editToken, role: 'edit', editUrl: created.editUrl, listenUrl: created.listenUrl,
  })
  return syncProject(projectName, onProgress)
}

/** Pushes local versions the hub lacks, then pulls versions others added. */
export function syncProject(projectName: string, onProgress: SyncProgress = () => {}): Promise<SyncResult> {
  // Work in flight on the project: a rename waits for it.
  return projectWork(projectName, async () => {
    const remote = getProjectRemote(projectName)
    if (!remote) throw new Error(`'${projectName}' is not shared yet.`)
    const client = new HubClient(remote.hubUrl, remote.token)
    const counts = await syncProjectWith(projectName, client, remote.role ?? 'edit', onProgress)
    const next = { ...remote, lastSync: new Date().toISOString() }
    saveProjectRemote(projectName, next)
    return { ...counts, remote: next }
  })
}

export interface SyncCounts {
  pushed: number
  pulled: number
  uploadedFiles: number
  downloadedFiles: number
}

/**
 * One sync of a local project against one hub project, through `client`.
 * An `edit` role pushes local versions and pulls everyone else's; a `listen`
 * role pulls the version list and previews only.
 */
export async function syncProjectWith(
  projectName: string,
  client: HubClient,
  role: HubRole,
  onProgress: SyncProgress = () => {},
): Promise<SyncCounts> {
  const { casDir, commitsDir } = getProjectStorageDirs(projectName)
  const local = loadLocalProjectLog(projectName)
  if (!local) throw new Error(`Project '${projectName}' not found`)

  if (role === 'listen') {
    const { log: remoteLog } = await client.getProject()
    const pulled = await pullInto(projectName, client, remoteLog, onProgress, { previewsOnly: true })
    return { pushed: 0, pulled: pulled.versions, uploadedFiles: 0, downloadedFiles: pulled.files }
  }

  // ---- push
  const before = await client.getProject()
  const remoteIds = new Set(allCommits(before.log).map((c) => c.commit_id))
  const hidden = privateSnapshotIds(local)
  const toPush = allCommits(local).filter(
    (c) => !remoteIds.has(String(c.commit_id)) && !hidden.has(String(c.commit_id)) && commitExists(projectName, String(c.commit_id), commitsDir),
  )

  const blobFiles = new Map<string, string>()
  const filemaps = new Map<string, unknown>()
  for (const c of toPush) {
    const id = String(c.commit_id)
    const filemap = getCommitFileMap(projectName, id, commitsDir)
    filemaps.set(id, filemap)
    for (const e of filemap) if (e.hash !== 'empty') blobFiles.set(e.hash, getCasPath(e.hash, casDir))
  }
  // Previews may be new on versions the hub already has (attached later).
  for (const c of allCommits(local)) {
    if (!c.preview_file) continue
    const inCas = getCasPath(c.preview_file, casDir)
    const inCommit = path.join(getCommitPath(projectName, String(c.commit_id), commitsDir), c.preview_file)
    const file = fs.existsSync(inCas) ? inCas : inCommit
    if (fs.existsSync(file)) blobFiles.set(c.preview_file, file)
  }

  const { missing } = blobFiles.size ? await client.missing([...blobFiles.keys()]) : { missing: [] }
  for (const hash of missing) {
    if (!fs.existsSync(blobFiles.get(hash)!)) {
      throw new Error(`A file from one of the versions of '${projectName}' is missing on this Mac, so that version can't be shared. Open the project once so DAWLab can find it, then sync again.`)
    }
  }
  const names = fileNames(filemaps.values())
  const up = createTransferTracker('upload', missing.map((h) => ({ size: fs.statSync(blobFiles.get(h)!).size, name: names.get(h) })),
    (p) => onProgress(describeTransfer(p), p))
  for (const [i, hash] of missing.entries()) {
    up.startFile(i)
    await client.uploadObject(hash, blobFiles.get(hash)!, (n) => up.addBytes(n))
  }
  up.flush()
  for (const [id, filemap] of filemaps) await client.putFilemap(id, filemap)

  // Versions whose preview is missing locally can't be pushed with it; drop the pointer for the hub only.
  const shared = toSharedLog(local)
  for (const b of shared.branches) {
    b.commits = b.commits.filter((c) => remoteIds.has(c.commit_id) || filemaps.has(c.commit_id))
    for (const c of b.commits) if (c.preview_file && !blobFiles.has(c.preview_file)) delete c.preview_file
  }
  onProgress('Updating version history...')
  const after = await client.putLog(shared)

  // ---- pull
  const pulled = await pullInto(projectName, client, after.log, onProgress)

  return { pushed: toPush.length, pulled: pulled.versions, uploadedFiles: missing.length, downloadedFiles: pulled.files }
}

/**
 * Opens a project from a collaborator link: registers it locally under
 * `parentFolder/<name>`, downloads every version, and checks out the latest
 * one on main so the DAW project is ready to open.
 */
/**
 * A server address that came with an invite or a link (not typed in Settings)
 * has to be https: over plain http anyone on the network could read and change
 * what is synced. Allowed over http: the server you set up in Settings
 * yourself, and this Mac itself (a hub run locally).
 */
export function safeInvitedHub(hubUrl: string): string {
  const normalized = normalizeHubUrl(hubUrl)
  const url = new URL(normalized)
  const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
  const yours = normalized === normalizeHubUrl(getHubSettings().hubUrl ?? '')
  if (url.protocol !== 'https:' && !local && !yours) {
    throw new Error('This invite points to a server without https, so it isn’t safe to join. Ask for an invite to an https:// server, or enter this server in Settings > DAWLab server if you trust it.')
  }
  return normalized
}

export async function openSharedProject(
  link: string,
  parentFolder: string,
  onProgress: SyncProgress = () => {},
): Promise<{ projectName: string; projectPath: string }> {
  const parsed = parseShareLink(link)
  const hubUrl = safeInvitedHub(parsed.hubUrl)
  const token = parsed.token
  const client = new HubClient(hubUrl, token)
  onProgress('Reading the shared project...')
  const { role, log: remoteLog } = await client.getProject()
  assertSafeLog(remoteLog)
  const registry = loadRegistry()
  const already = Object.entries(registry).find(([name]) => getProjectRemote(name)?.token === token)
  if (already) {
    await syncProject(already[0], onProgress)
    return { projectName: already[0], projectPath: (already[1] as any).path }
  }

  const created = createLocalProject(remoteLog, parentFolder)
  saveProjectRemote(created.projectName, role === 'edit'
    ? { hubUrl, token, role, editUrl: link.trim() }
    : { hubUrl, token, role, editUrl: '', listenUrl: link.trim() })

  await syncProject(created.projectName, onProgress)
  await checkOutLatest(created.projectName, created.projectPath, role, onProgress)
  return created
}

/** Registers an empty local project for a hub project, in `parentFolder/<name>`. */
export function createLocalProject(remoteLog: SharedLog, parentFolder: string): { projectName: string; projectPath: string; projectId: string } {
  assertSafeLog(remoteLog)
  // "hannah (2)" when this Mac already has a "hannah" (or a "Hannah": a Mac's disk doesn't tell them apart).
  const wanted = safeName(remoteLog.name)
  let projectName = wanted
  for (let i = 2; projectNamed(projectName); i++) projectName = numberedName(wanted, i)
  // Never into a folder of that name that already holds files: the copy gets a folder "hannah (2)" instead.
  let folderName = projectName
  for (let i = 2; folderTaken(parentFolder, folderName); i++) folderName = numberedName(projectName, i)
  const projectPath = path.join(parentFolder, folderName)

  const projectId = isCommitId(remoteLog.id) ? remoteLog.id : crypto.randomUUID()
  registerProject(projectId, projectName, projectPath, remoteLog.daw, undefined, remoteLog.description ?? undefined,
    remoteLog.key ?? undefined, remoteLog.bpm ?? undefined, 'shared', undefined, 'home')
  const base = buildProjectLog(projectName, projectPath, { projectID: projectId, daw: remoteLog.daw, privacy_flag: 'shared' })
  base.branches = []
  saveProjectLog(projectName, base)
  return { projectName, projectPath, projectId }
}

/**
 * True when `parent/name` (in any letters' case) can't be a new project's
 * folder: something with files in it, a file, or the folder of a project
 * DAWLab already knows (empty until its first version is laid out).
 */
function folderTaken(parent: string, name: string): boolean {
  const wanted = path.resolve(parent, name).toLowerCase()
  const known = Object.values<any>(loadRegistry()).some((e) => typeof e?.path === 'string' && path.isAbsolute(e.path) && path.resolve(e.path).toLowerCase() === wanted)
  if (known) return true
  let entries: string[]
  try { entries = fs.readdirSync(parent) } catch { return false }
  const lower = name.toLowerCase()
  return entries.some((e) => {
    if (e.toLowerCase() !== lower) return false
    const full = path.join(parent, e)
    try { if (!fs.statSync(full).isDirectory()) return true } catch { return false }
    return folderHasFiles(full)
  })
}

/** After a first download: collaborators get the newest version on main in the project folder. */
export async function checkOutLatest(projectName: string, projectPath: string, role: HubRole, onProgress: SyncProgress = () => {}) {
  const log = loadLocalProjectLog(projectName)
  const main = log.branches.find((b: any) => b.name === 'main') ?? log.branches[0]
  const latest = main?.commits?.[main.commits.length - 1]
  if (latest && role === 'edit') {
    onProgress('Restoring the latest version...')
    log.current_branch = main.name
    saveProjectLog(projectName, log)
    await rollbackProject(projectName, String(latest.commit_id))
  } else {
    fs.mkdirSync(projectPath, { recursive: true })
  }
}

// ---------------------------------------------------------------- helpers

async function pullInto(
  projectName: string,
  client: HubClient,
  remoteLog: SharedLog,
  onProgress: SyncProgress,
  opts: { previewsOnly?: boolean } = {},
) {
  assertSafeLog(remoteLog)
  const { casDir, commitsDir } = getProjectStorageDirs(projectName)
  ensureCasDir(casDir)
  const isNew = (id: string) => !commitExists(projectName, id, commitsDir)
  // Versions kept from a time as a listener have no files. Someone who can now
  // edit gets them filled in, so any of those versions can be opened.
  const isHollow = (id: string) => {
    if (opts.previewsOnly || isNew(id)) return false
    try {
      return getCommitFileMap(projectName, id, commitsDir).length === 0
    } catch {
      return false
    }
  }
  const newCommits = allCommits(remoteLog).filter((c) => isNew(c.commit_id) || isHollow(c.commit_id))
  const reallyNew = newCommits.filter((c) => isNew(c.commit_id)).length

  const need = new Set<string>()
  const filemaps = new Map<string, Array<{ path: string; hash: string }>>()
  for (const c of newCommits) {
    // A listen link can't read filemaps: its versions are kept with no files, just previews.
    const filemap = opts.previewsOnly ? [] : await client.getFilemap(c.commit_id)
    assertSafeFilemap(filemap)
    filemaps.set(c.commit_id, filemap)
    for (const e of filemap) if (e.hash !== 'empty' && !fs.existsSync(getCasPath(e.hash, casDir))) need.add(e.hash)
  }
  for (const c of allCommits(remoteLog)) {
    if (c.preview_file && !fs.existsSync(getCasPath(c.preview_file, casDir))) need.add(c.preview_file)
  }

  const wanted = [...need]
  const sizes = await client.sizes(wanted)
  const names = fileNames(filemaps.values())
  const down = createTransferTracker('download', wanted.map((h) => ({ size: sizes[h] ?? null, name: names.get(h) ?? 'Preview' })),
    (p) => onProgress(describeTransfer(p), p))
  for (const [i, hash] of wanted.entries()) {
    down.startFile(i)
    await client.downloadObject(hash, getCasPath(hash, casDir), (b) => down.addBytes(b), (size) => down.knowSize(size))
  }
  if (wanted.length) down.flush()
  // Filemaps last: a version only appears locally once all its files are here.
  for (const [id, filemap] of filemaps) saveCommit(projectName, id, filemap, commitsDir)

  // Versions the hub moved into a parallel alternative leave the one they were saved on here too.
  const before = loadLocalProjectLog(projectName)
  const moves = placementMoves(before, remoteLog)
  const local = adoptHubPlacement(before, remoteLog)
  if (moves.length) placementListener(projectName, moves)
  // The hub's name for the project is not this Mac's: a rename may still wait here, or the name is taken and numbered.
  saveProjectLog(projectName, { ...mergeLogs(local, remoteLog), name: projectName })
  return { versions: reallyNew, files: need.size }
}

/** A hub answers an unknown key or token with an empty 404 and nothing else, so say what that usually means. */
export async function hubError(res: Response, hiddenMessage: string): Promise<Error> {
  const body: any = await res.json().catch(() => null)
  const message = res.status === 404 && !body ? hiddenMessage : body?.error || `The DAWLab server answered ${res.status} ${res.statusText}.`
  return Object.assign(new Error(message), { status: res.status })
}

/** A readable name for each stored file: the last part of a path it has in some version. */
function fileNames(filemaps: Iterable<unknown>): Map<string, string> {
  const out = new Map<string, string>()
  for (const fm of filemaps) {
    for (const e of (fm as Array<{ path: string; hash: string }>) ?? []) {
      if (e?.hash && e.hash !== 'empty' && !out.has(e.hash)) out.set(e.hash, path.basename(String(e.path)))
    }
  }
  return out
}

function safeName(name: string) {
  const cleaned = String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').replace(/^[.\s]+/, '').trim().slice(0, 80)
  return cleaned || 'Shared project'
}

/**
 * A hub (or anyone holding an edit link) controls the log and filemaps we
 * download. Ids and hashes become local paths, so reject anything that isn't
 * exactly the shape DAWLab writes itself.
 */
function assertSafeLog(log: SharedLog) {
  for (const c of allCommits(log)) {
    if (!isCommitId(c.commit_id)) throw new Error('The hub sent an invalid version id; refusing to sync.')
    if (c.preview_file !== undefined && !isHash(c.preview_file)) throw new Error('The hub sent an invalid preview; refusing to sync.')
  }
}

function assertSafeFilemap(filemap: Array<{ path: string; hash: string }>) {
  if (!Array.isArray(filemap)) throw new Error('The hub sent an invalid file list; refusing to sync.')
  for (const e of filemap) {
    const p = typeof e?.path === 'string' ? e.path : ''
    const unsafe = !p || path.isAbsolute(p) || path.win32.isAbsolute(p) || p.split(/[\\/]/).includes('..')
    if (unsafe || (e.hash !== 'empty' && !isHash(e.hash))) {
      throw new Error(`The hub sent an unsafe file path (${p}); refusing to sync.`)
    }
  }
}
