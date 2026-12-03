/**
 * Project renames, and the DAW files that follow them.
 *
 * Renaming a project renames its DAW file too ("snow.logicx" becomes
 * "hannah.logicx"), but versions saved before keep the old file name. Every
 * place that compares a version with the project folder, or lays a version out
 * into it, reads the version's files through `aliasFileMap`, so the renamed
 * file is the same file: nothing looks changed, and restoring an old version
 * lays out "hannah.logicx" again. Versions themselves are never rewritten.
 *
 * The renames travel with the project's log, so every Mac (and anyone who joins
 * later) maps the same names. Dependency-free: used by the app, the desktop
 * main process, the hub and tests.
 */

export interface ProjectRename {
  from: string
  to: string
  /** When it happened (ISO). Renames apply in this order. */
  at: string
}

/** The project files (or packages) of the DAWs DAWLab knows, by extension. They carry the project's name. */
export const DAW_FILE_EXTENSIONS = ['.logicx', '.als', '.flp', '.rpp', '.ptx']

const extOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot) : ''
}

/** True for a top-level entry name that is a DAW project file or package. */
export const isDawFileName = (name: string) => DAW_FILE_EXTENSIONS.includes(extOf(name).toLowerCase())

/**
 * Why `name` can't be a project name, or null when it can. A project's name is
 * also the name of its folder and DAW file, so it must work as a file name on
 * macOS and Windows, and never as a path.
 */
export function projectNameProblem(name: string): string | null {
  if (!name) return 'Type a name for the project.'
  if (name.length > 120) return 'That name is too long.'
  if (/[\\/:*?"<>|\p{Cc}]/u.test(name)) return 'A project name can’t contain / \\ : * ? " < > |'
  if (name.startsWith('.')) return 'A project name can’t start with a dot.'
  return null
}

/**
 * Why the hub won't take `name` for a project added to it, or null. The name is
 * kept as the app sent it (each Mac makes its own folder name from it), but
 * never with control characters, and never longer than a project name can be:
 * cleaning it instead would rename the sender's own project at its next sync.
 */
export function addedProjectNameProblem(name: unknown): string | null {
  const text = String(name ?? '')
  if (!text) return 'Project name is required'
  if (/\p{Cc}/u.test(text)) return 'This project’s name has characters that can’t be shared (like a line break). Rename it, then share it.'
  if (text.length > 120) return 'This project’s name is too long to share. Rename it to 120 characters or fewer, then share it.'
  return null
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

const key = (r: ProjectRename) => `${r.at}\u0000${r.from}\u0000${r.to}`

/**
 * Only well-formed renames, oldest first, each once. A log comes from another
 * Mac or the hub, so nothing in it is trusted: a name that isn't a valid
 * project name (it could point outside the project folder) is dropped.
 */
export function cleanRenames(value: unknown): ProjectRename[] {
  if (!Array.isArray(value)) return []
  const seen = new Map<string, ProjectRename>()
  for (const r of value) {
    if (!r || typeof r !== 'object') continue
    const { from, to, at } = r as Record<string, unknown>
    if (typeof from !== 'string' || typeof to !== 'string' || typeof at !== 'string') continue
    if (projectNameProblem(from) || projectNameProblem(to) || !ISO_TIME.test(at)) continue
    const clean = { from: from.normalize('NFC'), to: to.normalize('NFC'), at }
    if (clean.from === clean.to) continue
    seen.set(key(clean), clean)
  }
  return [...seen.values()].sort((a, b) => a.at.localeCompare(b.at) || a.from.localeCompare(b.from))
}

/** Both lists together: nothing is dropped, so a sync can't lose a rename. */
export const mergeRenames = (a: unknown, b: unknown): ProjectRename[] =>
  cleanRenames([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])

/**
 * A new rename to add to `renames`. Its time is always after the last one's,
 * whatever the clocks of the Macs and the hub say, because renames apply in
 * time order.
 */
export function nextRename(renames: unknown, from: string, to: string, now = new Date()): ProjectRename {
  const last = cleanRenames(renames).at(-1)
  const after = last ? new Date(Date.parse(last.at) + 1) : now
  return { from, to, at: (after > now ? after : now).toISOString() }
}

/** How a Mac names its copy of a project when another project there has the name: "hannah (2)". */
export const numberedName = (name: string, n: number) => (n < 2 ? name : `${name} (${n})`)

const isNamedAfter = (localName: string, name: string) =>
  localName === name || (localName.startsWith(`${name} (`) && /^ \(\d+\)$/.test(localName.slice(name.length)))

/**
 * The renames a copy called `localName` has taken: up to the last one that gave
 * it its name (or that name numbered). A copy still waiting to follow a rename
 * (its DAW had it open) carries the name that rename took away, and keeps its
 * DAW file's old name until it follows, so nothing looks changed meanwhile.
 */
export function followedRenames(renames: ProjectRename[], localName: string): ProjectRename[] {
  const local = localName.normalize('NFC')
  for (let i = renames.length - 1; i >= 0; i--) {
    if (renames[i].from === local) continue // renamed away from this copy's name: not followed yet
    if (isNamedAfter(local, renames[i].to)) return renames.slice(0, i + 1)
  }
  return []
}

/** The name a DAW file called `name` has after every rename ("snow.logicx" -> "hannah.logicx"). */
export function renamedDawFile(name: string, renames: ProjectRename[]): string {
  if (!renames.length || !isDawFileName(name)) return name
  const ext = extOf(name)
  const original = name.slice(0, name.length - ext.length)
  let base = original.normalize('NFC')
  for (const r of renames) if (base === r.from && !projectNameProblem(r.to)) base = r.to
  // Untouched names come back exactly as they were (a disk may spell accents its own way).
  return base === original.normalize('NFC') ? name : base + ext
}

/**
 * A version's files as they are called in the project folder today: a DAW file
 * at the top named after a former project name takes the current one. A name
 * the version already uses for another file is never taken over.
 */
export function aliasFileMap<T extends { path: string }>(entries: T[], renames: ProjectRename[]): T[] {
  if (!renames.length) return entries
  const tops = new Set(entries.map((e) => e.path.split('/')[0]))
  const mapped = new Map<string, string>()
  for (const top of tops) {
    const next = renamedDawFile(top, renames)
    if (next !== top && !tops.has(next)) mapped.set(top, next)
  }
  if (!mapped.size) return entries
  return entries.map((e) => {
    const slash = e.path.indexOf('/')
    const top = slash === -1 ? e.path : e.path.slice(0, slash)
    const next = mapped.get(top)
    return next ? { ...e, path: next + (slash === -1 ? '' : e.path.slice(slash)) } : e
  })
}
