// @vitest-environment node
/**
 * Renaming shared projects, end to end on one in-process hub: the folder and
 * the Logic file follow on every Mac, nothing looks changed, nothing is
 * downloaded again into a folder with an old name.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import http from 'http'
import type { AddressInfo } from 'net'

const { MOCK_HOME } = vi.hoisted(() => {
  const os = require('os')
  const path = require('path')
  const fs = require('fs')
  const dir = path.join(os.tmpdir(), `dawlab-rename-test-${process.pid}-${Date.now()}`)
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

import { setUsername, getLogsDir, VOLUMES_DIR } from '../../dawvcs/core/constants'
import { getUserConfigManager } from '../../dawvcs/core/config'
import { initProject } from '../../dawvcs/operations/init'
import { commitProject } from '../../dawvcs/operations/commit'
import { loadLocalProjectLog, moveProjectLog, saveProjectLog } from '../../dawvcs/core/log'
import { isOwnFolder, setOwnFolder } from '../../dawvcs/operations/rename'
import { loadRegistry, getProjectPath } from '../../dawvcs/core/registry'
import { rollbackProject } from '../../dawvcs/operations/rollback'
import { getUnsavedChanges } from '../../dawvcs/operations/discard'
import { getVersionChanges } from '../../dawvcs/operations/version-changes'
import { setDawOpenCheck } from '../../dawvcs/operations/guard'
import { saveHubSettings } from '../hub-client'
import {
  shareFolder, syncSpace, syncSharedProject, joinSpace, createInvite, renameAnyProject, changeMemberRole, removeMember,
  getSpaceDetails, getLocalSpace, type SpaceSyncResult,
} from '../spaces-client'
import { createHub } from '../../../server/src/app.ts'
import { FsStorage } from '../../../server/src/storage.ts'

const KEY = 'secret-key-for-rename-tests'
const work = path.join(MOCK_HOME, 'work')
let server: http.Server
let hubUrl = ''

beforeAll(async () => {
  server = http.createServer(createHub({ storage: new FsStorage(path.join(MOCK_HOME, 'hub-data')), createKey: KEY }))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  setDawOpenCheck(null)
  server?.close()
  fs.rmSync(MOCK_HOME, { recursive: true, force: true })
})

/** A Logic project as Logic saves it: a folder with the .logicx package and Audio Files next to it. */
function logicProject(dir: string, name: string, take = 'take 1') {
  fs.mkdirSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000'), { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000', 'ProjectData'), `${name} data`)
  fs.writeFileSync(path.join(dir, `${name}.logicx`, 'Resources', 'ProjectInformation.plist').replace('/Resources/', '/'), 'info')
  fs.mkdirSync(path.join(dir, 'Audio Files'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Audio Files', 'gtr.wav'), take)
}

const ls = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n !== '.dawlabproject').sort() : null)
const unsaved = async (name: string) => (await getUnsavedChanges(name)).changes.map((c) => `${c.kind} ${c.path}`)
const commitIds = (name: string) =>
  loadLocalProjectLog(name).branches.flatMap((b: any) => b.commits).map((c: any) => String(c.commit_id))
const projectId = (name: string) => String(loadRegistry()[name].project_id)
const quiet = (r: SpaceSyncResult) => ({ failed: r.failed, added: r.addedProjects })

/**
 * The owner shares Library folder "Album" with one Logic project "snow"; `members` join as editors.
 * `roots` puts the owner's project or the members' copies somewhere else than the work folder (on a drive).
 */
