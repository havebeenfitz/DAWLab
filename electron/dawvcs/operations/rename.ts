/**
 * Renaming a project: its name in DAWLab, its folder on disk, and the DAW file
 * named after it. Every place that stores the project by name follows: the
 * registry, the log file, the versions folder. The log records the rename, so
 * versions saved before still match the renamed DAW file (shared/renames.ts).
 *
 * Also finds projects whose folder was renamed or moved outside DAWLab, so a
 * sync never lays a project out again into the folder it no longer has.
 */
import fs from 'fs'
import path from 'path'
import { HOME, VCS_DIR, VOLUMES_DIR } from '../core/constants'
import { loadRegistry, saveRegistry } from '../core/registry'
import { loadLocalProjectLog, saveProjectLog, moveProjectLog, strandedLogName } from '../core/log'
import { resolveStorageDirs, getProjectStorageDirs, type StorageMode } from '../core/storage-location'
import { getWorkingFileMap, projectRenames } from '../core/working-files'
import { getCommitFileMap } from '../core/commits'
import { cleanRenames, isDawFileName, mergeRenames, nextRename, projectNameProblem, renamedDawFile, type ProjectRename } from '../../../shared/renames'

/** The other project on this Mac called `name`, ignoring case as a Mac's disk does; null when there is none. */
export function projectNamed(name: string, except?: string): string | null {
  const lower = name.toLowerCase()
  return Object.keys(loadRegistry()).find((n) => n !== except && n.toLowerCase() === lower) ?? null
}

/** A name that works as a folder name on macOS and Windows; throws with a reason otherwise. */
export function checkProjectName(raw: unknown): string {
  const name = String(raw ?? '').trim().normalize('NFC')
  const problem = projectNameProblem(name)
  if (problem) throw new Error(problem)
  return name
}

/**
 * What happens to the project's folder on disk:
 * - `keep`: it stays as it is.
 * - `if-named-after`: it takes the new name when it carries the old one. A
 *   folder you named otherwise is your choice and stays.
 * - `follow`: it always takes the project's name. For copies DAWLab laid out
 *   itself (a shared project downloaded to this Mac).
 */
export type FolderRename = 'keep' | 'if-named-after' | 'follow'

export interface RenameResult {
  name: string
  path: string
  /** The folder on disk was renamed too. */
  folderRenamed: boolean
  /** Why the folder kept its name when it should have followed (`follow` only). */
  folderKept?: string
}

const usable = (p: string | null | undefined): p is string => !!p && p !== 'NA' && p !== '/' && fs.existsSync(p)

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** The folders macOS keeps in a home folder: never a project's own, whatever was picked. */
const MAC_HOME_FOLDERS = new Set(['Applications', 'Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', 'Public'])

/** True when the folder is on a drive that isn't connected (a Mac lists connected drives in /Volumes). */
export function folderOffline(folder: string): boolean {
  const volumes = path.resolve(VOLUMES_DIR)
  const resolved = path.resolve(folder)
  if (!inside(resolved, volumes)) return false
  return !fs.existsSync(path.join(volumes, path.relative(volumes, resolved).split(path.sep)[0]))
}

/**
 * Why `folder` must not be renamed to `newName`, or null when it is safe: the
 * name is taken next to it, or it isn't a project's own folder (a disk, your
 * home folder or one macOS keeps in it such as Music, a folder holding DAWLab's data
 * or another project, or a folder inside another project).
 */
