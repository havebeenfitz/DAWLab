/**
 * Where a shared folder's projects live on this Mac: its root. Projects that
 * arrive from other people are laid out in it, each in a folder named after
 * the project. Roots are this Mac's own business: nothing about them is synced.
 *
 * The root is the folder your projects already live in, so a project someone
 * adds lands next to yours. DAWLab only asks when that can't be told: your
 * projects are in different places, or there are none yet.
 */
import fs from 'fs'
import path from 'path'
import { HOME, VCS_DIR, VOLUMES_DIR } from '../dawvcs/core/constants'
import { loadRegistry } from '../dawvcs/core/registry'

export interface RootSuggestion {
  root: string
  /** The root follows from where your projects are: nothing to ask. */
  sure: boolean
  /**
   * Why it isn't sure: your projects are in different places, there are none
   * yet, the folder they are in can't be a root (your home folder, say), or
   * another shared folder's projects already go there.
   */
  reason?: 'mixed' | 'none' | 'unusable' | 'taken'
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * Why `root` can't be a shared folder's root, or null when it can. `otherRoots`
 * are the roots of the other shared folders on this Mac: one root may not sit
 * inside another, so no project is in two shared folders' roots at once.
 */
export function rootProblem(root: string, otherRoots: string[] = []): string | null {
  if (!root || !path.isAbsolute(root)) return 'Pick a folder.'
  const resolved = path.resolve(root)
  const home = path.resolve(HOME)
  const volumes = path.resolve(VOLUMES_DIR)
  if (resolved === path.parse(resolved).root || resolved === home || resolved === volumes) {
    return 'That’s a whole disk or your home folder. Pick a folder inside it.'
  }
  const vcs = path.resolve(VCS_DIR)
  if (resolved === vcs || inside(resolved, vcs)) return 'That folder holds DAWLab’s own data.'
  for (const hidden of ['Library', 'Applications']) {
    const dir = path.join(home, hidden)
    if (resolved === dir || inside(resolved, dir)) return `That folder is inside ${hidden}, which macOS keeps for itself.`
  }
  for (const [name, entry] of Object.entries<any>(loadRegistry())) {
    const p = entry?.path
    if (!p || p === 'NA' || p === '/') continue
    const project = path.resolve(p)
    if (resolved === project || inside(resolved, project)) return `That folder is inside the project “${name}”.`
  }
  for (const other of otherRoots) {
    const o = path.resolve(other)
    if (resolved.toLowerCase() === o.toLowerCase()) return 'Another shared folder already puts its projects in that folder.'
    if (inside(resolved, o)) return 'That folder is inside the folder of another shared folder.'
    if (inside(o, resolved)) return 'That folder holds the folder of another shared folder.'
  }
  return null
}

/** A caution about `root` that doesn't stop it: macOS may move files in Desktop and Documents to iCloud. */
export function rootWarning(root: string): string | null {
  const resolved = path.resolve(root)
  for (const synced of ['Desktop', 'Documents']) {
    const dir = path.join(path.resolve(HOME), synced)
    if (resolved === dir || inside(resolved, dir)) {
      return `If iCloud Drive keeps ${synced} on this Mac, macOS can move Logic’s files to iCloud to save space, and a project then can’t open offline. A folder outside ${synced} and Desktop, like Music, is safer.`
    }
  }
  return null
}

/**
 * The root for projects at `projectPaths` (your own project folders): the
 * folder they are in. With projects in different places, the one most of them
 * are in, but not sure. With none, or a folder that can't be a root, `fallback`.
 */
export function suggestRoot(projectPaths: string[], fallback: string, otherRoots: string[] = []): RootSuggestion {
  const counts = new Map<string, number>()
  for (const p of projectPaths) {
    if (!p || p === 'NA' || p === '/' || !path.isAbsolute(p)) continue
    const parent = path.dirname(path.resolve(p))
    counts.set(parent, (counts.get(parent) ?? 0) + 1)
  }
  if (!counts.size) return { root: fallback, sure: false, reason: 'none' }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  if (rootProblem(top[0], otherRoots)) {
    const taken = otherRoots.some((o) => path.resolve(o).toLowerCase() === top[0].toLowerCase())
    return { root: fallback, sure: false, reason: counts.size > 1 ? 'mixed' : taken ? 'taken' : 'unusable' }
  }
  return counts.size === 1 ? { root: top[0], sure: true } : { root: top[0], sure: false, reason: 'mixed' }
}

/** `base`, or `base (2)`, `base (3)`... when another shared folder already uses it as its root. */
export function freeRoot(base: string, otherRoots: string[]): string {
  const taken = new Set(otherRoots.map((r) => path.resolve(r).toLowerCase()))
  let candidate = base
  for (let i = 2; taken.has(path.resolve(candidate).toLowerCase()); i++) candidate = `${base} (${i})`
  return candidate
}

/** True when `dir` holds anything but DAWLab's storage folder and Finder's .DS_Store. */
export function folderHasFiles(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((n) => n !== '.dawlabproject' && n !== '.DS_Store')
  } catch {
    return false
  }
}