async function world(
  tag: string, members: string[] = ['bob'], storageMode: 'home' | 'project' = 'project', folderName = 'snow',
  roots: { owner?: string; members?: string } = {},
) {
  const owner = `${tag}-max`
  setUsername(owner)
  saveHubSettings({ hubUrl, hubKey: KEY })
  const dir = path.join(roots.owner ?? work, tag, owner, folderName)
  logicProject(dir, 'snow')
  await initProject('snow', dir, { storageMode, author: owner })
  await commitProject('snow', 'first take', 'main', owner)
  const folder = getUserConfigManager(owner).createFolder('Album', null)
  getUserConfigManager(owner).moveProject(projectId('snow'), folder.id)
  await shareFolder(folder.id)
  const joined: Record<string, string> = {}
  for (const m of members) {
    setUsername(owner)
    const code = (await createInvite(folder.id, 'edit')).code
    const user = `${tag}-${m}`
    setUsername(user)
    joined[m] = (await joinSpace(code, path.join(roots.members ?? work, tag, user))).folderId
  }
  return {
    owner, folderId: folder.id, ownerDir: dir, joined,
    as: (who: string) => setUsername(who === 'max' ? owner : `${tag}-${who}`),
    /** The owner makes a member an admin, and the member's Mac learns it. */
    promote: async (who: string) => {
      setUsername(owner)
      const id = (await getSpaceDetails(folder.id)).members.find((m) => m.name === `${tag}-${who}`)!.id
      await changeMemberRole(folder.id, id, 'admin')
      setUsername(`${tag}-${who}`)
      await syncSpace(joined[who])
    },
    sync: (who: string) => {
      setUsername(who === 'max' ? owner : `${tag}-${who}`)
      return syncSpace(who === 'max' ? folder.id : joined[who])
    },
  }
}