export function folderRenameBlocker(folder: string, newName: string, projectName: string): string | null {
  const resolved = path.resolve(folder)
  const parent = path.dirname(resolved)
  const target = path.join(parent, newName)
  if (target !== resolved && fs.existsSync(target) && !sameFile(target, resolved)) {
    return `there is already a folder named “${newName}” next to it`
  }
  const home = path.resolve(HOME)
  const root = path.parse(resolved).root
  const macFolder = parent === home && MAC_HOME_FOLDERS.has(path.basename(resolved))
  if (resolved === root || parent === root || resolved === home || macFolder || parent === path.resolve(VOLUMES_DIR)) {
    return 'it isn’t a project folder of its own'
  }
  const vcs = path.resolve(VCS_DIR)
  if (resolved === vcs || inside(vcs, resolved) || inside(resolved, vcs)) return 'it holds DAWLab’s own data'
  for (const [name, entry] of Object.entries<any>(loadRegistry())) {
    if (name === projectName || !entry?.path || entry.path === 'NA' || entry.path === '/') continue
    const other = path.resolve(entry.path)
    if (other === resolved || inside(other, resolved)) return `it also holds the project “${name}”`
    if (inside(resolved, other)) return `it is inside the project “${name}”`
  }
  return null
}

/**
 * Renames a project, and its folder as `opts.folder` says. All or nothing:
 * when a step fails, everything done so far is put back and it throws.
 * With `follow` an unsafe folder rename doesn't fail the rename: the project
 * takes the new name and the folder stays, with the reason in `folderKept`.
 * `opts.record` is added to the log's renames (a shared project's come from
 * the hub instead). The DAW file follows with `applyDawFileRenames`.
 */
export function renameProject(
  oldName: string, rawNewName: string, opts: { folder: FolderRename; record?: ProjectRename | null },
): RenameResult {
  const newName = checkProjectName(rawNewName)
  const registry = loadRegistry()
  const entry = registry[oldName]
  if (!entry) throw new Error(`Project '${oldName}' not found`)
  const oldPath: string = entry.path
  const hasFolder = usable(oldPath)
  // On a drive that isn't connected, its folder (and versions kept in it) can't follow now.
  if (!hasFolder && oldPath && oldPath !== 'NA' && folderOffline(oldPath)) {
    throw new Error(`“${oldName}” is on a drive that isn’t connected. Connect it, then rename.`)
  }
  const oldFolderName = hasFolder ? path.basename(oldPath) : ''
  const wantsFolder = hasFolder && oldFolderName !== newName && (
    opts.folder === 'follow' || (opts.folder === 'if-named-after' && oldFolderName === oldName))
  if (newName === oldName && !wantsFolder) return { name: oldName, path: oldPath, folderRenamed: false }
  const other = newName === oldName ? null : projectNamed(newName, oldName)
  if (other) throw new Error(`There is already a project named “${other}”.`)

  const log = loadLocalProjectLog(oldName)
  if (!log) throw new Error(`Project '${oldName}' has no history on this Mac.`)

  let folderKept: string | undefined
  let renameFolder = wantsFolder
  if (wantsFolder) {
    const blocker = folderRenameBlocker(oldPath, newName, oldName)
    if (blocker && opts.folder === 'follow') {
      folderKept = blocker
      renameFolder = false
      if (newName === oldName) return { name: oldName, path: oldPath, folderRenamed: false, folderKept }
    } else if (blocker) {
      throw new Error(`The folder can’t be renamed: ${blocker}.`)
    }
  }

  const undo: Array<() => void> = []
  try {
    // 1. The folder.
    let newPath = oldPath
    if (renameFolder) {
      const target = path.join(path.dirname(oldPath), newName)
      fs.renameSync(oldPath, target)
      undo.push(() => fs.renameSync(target, oldPath))
      newPath = target
    }

    // 2. The log. It moves before the registry changes, so a rename cut short can be
    //    finished later from where the log is (finishInterruptedRenames).
    if (oldName !== newName) {
      const renames = opts.record ? mergeRenames(log.renames, [opts.record]) : cleanRenames(log.renames)
      undo.push(() => moveProjectLog(newName, oldName, log))
      moveProjectLog(oldName, newName, { ...log, name: newName, ...(renames.length ? { renames } : {}) })
    }

    // 3. The versions folder (it moved with the project folder when versions live next to it).
    const mode: StorageMode = entry.storage_mode === 'project' ? 'project' : 'home'
    const { commitsDir } = resolveStorageDirs(mode, newPath)
    const fromDir = path.join(commitsDir, oldName)
    const toDir = path.join(commitsDir, newName)
    if (oldName !== newName && fs.existsSync(fromDir)) {
      if (fs.existsSync(toDir) && !sameFile(toDir, fromDir)) throw new Error(`Versions for “${newName}” already exist on this Mac.`)
      fs.renameSync(fromDir, toDir)
      undo.push(() => fs.renameSync(toDir, fromDir))
    }

    // 4. The registry.
    const next = { ...loadRegistry() }
    delete next[oldName]
    next[newName] = { ...entry, name: newName, path: newPath }
    saveRegistry(next)
    return { name: newName, path: newPath, folderRenamed: renameFolder, ...(folderKept ? { folderKept } : {}) }
  } catch (err) {
    for (const step of undo.reverse()) {
      try { step() } catch { /* leave the rest where it is */ }
    }
    throw err
  }
}

