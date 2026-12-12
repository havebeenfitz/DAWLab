/**
 * "I'm working on this" flags of shared projects, as this Mac last heard them.
 *
 * Nothing here asks the hub on its own. The state arrives with what DAWLab
 * fetches anyway (GET /api/space during a sync or after a reconnect), with the
 * answer to setting or clearing your own flag, and with the hub's event when
 * someone else sets or clears theirs: that event carries the change, so it
 * costs one small message and no fetch. Each folder's `rev` only goes up, so
 * an older answer arriving late never overwrites a newer one.
 *
 * Kept in its own file: a long sync writing spaces.json can't drop a flag
 * that arrived while it ran.
 */
import fs from 'fs'
import path from 'path'
import { getUserDir } from '../dawvcs/core/constants'
import { writeJsonSync } from '../dawvcs/core/fs-utils'
import { cleanWorkingClaim, cleanWorkingState, type HubEvent, type WorkingClaim, type WorkingState } from '../../shared/hub-protocol'

/** A folder whose hub doesn't know about flags (older than 1.12) has `supported: false`. */
type FolderWorking = (WorkingState & { supported: true }) | { supported: false }

const file = () => path.join(getUserDir(), 'working.json')

function readAll(): Record<string, FolderWorking> {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, FolderWorking>
  } catch {
    return {}
  }
}

const listeners = new Set<() => void>()

/** Called whenever a flag on this Mac's list changed. */
export function onWorkingChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function write(folderId: string, next: FolderWorking | null) {
  const { [folderId]: _old, ...rest } = readAll()
  writeJsonSync(file(), next ? { ...rest, [folderId]: next } : rest)
  for (const listener of listeners) {
    try {
      listener()
    } catch (err) {
      console.warn('[working] Listener failed:', (err as Error)?.message ?? err)
    }
  }
}

const same = (a: FolderWorking | undefined, b: FolderWorking) => JSON.stringify(a) === JSON.stringify(b)

/** The flags of one folder. */
export function folderWorking(folderId: string): FolderWorking | null {
  return readAll()[folderId] ?? null
}

/**
 * The whole state of a folder, from a GET /api/space or a set/clear answer.
 * `undefined` (the field is missing) means the hub is too old for flags.
 */
export function applyWorkingState(folderId: string, value: unknown) {
  const current = readAll()[folderId]
  if (value === undefined) {
    if (!same(current, { supported: false })) write(folderId, { supported: false })
    return
  }
  const state = cleanWorkingState(value)
  if (!state) return
  if (current?.supported && current.rev > state.rev) return
  const next: FolderWorking = { supported: true, ...state }
  if (!same(current, next)) write(folderId, next)
}

/** A working event from the hub: applied as it is, no fetch. */
export function applyWorkingEvent(folderId: string, event: HubEvent) {
  if (event.kind !== 'working' || !event.projectId || !Number.isSafeInteger(event.rev)) return
  const current = readAll()[folderId]
  const rev = event.rev as number
  if (current?.supported && current.rev >= rev) return
  const claims = { ...(current?.supported ? current.claims : {}) }
  const claim: WorkingClaim | null = event.working ? cleanWorkingClaim(event.working) : null
  if (claim) claims[event.projectId] = claim
  else delete claims[event.projectId]
  write(folderId, { supported: true, rev, claims })
}

/** The folder was forgotten on this Mac. */
export function forgetWorking(folderId: string) {
  if (readAll()[folderId]) write(folderId, null)
}