describe('renaming a shared project', () => {
  it('renames folder and Logic file on every Mac, with nothing looking changed', async () => {
    const w = await world('basic')
    w.as('bob')
    const bobSnow = getProjectPath('snow')!
    expect(ls(bobSnow)).toEqual(['Audio Files', 'snow.logicx'])

    w.as('max')
    const r = await renameAnyProject('snow', 'hannah')
    expect(r).toMatchObject({ name: 'hannah', folderRenamed: true })
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    expect(loadLocalProjectLog('hannah').renames).toEqual([{ from: 'snow', to: 'hannah', at: expect.any(String) }])

    const followed = await w.sync('bob')
    expect(quiet(followed)).toEqual({ failed: [], added: [] })
    expect(followed.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    const bobHannah = getProjectPath('hannah')!
    expect(bobHannah).toBe(path.join(path.dirname(bobSnow), 'hannah'))
    expect(ls(path.dirname(bobSnow))).toEqual(['hannah'])
    expect(ls(bobHannah)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(fs.readFileSync(path.join(bobHannah, 'hannah.logicx', 'Alternatives', '000', 'ProjectData'), 'utf8')).toBe('snow data')
    expect(await unsaved('hannah')).toEqual([])
    expect(loadRegistry().snow).toBeUndefined()

    // Nothing more happens on the next syncs.
    for (const who of ['bob', 'max']) {
      const again = await w.sync(who)
      expect(quiet(again)).toEqual({ failed: [], added: [] })
      expect(again.renamedProjects).toEqual([])
      expect(again.renamedFolders).toEqual([])
      expect(again.restoredProjects).toEqual([])
    }
  })

  it('keeps old versions matching: restoring one lays out the Logic file under the new name', async () => {
    const w = await world('restore')
    w.as('max')
    const first = commitIds('snow')[0]
    await renameAnyProject('snow', 'hannah')
    fs.writeFileSync(path.join(getProjectPath('hannah')!, 'Audio Files', 'vox.wav'), 'vox')
    await commitProject('hannah', 'vocals', 'main', w.owner)
    await w.sync('max')
    const second = commitIds('hannah').at(-1)!
    // The rename itself is no change between versions; the new take is.
    const changes = await getVersionChanges('hannah', second, first)
    expect(changes.files.changes.map((c) => `${c.kind} ${c.path}`)).toEqual(['added Audio Files/vox.wav'])

    await w.sync('bob')
    const bobDir = getProjectPath('hannah')!
    await rollbackProject('hannah', first, undefined, { author: 'bob', trash: async () => {} })
    expect(ls(bobDir)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    await rollbackProject('hannah', second, undefined, { author: 'bob', trash: async () => {} })
    expect(ls(path.join(bobDir, 'Audio Files'))).toEqual(['gtr.wav', 'vox.wav'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('a member who joins after the rename gets the new names right away', async () => {
    const w = await world('late')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    const code = (await createInvite(w.folderId, 'edit')).code
    setUsername('late-cleo')
    const joined = await joinSpace(code, path.join(work, 'late', 'late-cleo'))
    expect(joined.addedProjects).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('a folder renamed in Finder by the owner renames the project for everyone', async () => {
    const w = await world('finder')
    w.as('max')
    fs.renameSync(w.ownerDir, path.join(path.dirname(w.ownerDir), 'hannah'))
    const mine = await w.sync('max')
    expect(quiet(mine)).toEqual({ failed: [], added: [] })
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    expect((await getSpaceDetails(w.folderId)).projects.map((p) => p.name)).toEqual(['hannah'])

    const theirs = await w.sync('bob')
    expect(theirs.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('an admin can rename; a collaborator cannot', async () => {
    const w = await world('admin', ['bob', 'cleo'])
    w.as('cleo')
    await expect(renameAnyProject('snow', 'nope')).rejects.toThrow(/Only the owner or an admin/)
    w.as('max')
    const bobId = (await getSpaceDetails(w.folderId)).members.find((m) => m.name === 'admin-bob')!.id
    await changeMemberRole(w.folderId, bobId, 'admin')
    await w.sync('bob')
    w.as('bob')
    await renameAnyProject('snow', 'hannah')
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    for (const who of ['max', 'cleo']) {
      const r = await w.sync(who)
      expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
      expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
      expect(await unsaved('hannah')).toEqual([])
    }
  })

  it('a listener’s copy follows too', async () => {
    const w = await world('listener', [])
    w.as('max')
    const code = (await createInvite(w.folderId, 'listen')).code
    setUsername('listener-lu')
    const lu = await joinSpace(code, path.join(work, 'listener', 'listener-lu'))
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    setUsername('listener-lu')
    const r = await syncSpace(lu.folderId)
    expect(r.failed).toEqual([])
    expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
    expect(loadRegistry().snow).toBeUndefined()
    expect(fs.existsSync(path.join(work, 'listener', 'listener-lu', 'Album', 'snow'))).toBe(false)
  })

  it('the owner’s own folder with a name of its own keeps it; the Logic file follows', async () => {
    const w = await world('custom', ['bob'], 'project', 'Snow sessions 2026')
    w.as('max')
    const mine = w.ownerDir
    const r = await renameAnyProject('snow', 'hannah')
    expect(r).toMatchObject({ name: 'hannah', folderRenamed: false })
    expect(getProjectPath('hannah')).toBe(mine)
    expect(ls(mine)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    await w.sync('bob')
    expect(path.basename(getProjectPath('hannah')!)).toBe('hannah')
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])

    // Renaming that folder in Finder moves the folder only: the project keeps its name.
    w.as('max')
    const moved = path.join(path.dirname(mine), 'Snow sessions, final')
    fs.renameSync(mine, moved)
    const r2 = await w.sync('max')
    expect(quiet(r2)).toEqual({ failed: [], added: [] })
    expect(r2.restoredProjects).toEqual([])
    expect(getProjectPath('hannah')).toBe(moved)
    expect((await getSpaceDetails(w.folderId)).projects.map((p) => p.name)).toEqual(['hannah'])
  })

  it('puts this Mac back as it was when the server refuses the rename', async () => {
    const w = await world('refused')
    w.as('max')
    const real = globalThis.fetch
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
      init?.method === 'PATCH' ? Promise.resolve(new Response('{"error":"Nope."}', { status: 409 })) : real(input, init))
    try {
      await expect(renameAnyProject('snow', 'hannah')).rejects.toThrow()
    } finally {
      spy.mockRestore()
    }
    expect(getProjectPath('snow')).toBe(w.ownerDir)
    expect(ls(w.ownerDir)).toEqual(['Audio Files', 'snow.logicx'])
    expect(loadRegistry().hannah).toBeUndefined()
    expect(loadLocalProjectLog('snow').renames ?? []).toEqual([])
    expect(await unsaved('snow')).toEqual([])
    const r = await w.sync('max')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects).toEqual([])
  })

  it('renaming back and forth keeps every version matching', async () => {
    const w = await world('back')
    w.as('max')
    const first = commitIds('snow')[0]
    await renameAnyProject('snow', 'hannah')
    await renameAnyProject('hannah', 'snow')
    expect(ls(getProjectPath('snow')!)).toEqual(['Audio Files', 'snow.logicx'])
    expect(await unsaved('snow')).toEqual([])
    await renameAnyProject('snow', 'hannah')
    await w.sync('max')
    const r = await w.sync('bob')
    expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    await rollbackProject('hannah', first, undefined, { author: 'bob', trash: async () => {} })
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })
})

describe('when a rename can’t happen right away', () => {
  it('waits while the project is open in Logic, then follows', async () => {
    const w = await world('open')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    setDawOpenCheck(async () => ({ app: 'Logic Pro', holdsFiles: true }))
    try {
      const waiting = await w.sync('bob')
      expect(waiting.waitingRenames).toEqual([{ from: 'snow', to: 'hannah', app: 'Logic Pro' }])
      expect(waiting.renamedProjects).toEqual([])
      expect(ls(getProjectPath('snow')!)).toEqual(['Audio Files', 'snow.logicx'])
      // Meanwhile nothing looks changed: the Logic file keeps its name until the project follows.
      expect(await unsaved('snow')).toEqual([])
      // The copy keeps its own name in its history, and an old version is laid out under the names it has now.
      expect(loadLocalProjectLog('snow').name).toBe('snow')
      const look = path.join(work, 'open', 'a look')
      await rollbackProject('snow', commitIds('snow')[0], look)
      expect(ls(look)).toEqual(['Audio Files', 'snow.logicx'])
      const again = await w.sync('bob')
      expect(again.waitingRenames).toEqual([{ from: 'snow', to: 'hannah', app: 'Logic Pro' }])
    } finally {
      setDawOpenCheck(null)
    }
    const done = await w.sync('bob')
    expect(done.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('takes "hannah (2)" when this Mac already has another project called hannah, and stays there', async () => {
    const w = await world('taken')
    w.as('bob')
    const own = path.join(work, 'taken', 'mine', 'hannah')
    fs.mkdirSync(own, { recursive: true })
    fs.writeFileSync(path.join(own, 'hannah.als'), 'mine')
    await initProject('hannah', own, { author: 'bob' })
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah (2)', folderRenamed: true }])
    expect(path.basename(getProjectPath('hannah (2)')!)).toBe('hannah (2)')
    expect(ls(getProjectPath('hannah (2)')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah (2)')).toEqual([])
    expect(getProjectPath('hannah')).toBe(own)
    const again = await w.sync('bob')
    expect(again.renamedProjects).toEqual([])
    expect(again.failed).toEqual([])
  })

  it('keeps the folder when another folder already has the new name, and says why', async () => {
    const w = await world('blocked')
    w.as('bob')
    const bobSnow = getProjectPath('snow')!
    const squatter = path.join(path.dirname(bobSnow), 'hannah')
    fs.mkdirSync(squatter)
    fs.writeFileSync(path.join(squatter, 'notes.txt'), 'not a project')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects).toEqual([{
      from: 'snow', to: 'hannah', folderRenamed: false, folderKept: 'there is already a folder named “hannah” next to it',
    }])
    expect(getProjectPath('hannah')).toBe(bobSnow)
    expect(fs.readFileSync(path.join(squatter, 'notes.txt'), 'utf8')).toBe('not a project')
    // The Logic file still follows, inside the folder it has.
    expect(ls(bobSnow)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    const again = await w.sync('bob')
    expect(again.renamedProjects).toEqual([])
    expect(again.renamedFolders).toEqual([])
    // A folder that can't follow isn't a rename waiting for Logic to close.
    setDawOpenCheck(async () => ({ app: 'Logic Pro', holdsFiles: true }))
    try {
      expect((await w.sync('bob')).waitingRenames).toEqual([])
    } finally {
      setDawOpenCheck(null)
    }
    // Once the other folder is out of the way, the project's folder takes its name.
    fs.renameSync(squatter, path.join(path.dirname(bobSnow), 'notes'))
    const freed = await w.sync('bob')
    expect(freed.failed).toEqual([])
    expect(freed.renamedFolders).toEqual([{ project: 'hannah', from: 'snow' }])
    expect(getProjectPath('hannah')).toBe(squatter)
    expect(ls(squatter)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })
})

describe('folders renamed, moved or deleted on a member’s Mac', () => {
  it('a collaborator who already renamed the folder by hand keeps it, nothing is downloaded again', async () => {
    const w = await world('byhand')
    w.as('bob')
    const dir = getProjectPath('snow')!
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    fs.renameSync(dir, path.join(path.dirname(dir), 'hannah'))
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.restoredProjects).toEqual([])
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: false }])
    expect(ls(path.dirname(dir))).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('a folder renamed in Finder is found by its identity, even after a lot of work in it', async () => {
    const w = await world('identity', ['bob'], 'home')
    w.as('bob')
    const dir = getProjectPath('snow')!
    // Most files the last version knows are gone: matching by files alone would fail.
    fs.rmSync(path.join(dir, 'Audio Files'), { recursive: true })
    fs.rmSync(path.join(dir, 'snow.logicx'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'Bounces'))
    fs.writeFileSync(path.join(dir, 'Bounces', 'mix.wav'), 'mix')
    fs.renameSync(dir, path.join(path.dirname(dir), 'my snow'))
    const r = await w.sync('bob')
    expect(r.restoredProjects).toEqual([])
    expect(r.renamedFolders).toEqual([{ project: 'snow', from: 'my snow' }])
    expect(ls(path.dirname(dir))).toEqual(['snow'])
    expect(ls(getProjectPath('snow')!)).toEqual(['Bounces'])
  })

  it('a deleted folder comes back under the project’s current name, never the old one', async () => {
    const w = await world('deleted')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    w.as('bob')
    const parent = path.dirname(getProjectPath('snow')!)
    fs.rmSync(getProjectPath('snow')!, { recursive: true })
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
    expect(r.restoredProjects).toEqual(['hannah'])
    expect(ls(parent)).toEqual(['hannah'])
    expect(ls(path.join(parent, 'hannah'))).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('a deleted folder doesn’t come back over another folder with its name; it does once that one is out of the way', async () => {
    const w = await world('occupied')
    w.as('bob')
    const old = getProjectPath('snow')!
    const parent = path.dirname(old)
    fs.rmSync(old, { recursive: true })
    const squatter = path.join(parent, 'hannah')
    fs.mkdirSync(squatter)
    fs.writeFileSync(path.join(squatter, 'notes.txt'), 'someone else’s folder')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    fs.writeFileSync(path.join(getProjectPath('hannah')!, 'Audio Files', 'vox.wav'), 'vox')
    await commitProject('hannah', 'vocals', 'main', w.owner)
    await w.sync('max')

    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.missingFolders).toEqual(['hannah'])
    expect(r.restoredProjects).toEqual([])
    // Versions still arrive; only the folder waits. Nothing comes back under the old name.
    expect(r.pulledVersions).toBe(1)
    expect(ls(parent)).toEqual(['hannah'])
    expect(ls(squatter)).toEqual(['notes.txt'])

    fs.renameSync(squatter, path.join(parent, 'notes'))
    const back = await w.sync('bob')
    expect(back.failed).toEqual([])
    expect(back.missingFolders).toEqual([])
    expect(back.restoredProjects).toEqual(['hannah'])
    expect(ls(path.join(parent, 'hannah'))).toEqual(['Audio Files', 'hannah.logicx'])
    expect(ls(path.join(parent, 'hannah', 'Audio Files'))).toEqual(['gtr.wav', 'vox.wav'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('with versions kept next to the project, a deleted folder comes back under the new name too', async () => {
    const w = await world('beside')
    await w.promote('bob')
    w.as('bob')
    await renameAnyProject('snow', 'hannah')
    // The owner deleted the folder, and with it the versions kept in it.
    w.as('max')
    const parent = path.dirname(w.ownerDir)
    fs.rmSync(w.ownerDir, { recursive: true })
    const r = await w.sync('max')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
    expect(r.restoredProjects).toEqual(['hannah'])
    expect(ls(parent)).toEqual(['hannah'])
    expect(ls(path.join(parent, 'hannah'))).toEqual(['Audio Files', 'hannah.logicx'])
    expect(fs.readdirSync(path.join(parent, 'hannah', '.dawlabproject', 'commits'))).toEqual(['hannah'])
    expect(await unsaved('hannah')).toEqual([])
    const again = await w.sync('max')
    expect(again.restoredProjects).toEqual([])
    expect(ls(parent)).toEqual(['hannah'])
  })

  it('syncing just that project doesn’t bring the old folder back either', async () => {
    const w = await world('beside-one')
    await w.promote('bob')
    w.as('bob')
    await renameAnyProject('snow', 'hannah')
    w.as('max')
    const parent = path.dirname(w.ownerDir)
    fs.rmSync(w.ownerDir, { recursive: true })
    await syncSharedProject('snow')
    expect(ls(parent)).toEqual(['hannah'])
    expect(ls(path.join(parent, 'hannah'))).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('an admin’s folder renamed in Finder never overrides a rename made on the server meanwhile', async () => {
    const w = await world('stale')
    await w.promote('bob')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    // Bob's Mac hasn't synced yet: he renames his folder, which would rename the project for everyone.
    w.as('bob')
    const dir = getProjectPath('snow')!
    fs.renameSync(dir, path.join(path.dirname(dir), 'bobs take'))
    await expect(renameAnyProject('snow', 'bobs take', { fromFinder: true })).rejects.toThrow('“snow” was renamed to “hannah” on the server meanwhile.')
    expect(loadRegistry().snow).toBeDefined()
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect((await getSpaceDetails(w.joined.bob)).projects.map((p) => p.name)).toEqual(['hannah'])
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    expect(ls(path.dirname(dir))).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    w.as('max')
    expect((await w.sync('max')).renamedProjects).toEqual([])
    expect(getProjectPath('hannah')).toBe(path.join(path.dirname(w.ownerDir), 'hannah'))
  })
})

describe('whose folder it is', () => {
  it('the folder you shared a project from is yours; a copy DAWLab laid out isn’t', async () => {
    const w = await world('whose')
    w.as('max')
    expect(isOwnFolder('snow')).toBe(true)
    // Shared with a DAWLab from before this was noted: the next sync notes it.
    setOwnFolder('snow', false)
    await w.sync('max')
    expect(isOwnFolder('snow')).toBe(true)
    w.as('bob')
    expect(isOwnFolder('snow')).toBe(false)
  })

  it('stays yours after you are removed and invited again', async () => {
    const w = await world('own')
    // Bob adds a project of his own, from a folder with a name of its own.
    w.as('bob')
    const dir = path.join(work, 'own', 'bobs stuff', 'Demo sessions')
    logicProject(dir, 'demo')
    await initProject('demo', dir, { author: 'own-bob' })
    await commitProject('demo', 'first', 'main', 'own-bob')
    getUserConfigManager('own-bob').moveProject(projectId('demo'), w.joined.bob)
    expect((await w.sync('bob')).uploadedProjects).toEqual(['demo'])
    await w.sync('max')

    // To the server he is a new member afterwards: it no longer knows he added "demo".
    w.as('max')
    const bobId = (await getSpaceDetails(w.folderId)).members.find((m) => m.name === 'own-bob')!.id
    await removeMember(w.folderId, bobId)
    const code = (await createInvite(w.folderId, 'edit')).code
    w.as('bob')
    await joinSpace(code, path.join(work, 'own', 'own-bob'))
    w.as('max')
    await renameAnyProject('demo', 'intro')

    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.addedProjects).toEqual([])
    expect(r.renamedProjects).toEqual([{ from: 'demo', to: 'intro', folderRenamed: false }])
    expect(getProjectPath('intro')).toBe(dir)
    expect(ls(dir)).toEqual(['Audio Files', 'intro.logicx'])
    expect(await unsaved('intro')).toEqual([])
  })
})

describe('a project on a drive that isn’t connected', () => {
  const unplug = (drive: string) => fs.renameSync(drive, `${drive} (unplugged)`)
  const plugIn = (drive: string) => fs.renameSync(`${drive} (unplugged)`, drive)

  it('with its versions on that drive, is left exactly as it is until the drive is back', async () => {
    const drive = path.join(VOLUMES_DIR, 'Studio')
    const w = await world('drive', ['bob'], 'project', 'snow', { owner: drive })
    await w.promote('bob')
    w.as('bob')
    await renameAnyProject('snow', 'hannah')
    w.as('max')
    const versions = commitIds('snow')
    unplug(drive)

    for (const sync of [() => w.sync('max'), () => w.sync('max')]) {
      const off = await sync()
      expect(off.failed).toEqual([])
      expect(off.offlineProjects).toEqual(['snow'])
      expect(off.renamedProjects).toEqual([])
      expect(off.restoredProjects).toEqual([])
    }
    await syncSharedProject('snow')
    await expect(renameAnyProject('snow', 'lena')).rejects.toThrow('“snow” is on a drive that isn’t connected. Connect it, then rename.')
    expect(loadRegistry().snow.path).toBe(w.ownerDir)
    // Nothing was created where the drive would be.
    expect(fs.existsSync(drive)).toBe(false)

    plugIn(drive)
    const back = await w.sync('max')
    expect(back.failed).toEqual([])
    expect(back.offlineProjects).toEqual([])
    expect(back.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    const dir = path.join(path.dirname(w.ownerDir), 'hannah')
    expect(getProjectPath('hannah')).toBe(dir)
    expect(ls(dir)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(fs.readdirSync(path.join(dir, '.dawlabproject', 'commits'))).toEqual(['hannah'])
    expect(commitIds('hannah')).toEqual(versions)
    expect(await unsaved('hannah')).toEqual([])
  })

  it('with its versions on this Mac, still gets new versions; its folder and name wait for the drive', async () => {
    const drive = path.join(VOLUMES_DIR, 'Bobs SSD')
    const w = await world('ssd', ['bob'], 'home', 'snow', { members: drive })
    w.as('bob')
    const dir = getProjectPath('snow')!
    unplug(drive)
    w.as('max')
    fs.writeFileSync(path.join(w.ownerDir, 'Audio Files', 'vox.wav'), 'vox')
    await commitProject('snow', 'vocals', 'main', w.owner)
    await w.sync('max')
    await renameAnyProject('snow', 'hannah')

    const off = await w.sync('bob')
    expect(off.failed).toEqual([])
    expect(off.pulledVersions).toBe(1)
    expect(off.offlineProjects).toEqual(['snow'])
    expect(off.renamedProjects).toEqual([])
    expect(off.restoredProjects).toEqual([])
    expect(getProjectPath('snow')).toBe(dir)
    expect(fs.existsSync(drive)).toBe(false)

    plugIn(drive)
    const back = await w.sync('bob')
    expect(back.failed).toEqual([])
    expect(back.offlineProjects).toEqual([])
    expect(back.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    expect(ls(path.dirname(dir))).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    expect(loadLocalProjectLog('hannah').branches[0].commits.map((c: any) => c.message)).toEqual(['Initial Commit', 'first take', 'vocals'])
  })
})

describe('a rename under other work', () => {
  it('waits for a save in flight, which lands in the renamed project', async () => {
    const w = await world('busy')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    w.as('bob')
    fs.writeFileSync(path.join(getProjectPath('snow')!, 'Audio Files', 'vox.wav'), 'vox')
    const save = commitProject('snow', 'vocals', 'main', 'busy-bob')
    const r = await w.sync('bob')
    const saved = await save
    expect(r.failed).toEqual([])
    expect(r.renamedProjects.map((p) => p.to)).toEqual(['hannah'])
    expect(r.pushedVersions).toBe(1)
    expect(commitIds('hannah')).toContain(String(saved.commitId))
    const id = projectId('hannah')
    expect(fs.readdirSync(getLogsDir()).filter((f) => f.startsWith(id))).toEqual([`${id}-hannah.json`])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('cut short when DAWLab was closed, is finished by the next sync without a second download', async () => {
    const w = await world('cut')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    w.as('bob')
    const versions = commitIds('snow')
    const dir = getProjectPath('snow')!
    // Closed in the middle of following the rename: the log carries the new name, the registry not yet.
    moveProjectLog('snow', 'hannah', { ...loadLocalProjectLog('snow'), name: 'hannah' })
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.addedProjects).toEqual([])
    expect(r.pulledVersions).toBe(0)
    expect(Object.keys(loadRegistry())).toEqual(['hannah'])
    expect(getLocalSpace(w.joined.bob)!.projects).toEqual({ [Object.keys(getLocalSpace(w.joined.bob)!.projects)[0]]: 'hannah' })
    expect(commitIds('hannah')).toEqual(versions)
    expect(ls(path.dirname(dir))).toEqual(['hannah'])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('says which Logic file couldn’t be renamed, and renames it at the next sync', async () => {
    const w = await world('locked')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    const real = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('hannah.logicx')) throw new Error('file is locked')
      return real(from, to)
    })
    try {
      const r = await w.sync('bob')
      expect(r.failed).toEqual([{ project: 'hannah', error: 'Couldn’t rename snow.logicx to hannah.logicx: file is locked' }])
      expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'snow.logicx'])
    } finally {
      spy.mockRestore()
    }
    const ok = await w.sync('bob')
    expect(ok.failed).toEqual([])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })
})

describe('names from the server that this Mac can’t use as they are', () => {
  it('keeps the name it gave a project whose name can’t be a folder’s, sync after sync', async () => {
    const w = await world('badname')
    w.as('max')
    const space = getLocalSpace(w.folderId)!
    // Added by an app that didn't check names.
    const res = await fetch(`${hubUrl}/api/space/projects`, {
      method: 'POST',
      headers: { 'X-Hub-Token': space.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ log: { name: 'live: take?', daw: 'Logic Pro' } }),
    })
    expect(res.status).toBe(201)
    const first = await w.sync('bob')
    expect(first.failed).toEqual([])
    expect(first.addedProjects).toEqual(['live_ take_'])
    const again = await w.sync('bob')
    expect(again.failed).toEqual([])
    expect(again.renamedProjects).toEqual([])
    expect(again.addedProjects).toEqual([])
  })

  it('numbers a new copy when this Mac has a project of that name in other letters’ case', async () => {
    const w = await world('case', [])
    w.as('max')
    const code = (await createInvite(w.folderId, 'edit')).code
    setUsername('case-cleo')
    const own = path.join(work, 'case', 'mine', 'SNOW')
    fs.mkdirSync(own, { recursive: true })
    fs.writeFileSync(path.join(own, 'SNOW.als'), 'mine')
    await initProject('SNOW', own, { author: 'case-cleo' })
    const joined = await joinSpace(code, path.join(work, 'case', 'case-cleo'))
    expect(joined.failed).toEqual([])
    expect(joined.addedProjects).toEqual(['snow (2)'])
    const again = await syncSpace(joined.folderId)
    expect(again.renamedProjects).toEqual([])
    expect(Object.keys(loadRegistry()).sort()).toEqual(['SNOW', 'snow (2)'])
  })

  it('never follows a rename that isn’t a file name, should a server send one', async () => {
    const w = await world('tampered')
    w.as('bob')
    const dir = getProjectPath('snow')!
    const evil = [{ from: 'snow', to: '../../../stolen', at: '2026-12-01T10:00:00.000Z' }, { from: 'snow', to: 'sub/snow', at: '2026-12-01T10:00:01.000Z' }]
    saveProjectLog('snow', { ...loadLocalProjectLog('snow'), renames: evil })
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(ls(dir)).toEqual(['Audio Files', 'snow.logicx'])
    expect(await unsaved('snow')).toEqual([])
  })
})

describe('a project that isn’t shared', () => {
  it('is renamed with its folder and Logic file, and every old version still matches', async () => {
    setUsername('solo-max')
    const dir = path.join(work, 'solo', 'snow')
    logicProject(dir, 'snow')
    await initProject('snow', dir, { author: 'solo-max' })
    await commitProject('snow', 'first take', 'main', 'solo-max')
    const first = commitIds('snow')[0]
    const r = await renameAnyProject('snow', '  hannah ')
    expect(r).toEqual({ name: 'hannah', path: path.join(work, 'solo', 'hannah'), folderRenamed: true })
    expect(ls(r.path)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    await renameAnyProject('hannah', 'lena')
    const renames = loadLocalProjectLog('lena').renames
    expect(renames.map((x: any) => `${x.from} > ${x.to}`)).toEqual(['snow > hannah', 'hannah > lena'])
    expect(renames[1].at > renames[0].at).toBe(true)
    await rollbackProject('lena', first, undefined, { author: 'solo-max', trash: async () => {} })
    expect(ls(getProjectPath('lena')!)).toEqual(['Audio Files', 'lena.logicx'])
    expect(await unsaved('lena')).toEqual([])
    await expect(renameAnyProject('lena', 'a/b')).rejects.toThrow('A project name can’t contain')
    await expect(renameAnyProject('lena', '.lena')).rejects.toThrow('A project name can’t start with a dot.')
  })
})