/**
 * Finishes renames that were cut short (DAWLab was killed between two steps):
 * the log already carries the new name, the registry not yet. Returns what
 * was finished.
 */
export function finishInterruptedRenames(names?: string[]): Array<{ from: string; to: string }> {
  const finished: Array<{ from: string; to: string }> = []
  for (const [name, entry] of Object.entries<any>(loadRegistry())) {
    if (names && !names.includes(name)) continue
    const to = strandedLogName(name, entry?.project_id)
    if (!to) continue
    try {
      finished.push({ from: name, to: renameProject(name, to, { folder: 'keep' }).name })
    } catch (err) {
      console.warn(`[rename] Couldn't finish renaming ${name} to ${to}:`, err)
    }
  }
  return finished
}

/**
 * Marks a project's folder as the user's own: one they shared the project
 * from or pointed DAWLab at, not one DAWLab laid out. Its name is theirs.
 */
export function setOwnFolder(projectName: string, own: boolean) {
  const registry = loadRegistry()
  const entry = registry[projectName]
  if (!entry || !!entry.own_folder === own) return
  saveRegistry({ ...registry, [projectName]: { ...entry, own_folder: own } })
}

export const isOwnFolder = (projectName: string): boolean => !!loadRegistry()[projectName]?.own_folder

/** A rename the hub recorded (or this Mac, for a project that isn't shared), added to the log. */
export function recordRename(projectName: string, rename: ProjectRename) {
  const log = loadLocalProjectLog(projectName)
  if (!log) return
  const renames = mergeRenames(log.renames, [rename])
  if (renames.length !== cleanRenames(log.renames).length) saveProjectLog(projectName, { ...log, renames })
}

/**
 * A rename an older DAWLab made without noting it (before renames were
 * recorded), worked out only from names this Mac itself had for the project:
 * its name here, or its folder's name when DAWLab laid that folder out. It
 * counts only when the DAW file at the top of the project folder still carries
 * that name, nothing there carries the new one yet, and the log's renames
 * don't already take the file there. Returns the rename to record, or null.
 */
export function unrecordedRename(projectName: string, formerNames: string[], newName: string): ProjectRename | null {
  const root = loadRegistry()[projectName]?.path
  if (!usable(root)) return null
  const log = loadLocalProjectLog(projectName)
  if (!log) return null
  let entries: string[]
  try { entries = fs.readdirSync(root) } catch { return null }
  const bases = new Set(entries.filter(isDawFileName).map((n) => n.slice(0, n.lastIndexOf('.')).normalize('NFC')))
  const target = newName.normalize('NFC')
  if (projectNameProblem(target) || bases.has(target)) return null
  const renames = cleanRenames(log.renames)
  for (const raw of formerNames) {
    const named = raw.normalize('NFC')
    // A copy numbered on this Mac ("snow (2)") still has the DAW file of the name it was given ("snow").
    for (const former of [named, named.replace(/ \(\d+\)$/, '')]) {
      if (former === target || projectNameProblem(former) || !bases.has(former)) continue
      const probe = `${former}.logicx`
      if (renamedDawFile(probe, renames) === `${target}.logicx`) return null
      return nextRename(renames, former, target)
    }
  }
  return null
}

