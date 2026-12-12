// @vitest-environment node
/**
 * "I'm working on it" flags end to end on one in-process hub: set and cleared
 * with one request each, heard by others without a fetch, never overwritten
 * by an older answer, and hidden on a hub too old to keep them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

const { MOCK_HOME } = vi.hoisted(() => {
  const os = require('os')
  const path = require('path')
  const fs = require('fs')
  const dir = path.join(os.tmpdir(), `dawlab-working-test-${process.pid}-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  return { MOCK_HOME: dir }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const actualDefault = (actual as unknown as { default: typeof import('os') }).default
  return { ...actual, default: { ...actualDefault, homedir: () => MOCK_HOME }, homedir: () => MOCK_HOME }
})

vi.mock('../../dawvcs/core/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../dawvcs/core/constants')>()
  const p = require('path')
  const user = (u?: string) => p.join(MOCK_HOME, '.dawlab', 'users', u || actual.getUsername())
  return {
    ...actual,
    HOME: MOCK_HOME,
    VCS_DIR: p.join(MOCK_HOME, '.dawlab'),
    CAS_DIR: p.join(MOCK_HOME, '.dawlab', 'cas'),
    VOLUMES_DIR: p.join(MOCK_HOME, 'Volumes'),
    getUserDir: user,
    getRegistryFile: (u?: string) => p.join(user(u), 'registry.json'),
    getCommitsDir: (u?: string) => p.join(user(u), 'commits'),
    getLogsDir: (u?: string) => p.join(user(u), 'logs'),
  }
})

vi.mock('../../workers/metadataManager', () => ({ extractMetadataInBackground: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => MOCK_HOME } }))

import { getUserDir } from '../../dawvcs/core/constants'
import { getLocalSpace, setProjectWorking, syncSpace, workingByProject } from '../spaces-client'
import { applyWorkingEvent, applyWorkingState, folderWorking, onWorkingChanged } from '../working'
import { startHub, stopHub, world } from './space-world'

beforeAll(startHub)
afterAll(() => {
  stopHub()
  fs.rmSync(MOCK_HOME, { recursive: true, force: true })
})

describe('working flags', () => {
  it('set and cleared with one request each; others learn it from a sync or the event, and only newer news wins', async () => {
    const w = await world('flag', ['bob', 'cara'])
    w.as('max')
    expect(workingByProject()).toEqual({ snow: { canSet: true, claim: null } })

    // Max sets it: one PUT, and his Mac knows at once.
    const changed = vi.fn()
    const off = onWorkingChanged(changed)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const mine = await setProjectWorking('snow', true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('PUT')
    fetchSpy.mockRestore()
    off()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(mine).toMatchObject({ canSet: true, claim: { name: 'flag-max', mine: true } })
    const rev = (folderWorking(w.folderId) as { rev: number }).rev
    expect(rev).toBe(1)

    // Bob's Mac hears it from the event (no fetch); here we hand it the event the hub sends.
    w.as('bob')
    const bobFolder = w.joined.bob
    expect(workingByProject().snow.claim).toBeNull()
    const hubProjectId = Object.keys(getLocalSpace(bobFolder)!.projects)[0]
    const claim = { by: 'max-member-id', name: 'flag-max', since: new Date().toISOString() }
    applyWorkingEvent(bobFolder, { kind: 'working', projectId: hubProjectId, by: 'max-member-id', working: claim, rev })
    expect(workingByProject().snow.claim).toMatchObject({ name: 'flag-max', mine: false })
    // The same event again, or an older full state arriving late, changes nothing.
    applyWorkingState(bobFolder, { rev: 0, claims: {} })
    expect(workingByProject().snow.claim).not.toBeNull()
    // A sync brings the hub's real state (with the real member id).
    await syncSpace(bobFolder)
    expect(workingByProject().snow.claim).toMatchObject({ name: 'flag-max', mine: false })

    // Bob takes over; Max's late "done" leaves Bob's flag alone.
    expect((await setProjectWorking('snow', true))?.claim).toMatchObject({ name: 'flag-bob', mine: true })
    w.as('max')
    expect((await setProjectWorking('snow', false))?.claim).toMatchObject({ name: 'flag-bob', mine: false })
    w.as('bob')
    expect((await setProjectWorking('snow', false))?.claim).toBeNull()

    // Cara's Mac had been away: the sync after a reconnect catches up.
    await w.sync('cara')
    expect(workingByProject().snow).toEqual({ canSet: true, claim: null })
    expect(folderWorking(w.joined.cara)).toMatchObject({ supported: true, rev: 3 })
  })

  it('shows nothing for a folder whose hub is too old to keep flags, and forgets flags of a folder that is gone', async () => {
    const w = await world('oldhub')
    w.as('max')
    expect(workingByProject().snow).toBeDefined()
    applyWorkingState(w.folderId, undefined)
    expect(workingByProject().snow).toBeUndefined()
    // A hub that was updated brings them back with the next answer.
    applyWorkingState(w.folderId, { rev: 0, claims: {} })
    expect(workingByProject().snow).toEqual({ canSet: true, claim: null })
    // Junk from a hub is ignored.
    applyWorkingState(w.folderId, { rev: -1, claims: {} })
    applyWorkingEvent(w.folderId, { kind: 'working', projectId: 'p' })
    expect(folderWorking(w.folderId)).toEqual({ supported: true, rev: 0, claims: {} })
    expect(fs.existsSync(path.join(getUserDir(), 'working.json'))).toBe(true)
  })
})