/** What renameSeenInVersions last looked at, per project folder. */
const versionsLookedAt = new Map<string, string>()

/**
 * A rename an older DAWLab made without noting it, seen in the versions: one
 * version has the DAW file `snow.logicx` at the top of the project, the version
 * saved on top of it has the same files but `hannah.logicx`, named after the
 * project today (the Mac that renamed it saved after the rename). It counts
 * only when the project folder here still has `snow.logicx` and no
 * `hannah.logicx`, and the log's renames don't already take the file there.
 * Returns the rename to record, or null.
 */
export function renameSeenInVersions(projectName: string): ProjectRename | null {
  const root = loadRegistry()[projectName]?.path
  if (!usable(root)) return null
  const log = loadLocalProjectLog(projectName)
  if (!log) return null
  // A copy numbered on this Mac ("hannah (2)") has the DAW file of the project's name ("hannah").
  const target = String(log.name ?? projectName).normalize('NFC').replace(/ \(\d+\)$/, '')
  if (projectNameProblem(target)) return null
  let entries: string[]
  try { entries = fs.readdirSync(root) } catch { return null }
  const here = new Set(entries.filter(isDawFileName).map((n) => n.normalize('NFC')))
  const baseOf = (n: string) => n.slice(0, n.lastIndexOf('.'))
  const extOf = (n: string) => n.slice(n.lastIndexOf('.')).toLowerCase()
  if (!here.size || [...here].some((n) => baseOf(n) === target)) return null
  const renames = cleanRenames(log.renames)
  const commits = (Array.isArray(log.branches) ? log.branches : []).flatMap((b: any) => Array.isArray(b?.commits) ? b.commits : [])
  // Looked at already with these versions, files and renames: nothing new to see (it runs at every sync).
  const seen = JSON.stringify([target, commits.length, [...here].sort(), renames.length])
  if (versionsLookedAt.get(root) === seen) return null
  versionsLookedAt.set(root, seen)
  const { commitsDir } = getProjectStorageDirs(projectName)
  const tops = new Map<string, Set<string> | null>()
  const topOf = (id: string) => {
    if (!tops.has(id)) {
      try {
        const files = getCommitFileMap(projectName, id, commitsDir).map((e) => e.path.split('/')[0].normalize('NFC'))
        tops.set(id, new Set(files.filter(isDawFileName)))
      } catch {
        tops.set(id, null)
      }
    }
    return tops.get(id)!
  }
  for (const c of commits) {
    if (!c?.parent || !c?.commit_id) continue
    const after = topOf(String(c.commit_id))
    const before = after && topOf(String(c.parent))
    if (!after || !before) continue
    const gone = [...before].filter((n) => !after.has(n))
    const came = [...after].filter((n) => !before.has(n))
    if (gone.length !== 1 || came.length !== 1) continue
    const [from, to] = [gone[0], came[0]]
    const former = baseOf(from)
    if (baseOf(to) !== target || extOf(from) !== extOf(to) || !here.has(from) || projectNameProblem(former)) continue
    if (renamedDawFile(from, renames) === to) return null
    return nextRename(renames, former, target)
  }
  return null
}

/** DAW files at the top of the project folder still named after a former project name, and their new names. */
export function dawFileRenamePlan(projectName: string): Array<{ from: string; to: string }> {
  const renames = projectRenames(projectName)
  const root = loadRegistry()[projectName]?.path
  if (!renames.length || !usable(root)) return []
  let entries: string[]
  try { entries = fs.readdirSync(root) } catch { return [] }
  const present = new Set(entries)
  const plan: Array<{ from: string; to: string }> = []
  for (const name of entries) {
    if (!isDawFileName(name)) continue
    const to = renamedDawFile(name, renames)
    if (path.basename(to) !== to) continue // a name, never a path
    // Never over another file: two copies of the song are yours to sort out.
    const target = path.join(root, to)
    if (to !== name && !present.has(to) && !(fs.existsSync(target) && !sameFile(target, path.join(root, name)))) {
      plan.push({ from: name, to })
      present.add(to)
    }
  }
  return plan
}

/**
 * Gives the DAW files at the top of the project folder the project's current
 * name, as the log's renames say. Callers make sure the DAW doesn't have the
 * project open. Returns what was renamed, and what couldn't be and why.
 */
export function applyDawFileRenames(projectName: string): { done: Array<{ from: string; to: string }>; failed: string[] } {
  const plan = dawFileRenamePlan(projectName)
  const done: Array<{ from: string; to: string }> = []
  const failed: string[] = []
  if (!plan.length) return { done, failed }
  const root = loadRegistry()[projectName].path as string
  for (const step of plan) {
    try {
      fs.renameSync(path.join(root, step.from), path.join(root, step.to))
      done.push(step)
    } catch (err) {
      failed.push(`Couldn’t rename ${step.from} to ${step.to}: ${(err as Error)?.message ?? err}`)
    }
  }
  const log = loadLocalProjectLog(projectName)
  if (!log || !done.length) return { done, failed }
  const primary = done.find((d) => d.from === log.primaryFile)
  // A file set aside as "not the project" stays set aside under its new name. The old name
  // stays listed too: a Mac that hasn't renamed its file yet reads the same list.
  const ignored: string[] = log.ignoredFiles ?? []
  const alsoIgnored = done.filter((d) => ignored.includes(d.from) && !ignored.includes(d.to)).map((d) => d.to)
  if (primary || alsoIgnored.length) {
    saveProjectLog(projectName, {
      ...log,
      ...(primary ? { primaryFile: primary.to } : {}),
      ...(alsoIgnored.length ? { ignoredFiles: [...ignored, ...alsoIgnored] } : {}),
    })
  }
  return { done, failed }
}

function sameFile(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a), sb = fs.statSync(b)
    return sa.ino === sb.ino && sa.dev === sb.dev // a case-only rename on a case-insensitive disk
  } catch {
    return false
  }
}

/**
 * A folder's identity on its disk: it stays the same when the folder is renamed
 * or moved on that disk. Only ever compared between folders next to each other,
 * so the disk's own number (which can change when a drive is plugged in again)
 * is left out.
 */
export function folderIdentity(dir: string): string | null {
  try {
    const st = fs.statSync(dir, { bigint: true })
    return st.isDirectory() ? st.ino.toString() : null
  } catch {
    return null
  }
}

/** Notes each project's folder identity, so a rename in Finder is recognised for sure later. */
export function rememberFolderIdentities(names?: string[]) {
  const registry = loadRegistry()
  let changed = false
  for (const [name, entry] of Object.entries<any>(registry)) {
    if (names && !names.includes(name)) continue
    const id = usable(entry?.path) ? folderIdentity(entry.path) : null
    if (id && entry.folder_id !== id) {
      registry[name] = { ...entry, folder_id: id }
      changed = true
    }
  }
  if (changed) saveRegistry(registry)
}

/**
 * Projects whose folder is gone from where DAWLab expects it, found again in
 * the same parent folder: first by the folder's identity on disk (a rename in
 * Finder keeps it), then by their own versions folder (`.dawlabproject`), or
 * by the files of their newest version.
 * Returns each one's new folder; nothing is changed.
 */
export function findMovedProjects(names?: string[]): Array<{ name: string; from: string; to: string }> {
  const registry = loadRegistry()
  const taken = new Set(Object.values<any>(registry).map((p) => p?.path).filter(Boolean))
  const found: Array<{ name: string; from: string; to: string }> = []
  for (const [name, entry] of Object.entries<any>(registry)) {
    if (names && !names.includes(name)) continue
    const from: string = entry?.path
    if (!from || from === 'NA' || from === '/' || fs.existsSync(from)) continue
    const parent = path.dirname(from)
    let siblings: string[]
    try { siblings = fs.readdirSync(parent) } catch { continue }
    const candidates = siblings.map((s) => path.join(parent, s)).filter((dir) => !taken.has(dir) && isDir(dir))
    const same = entry.folder_id ? candidates.find((dir) => folderIdentity(dir) === entry.folder_id) : undefined
    if (same) {
      found.push({ name, from, to: same })
      taken.add(same)
      continue
    }
    // Versions kept next to the project travel with the folder; otherwise the files of its newest version tell.
    const files = entry.storage_mode === 'project' ? null : latestFiles(name)
    const matches = candidates.filter((dir) => (files
      ? looksLike(dir, files)
      : fs.existsSync(path.join(dir, '.dawlabproject', 'commits', name))))
    // Only a single, unambiguous match: two copies are the user's call.
    if (matches.length === 1) {
      found.push({ name, from, to: matches[0] })
      taken.add(matches[0])
    }
  }
  return found
}

const isDir = (p: string) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

/** Paths of the project's newest version (the one last laid out, else the newest saved). */
function latestFiles(name: string): string[] | null {
  const log = loadLocalProjectLog(name)
  const commits = (log?.branches ?? []).flatMap((b: any) => b.commits ?? [])
  if (!commits.length) return null
  const byTime = (a: any, b: any) => String(a.timestamp).localeCompare(String(b.timestamp))
  const id = String(log.lastCheckout?.commitId ?? [...commits].sort(byTime).pop().commit_id)
  try {
    const { commitsDir } = getProjectStorageDirs(name)
    return getWorkingFileMap(name, id, commitsDir).map((f) => f.path)
  } catch {
    return null
  }
}

/**
 * Most of the version's files are in `dir`. A DAW file or package at the top
 * may carry a new name (renamed with the folder), so it matches by extension.
 */
function looksLike(dir: string, files: string[]): boolean {
  const top = (() => { try { return fs.readdirSync(dir) } catch { return [] } })()
  const exists = (rel: string) => {
    const [first, ...rest] = rel.split('/')
    if (!isDawFileName(first)) return fs.existsSync(path.join(dir, rel))
    const ext = path.extname(first).toLowerCase()
    return top.some((t) => path.extname(t).toLowerCase() === ext && fs.existsSync(path.join(dir, t, ...rest)))
  }
  const sample = files.slice(0, 400)
  const hits = sample.filter(exists).length
  return sample.length > 0 && hits / sample.length >= 0.8
}

/** Points a project at its new folder. */
export function relinkProject(name: string, to: string) {
  const registry = loadRegistry()
  const entry = registry[name]
  if (!entry) return
  const id = folderIdentity(to)
  saveRegistry({ ...registry, [name]: { ...entry, path: to, ...(id ? { folder_id: id } : {}) } })
  if (entry.storage_mode === 'project') settleVersionsFolder(name, to)
}

/**
 * Versions kept next to the project sit in a folder named after it. A project
 * renamed while its folder was out of reach finds them under its old name:
 * they take the project's name now.
 */
function settleVersionsFolder(name: string, projectPath: string) {
  const { commitsDir } = resolveStorageDirs('project', projectPath)
  try {
    const kept = fs.readdirSync(commitsDir).filter((d) => isDir(path.join(commitsDir, d)))
    if (kept.length !== 1 || kept[0] === name) return
    // Only when they are this project's versions: another project's are never taken over.
    const log = loadLocalProjectLog(name)
    const mine = new Set<string>((log?.branches ?? []).flatMap((b: any) => b.commits ?? []).map((c: any) => String(c.commit_id)))
    if (fs.readdirSync(path.join(commitsDir, kept[0])).some((id) => mine.has(id))) {
      fs.renameSync(path.join(commitsDir, kept[0]), path.join(commitsDir, name))
    }
  } catch {
    /* no versions there (yet) */
  }
}
