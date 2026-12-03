// @vitest-environment node
/**
 * A shared folder's folder on each Mac (its root), end to end on one in-process
 * hub: projects others add land next to yours, nothing is ever written into a
 * folder that isn't DAWLab's, and nothing is downloaded twice. Also renames an
 * older DAWLab made without recording them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

const { MOCK_HOME } = vi.hoisted(() => {
  const os = require('os')
  const path = require('path')
  const fs = require('fs')
  const dir = path.join(os.tmpdir(), `dawlab-root-test-${process.pid}-${Date.now()}`)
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

import { getUserDir, setUsername, VOLUMES_DIR } from '../../dawvcs/core/constants'
import { getUserConfigManager } from '../../dawvcs/core/config'
import { initProject } from '../../dawvcs/operations/init'
import { commitProject } from '../../dawvcs/operations/commit'
import { loadLocalProjectLog, saveProjectLog } from '../../dawvcs/core/log'
import { getProjectPath } from '../../dawvcs/core/registry'
import { relinkProject, setOwnFolder } from '../../dawvcs/operations/rename'
import { rollbackProject } from '../../dawvcs/operations/rollback'
import { getVersionChanges } from '../../dawvcs/operations/version-changes'
import { setDawOpenCheck } from '../../dawvcs/operations/guard'
import { saveHubSettings } from '../hub-client'
import {
  shareFolder, renameAnyProject, getLocalSpace, spaceRootInfo, setSpaceRoot, keepSpaceRoot, checkSpaceRoot,
} from '../spaces-client'
import { KEY, hubUrl, startHub, stopHub, logicProject, ls, unsaved, commitIds, projectId, quiet, world, workDir } from './space-world'

beforeAll(startHub)

afterAll(() => {
  setDawOpenCheck(null)
  stopHub()
  fs.rmSync(MOCK_HOME, { recursive: true, force: true })
})

const spacesFile = () => path.join(getUserDir(), 'spaces.json')
/** Changes this Mac's record of a shared folder, as an older DAWLab left it. */
function editSpace(folderId: string, change: (s: any) => any) {
  const all = JSON.parse(fs.readFileSync(spacesFile(), 'utf8'))
  all[folderId] = change(all[folderId])
  fs.writeFileSync(spacesFile(), JSON.stringify(all))
}

/** A member makes a Logic project in a folder of their own and adds it to the shared folder. */
async function addProject(w: Awaited<ReturnType<typeof world>>, who: string, name: string, dir: string) {
  w.as(who)
  const user = who === 'max' ? w.owner : `${w.owner.replace(/-max$/, '')}-${who}`
  logicProject(dir, name)
  await initProject(name, dir, { storageMode: 'home', author: user })
  getUserConfigManager(user).moveProject(projectId(name), who === 'max' ? w.folderId : w.joined[who])
  const r = await w.sync(who)
  expect(r.uploadedProjects).toEqual([name])
}

describe('where projects others add go on your Mac', () => {
  it('next to your own projects: the folder they are in', async () => {
    const w = await world('next')
    const yours = path.dirname(w.ownerDir)
    w.as('max')
    expect(getLocalSpace(w.folderId)!.localRoot).toBe(yours)
    await addProject(w, 'bob', 'test', path.join(workDir(), 'next', 'bobs', 'test'))

    const r = await w.sync('max')
    expect(quiet(r)).toEqual({ failed: [], added: ['test'] })
    expect(getProjectPath('test')).toBe(path.join(yours, 'test'))
    expect(ls(yours)).toEqual(['snow', 'test'])
    expect(ls(path.join(yours, 'test'))).toEqual(['Audio Files', 'test.logicx'])
    expect(r.rootSuggested).toBeUndefined()
    // Nothing anywhere else, and nothing more on the next sync.
    expect(fs.existsSync(path.join(MOCK_HOME, 'Music', 'DAWLab'))).toBe(false)
    expect(quiet(await w.sync('max'))).toEqual({ failed: [], added: [] })
  })

  it('a collaborator’s projects go where they chose when joining, each in a folder of its own', async () => {
    const w = await world('joiner')
    await addProject(w, 'max', 'test', path.join(workDir(), 'joiner', 'max-elsewhere', 'test'))
    const r = await w.sync('bob')
    expect(r.addedProjects).toEqual(['test'])
    const root = getLocalSpace(w.joined.bob)!.localRoot
    expect(root).toBe(path.join(workDir(), 'joiner', 'joiner-bob', 'Album'))
    expect(ls(root)).toEqual(['snow', 'test'])
    expect(spaceRootInfo(w.joined.bob).chosen).toBe(true)
    expect(r.rootSuggested).toBeUndefined()
    // Joined before DAWLab noted the pick: the folder picked when joining still counts as chosen.
    editSpace(w.joined.bob, (s) => ({ ...s, rootChosen: undefined }))
    expect(spaceRootInfo(w.joined.bob).chosen).toBe(true)
  })

  it('no folder path of anyone’s Mac reaches the server', async () => {
    const w = await world('paths')
    await addProject(w, 'bob', 'test', path.join(workDir(), 'paths', 'bobs', 'test'))
    await w.sync('max')
    const stored = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? stored(path.join(dir, e.name)) : [fs.readFileSync(path.join(dir, e.name), 'utf8')]))
    const hub = stored(path.join(MOCK_HOME, 'hub-data')).join('\n')
    expect(hub).not.toContain(MOCK_HOME)
    expect(hub).not.toContain(path.join('work', 'paths'))
  })

  it('asks when your projects are in different places, or there are none yet', async () => {
    setUsername('ask-max')
    saveHubSettings({ hubUrl, hubKey: KEY })
    const manager = getUserConfigManager('ask-max')
    const album = manager.createFolder('Album', null)
    const empty = manager.createFolder('Sketches', null)
    for (const [name, dir] of [['a', 'logic/a'], ['b', 'logic/b'], ['c', 'elsewhere/c']]) {
      const full = path.join(workDir(), 'ask', dir)
      logicProject(full, name)
      await initProject(name, full, { storageMode: 'home', author: 'ask-max' })
      manager.moveProject(projectId(name), album.id)
    }
    expect(spaceRootInfo(album.id)).toMatchObject({ root: path.join(workDir(), 'ask', 'logic'), sure: false, reason: 'mixed' })
    expect(spaceRootInfo(empty.id)).toMatchObject({ root: path.join(MOCK_HOME, 'Music', 'DAWLab', 'Sketches'), sure: false, reason: 'none' })

    // What you pick is used.
    const picked = path.join(workDir(), 'ask', 'picked')
    await shareFolder(album.id, () => {}, picked)
    expect(getLocalSpace(album.id)!.localRoot).toBe(picked)
    // Your projects stay where they are.
    expect(getProjectPath('c')).toBe(path.join(workDir(), 'ask', 'elsewhere', 'c'))
  })

  it('two shared folders with the same name never share a folder', async () => {
    setUsername('twins-max')
    saveHubSettings({ hubUrl, hubKey: KEY })
    const manager = getUserConfigManager('twins-max')
    const one = manager.createFolder('Demos', null)
    await shareFolder(one.id)
    const two = manager.createFolder('Demos', null)
    expect(getLocalSpace(one.id)!.localRoot).toBe(path.join(MOCK_HOME, 'Music', 'DAWLab', 'Demos'))
    expect(spaceRootInfo(two.id).root).toBe(path.join(MOCK_HOME, 'Music', 'DAWLab', 'Demos (2)'))
  })

  it('two Library folders with projects in one folder: the second is asked, never given the same one', async () => {
    setUsername('same-max')
    saveHubSettings({ hubUrl, hubKey: KEY })
    const manager = getUserConfigManager('same-max')
    const songs = path.join(workDir(), 'same', 'Logic')
    const folders = [manager.createFolder('EP', null), manager.createFolder('Singles', null)]
    for (const [i, name] of ['a', 'b'].entries()) {
      logicProject(path.join(songs, name), name)
      await initProject(name, path.join(songs, name), { storageMode: 'home', author: 'same-max' })
      manager.moveProject(projectId(name), folders[i].id)
    }
    await shareFolder(folders[0].id)
    expect(getLocalSpace(folders[0].id)!.localRoot).toBe(songs)
    expect(spaceRootInfo(folders[1].id)).toMatchObject({ sure: false, reason: 'taken' })
    expect(spaceRootInfo(folders[1].id).root).not.toBe(songs)
    expect(checkSpaceRoot(folders[1].id, songs).problem).toBe('Another shared folder already puts its projects in that folder.')
  })

  it('refuses a folder that can’t hold projects, and cautions about iCloud', async () => {
    const w = await world('refuse')
    w.as('max')
    const check = (p: string) => checkSpaceRoot(w.folderId, p)
    expect(check(MOCK_HOME).problem).toMatch('whole disk or your home folder')
    expect(check(VOLUMES_DIR).problem).toMatch('whole disk')
    expect(check(path.join(MOCK_HOME, 'Library', 'Audio')).problem).toMatch('inside Library')
    expect(check(path.join(MOCK_HOME, '.dawlab', 'x')).problem).toMatch('DAWLab’s own data')
    expect(check(path.join(w.ownerDir, 'Audio Files')).problem).toBe('That folder is inside the project “snow”.')
    expect(check('relative/path').problem).toBe('Pick a folder.')
    expect(check(path.join(MOCK_HOME, 'Documents', 'Album')).warning).toMatch('iCloud')
    expect(check(path.join(MOCK_HOME, 'Music', 'Album'))).toEqual({ problem: null, warning: null })

    // Another shared folder's folder, or one inside it.
    setUsername('refuse-max')
    const other = getUserConfigManager('refuse-max').createFolder('Other', null)
    await shareFolder(other.id, () => {}, path.join(workDir(), 'refuse', 'other'))
    expect(check(path.join(workDir(), 'refuse', 'other', 'inner')).problem).toMatch('inside the folder of another shared folder')
    expect(check(path.join(workDir(), 'refuse')).problem).toMatch('holds the folder of another shared folder')
    expect(check(path.join(workDir(), 'refuse', 'Other')).problem).toMatch('Another shared folder already puts its projects in that folder')
    await expect(setSpaceRoot(w.folderId, MOCK_HOME, { move: true })).rejects.toThrow('whole disk')
  })

  it('never downloads into a folder of that name that has files of its own: the copy gets “test (2)”', async () => {
    const w = await world('clash')
    const root = path.dirname(w.ownerDir)
    fs.mkdirSync(path.join(root, 'test'), { recursive: true })
    fs.writeFileSync(path.join(root, 'test', 'notes.txt'), 'mine')
    await addProject(w, 'bob', 'test', path.join(workDir(), 'clash', 'bobs', 'test'))

    const r = await w.sync('max')
    expect(quiet(r)).toEqual({ failed: [], added: ['test'] })
    expect(getProjectPath('test')).toBe(path.join(root, 'test (2)'))
    expect(ls(path.join(root, 'test'))).toEqual(['notes.txt'])
    expect(ls(path.join(root, 'test (2)'))).toEqual(['Audio Files', 'test.logicx'])
    // Stays like that: the folder can't take the name while the other one is there.
    const again = await w.sync('max')
    expect(again.renamedProjects).toEqual([])
    expect(again.renamedFolders).toEqual([])
    expect(getProjectPath('test')).toBe(path.join(root, 'test (2)'))

    // Deleted, it comes back under its number, and the other folder stays as it is.
    fs.rmSync(path.join(root, 'test (2)'), { recursive: true })
    const back = await w.sync('max')
    expect(back.failed).toEqual([])
    expect(back.missingFolders).toEqual([])
    expect(back.restoredProjects).toEqual(['test'])
    expect(ls(path.join(root, 'test (2)'))).toEqual(['Audio Files', 'test.logicx'])
    expect(ls(path.join(root, 'test'))).toEqual(['notes.txt'])
  })
})

describe('when the folder for new projects isn’t where it was', () => {
  it('on a drive that isn’t connected: new projects wait, nothing is made where the drive would be', async () => {
    const drive = path.join(VOLUMES_DIR, 'Projects SSD')
    const w = await world('offroot', ['bob'], 'home', 'snow', { members: drive })
    fs.renameSync(drive, `${drive} (unplugged)`)
    await addProject(w, 'max', 'test', path.join(workDir(), 'offroot', 'max-more', 'test'))

    for (let i = 0; i < 2; i++) {
      const off = await w.sync('bob')
      expect(quiet(off)).toEqual({ failed: [], added: [] })
      expect(off.rootOffline).toBe(path.join(drive, 'offroot', 'offroot-bob', 'Album'))
      expect(fs.existsSync(drive)).toBe(false)
    }
    fs.renameSync(`${drive} (unplugged)`, drive)
    const back = await w.sync('bob')
    expect(quiet(back)).toEqual({ failed: [], added: ['test'] })
    expect(back.rootOffline).toBeUndefined()
    expect(ls(path.join(drive, 'offroot', 'offroot-bob', 'Album'))).toEqual(['snow', 'test'])
  })

  it('renamed in Finder: found again with the projects in it, nothing downloaded again', async () => {
    const w = await world('rnroot')
    w.as('bob')
    const root = getLocalSpace(w.joined.bob)!.localRoot
    await w.sync('bob') // the folder's identity is noted
    const renamed = path.join(path.dirname(root), 'Album renamed')
    fs.renameSync(root, renamed)
    await addProject(w, 'max', 'test', path.join(workDir(), 'rnroot', 'max-more', 'test'))

    const r = await w.sync('bob')
    expect(quiet(r)).toEqual({ failed: [], added: ['test'] })
    expect(r.rootMoved).toEqual({ from: root, to: renamed })
    expect(getLocalSpace(w.joined.bob)!.localRoot).toBe(renamed)
    expect(getProjectPath('snow')).toBe(path.join(renamed, 'snow'))
    expect(ls(renamed)).toEqual(['snow', 'test'])
    expect(fs.existsSync(root)).toBe(false)
    expect(await unsaved('snow')).toEqual([])
  })

  it('deleted with its projects: made again, and they come back into it', async () => {
    const w = await world('delroot')
    w.as('bob')
    const root = getLocalSpace(w.joined.bob)!.localRoot
    await w.sync('bob')
    fs.rmSync(root, { recursive: true })

    const r = await w.sync('bob')
    expect(quiet(r)).toEqual({ failed: [], added: [] })
    expect(r.restoredProjects).toEqual(['snow'])
    expect(r.rootMissing).toBeUndefined()
    expect(ls(root)).toEqual(['snow'])
    expect(ls(path.join(root, 'snow'))).toEqual(['Audio Files', 'snow.logicx'])
  })

  it('gone with the folder it was in (a Mac set up again): new projects wait until another is picked', async () => {
    const w = await world('gone')
    w.as('bob')
    const root = getLocalSpace(w.joined.bob)!.localRoot
    await w.sync('bob')
    const parent = path.dirname(root)
    fs.renameSync(parent, `${parent} old`)
    await addProject(w, 'max', 'test', path.join(workDir(), 'gone', 'max-more', 'test'))

    const r = await w.sync('bob')
    expect(r.rootMissing).toBe(root)
    expect(r.addedProjects).toEqual([])
    expect(fs.existsSync(root)).toBe(false)

    const picked = path.join(workDir(), 'gone', 'new place')
    const change = await setSpaceRoot(w.joined.bob, picked, { move: false })
    expect(change.root).toBe(picked)
    const back = await w.sync('bob')
    expect(back.rootMissing).toBeUndefined()
    expect(back.addedProjects).toEqual(['test'])
    // The copy DAWLab had laid out comes back too, into the new folder.
    expect(back.restoredProjects).toEqual(['snow'])
    expect(ls(picked)).toEqual(['snow', 'test'])
    expect(fs.existsSync(root)).toBe(false)
  })
})

describe('a folder shared before DAWLab put new projects next to yours', () => {
  /** Max's Mac as 1.10.0 left it: new projects went to ~/Music/DAWLab/Album, his own are elsewhere. */
  async function legacy(tag: string) {
    const w = await world(tag)
    w.as('max')
    const old = path.join(MOCK_HOME, 'Music', 'DAWLab', `Album ${tag}`)
    editSpace(w.folderId, (s) => ({ ...s, localRoot: old, rootChosen: undefined, rootId: undefined }))
    await addProject(w, 'bob', 'test', path.join(workDir(), tag, 'bobs', 'test'))
    const r = await w.sync('max')
    expect(r.addedProjects).toEqual(['test'])
    expect(getProjectPath('test')).toBe(path.join(old, 'test'))
    return { w, old, yours: path.dirname(w.ownerDir), suggested: r.rootSuggested }
  }

  it('suggests the folder your projects are in; moving there takes what DAWLab downloaded along', async () => {
    const { w, old, yours, suggested } = await legacy('legacy')
    expect(suggested).toBe(yours)
    expect(spaceRootInfo(w.folderId)).toMatchObject({ root: yours, sure: true, chosen: false, current: old, laidOut: [{ project: 'test', folder: old }] })
    const before = commitIds('test')

    const change = await setSpaceRoot(w.folderId, yours, { move: true })
    expect(change).toEqual({ root: yours, moved: ['test'], kept: [], waiting: [] })
    expect(getProjectPath('test')).toBe(path.join(yours, 'test'))
    expect(ls(yours)).toEqual(['snow', 'test'])
    expect(ls(old)).toEqual([])
    expect(await unsaved('test')).toEqual([])
    const r = await w.sync('max')
    expect(quiet(r)).toEqual({ failed: [], added: [] })
    expect(r.rootSuggested).toBeUndefined()
    expect(commitIds('test')).toEqual(before)
  })

  it('keeping it as it is stops the suggestion', async () => {
    const { w, old } = await legacy('keep')
    keepSpaceRoot(w.folderId)
    const r = await w.sync('max')
    expect(r.rootSuggested).toBeUndefined()
    expect(getLocalSpace(w.folderId)!.localRoot).toBe(old)
    expect(getProjectPath('test')).toBe(path.join(old, 'test'))
  })

  it('a project open in Logic waits; one with a folder of its name in the way stays', async () => {
    const { w, yours } = await legacy('busyroot')
    await addProject(w, 'bob', 'other', path.join(workDir(), 'busyroot', 'bobs', 'other'))
    await w.sync('max')
    fs.mkdirSync(path.join(yours, 'other'))
    fs.writeFileSync(path.join(yours, 'other', 'x.txt'), 'x')
    setDawOpenCheck(async (name) => ({ app: name === 'test' ? 'Logic Pro' : null, holdsFiles: name === 'test' }))
    try {
      const change = await setSpaceRoot(w.folderId, yours, { move: true })
      expect(change.moved).toEqual([])
      expect(change.waiting).toEqual([{ project: 'test', app: 'Logic Pro' }])
      expect(change.kept).toEqual([{ project: 'other', reason: 'there is already a folder named “other” there' }])
    } finally {
      setDawOpenCheck(null)
    }
    // Closed in Logic: moving again (the same folder) brings it over.
    expect(spaceRootInfo(w.folderId).laidOut.map((p) => p.project).sort()).toEqual(['other', 'test'])
    const again = await setSpaceRoot(w.folderId, yours, { move: true })
    expect(again.moved).toEqual(['test'])
    expect(getProjectPath('test')).toBe(path.join(yours, 'test'))
  })
})

describe('a rename made by a DAWLab from before renames were recorded', () => {
  /** The owner renames "snow" to "hannah" the way 1.9.2 did: folder and Logic file on his Mac, no record anywhere. */
  async function oldRename(tag: string) {
    const w = await world(tag)
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    const hubLogs = path.join(MOCK_HOME, 'hub-data', 'projects')
    for (const id of fs.readdirSync(hubLogs)) {
      const f = path.join(hubLogs, id, 'log.json')
      if (!fs.existsSync(f)) continue
      const log = JSON.parse(fs.readFileSync(f, 'utf8'))
      delete log.renames
      fs.writeFileSync(f, JSON.stringify(log))
    }
    const mine = loadLocalProjectLog('hannah')
    delete mine.renames
    saveProjectLog('hannah', mine)
    fs.writeFileSync(path.join(getProjectPath('hannah')!, 'Audio Files', 'vox.wav'), 'vox')
    await commitProject('hannah', 'vocals', 'main', w.owner)
    await w.sync('max')
    w.as('bob')
    return { w, bobSnow: getProjectPath('snow')! }
  }

  const followsCleanly = async (dir: string) => {
    expect(ls(dir)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
    const [first, , latest] = commitIds('hannah')
    // Old and new versions are the same Logic file: only the new take differs.
    const changes = await getVersionChanges('hannah', latest, first)
    expect(changes.files.changes.map((c) => `${c.kind} ${c.path}`)).toEqual(['added Audio Files/vox.wav'])
    await rollbackProject('hannah', first, undefined, { author: 'bob', trash: async () => {} })
    expect(ls(dir)).toEqual(['Audio Files', 'hannah.logicx'])
    await rollbackProject('hannah', latest, undefined, { author: 'bob', trash: async () => {} })
    expect(ls(dir)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  }

  it('the collaborator’s folder and Logic file follow, and old versions still match', async () => {
    const { w, bobSnow } = await oldRename('old')
    const r = await w.sync('bob')
    expect(quiet(r)).toEqual({ failed: [], added: [] })
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: true }])
    const dir = path.join(path.dirname(bobSnow), 'hannah')
    expect(getProjectPath('hannah')).toBe(dir)
    expect(ls(path.dirname(bobSnow))).toEqual(['hannah'])
    expect(loadLocalProjectLog('hannah').renames.map((x: any) => `${x.from} > ${x.to}`)).toEqual(['snow > hannah'])
    expect(loadLocalProjectLog('hannah').formerNames).toBeUndefined()
    await followsCleanly(dir)
    // Nothing more happens on the next syncs, and nothing of it reaches the server.
    const again = await w.sync('bob')
    expect(quiet(again)).toEqual({ failed: [], added: [] })
    expect(again.renamedProjects).toEqual([])
    w.as('max')
    expect(loadLocalProjectLog('hannah').renames).toBeUndefined()
  })

  it('with a “hannah” folder already next to “snow”: the Logic file follows, the other folder is left alone', async () => {
    const { w, bobSnow } = await oldRename('beside')
    const other = path.join(path.dirname(bobSnow), 'hannah')
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, 'keep.txt'), 'mine')
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: false, folderKept: 'there is already a folder named “hannah” next to it' }])
    expect(getProjectPath('hannah')).toBe(bobSnow)
    expect(ls(other)).toEqual(['keep.txt'])
    await followsCleanly(bobSnow)
  })

  it('with the folder renamed by hand and DAWLab pointed at it, still under the old name', async () => {
    const { w, bobSnow } = await oldRename('byhand')
    const dir = path.join(path.dirname(bobSnow), 'hannah')
    fs.renameSync(bobSnow, dir)
    relinkProject('snow', dir)
    setOwnFolder('snow', true)
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedProjects).toEqual([{ from: 'snow', to: 'hannah', folderRenamed: false }])
    expect(getProjectPath('hannah')).toBe(dir)
    await followsCleanly(dir)
  })

  it('with the folder renamed in Finder only, and the project still called “snow” here', async () => {
    const { w, bobSnow } = await oldRename('finder')
    const dir = path.join(path.dirname(bobSnow), 'hannah')
    fs.renameSync(bobSnow, dir)
    const r = await w.sync('bob')
    expect(quiet(r)).toEqual({ failed: [], added: [] })
    expect(getProjectPath('hannah')).toBe(dir)
    await followsCleanly(dir)
  })

  it('with the name followed but the folder still “snow” (the old version got that far)', async () => {
    const { w, bobSnow } = await oldRename('half')
    const { renameProject } = await import('../../dawvcs/operations/rename')
    renameProject('snow', 'hannah', { folder: 'keep' })
    editSpace(w.joined.bob, (s) => ({ ...s, projects: Object.fromEntries(Object.entries<string>(s.projects).map(([k, v]) => [k, v === 'snow' ? 'hannah' : v])) }))
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(r.renamedFolders).toEqual([{ project: 'hannah', from: 'snow' }])
    const dir = path.join(path.dirname(bobSnow), 'hannah')
    expect(getProjectPath('hannah')).toBe(dir)
    await followsCleanly(dir)
  })

  it('with name and folder followed and only the Logic file left (DAWLab 1.10.0 got that far)', async () => {
    const { w, bobSnow } = await oldRename('ten')
    const { renameProject } = await import('../../dawvcs/operations/rename')
    renameProject('snow', 'hannah', { folder: 'follow' })
    editSpace(w.joined.bob, (s) => ({ ...s, projects: Object.fromEntries(Object.entries<string>(s.projects).map(([k, v]) => [k, v === 'snow' ? 'hannah' : v])) }))
    const dir = path.join(path.dirname(bobSnow), 'hannah')
    expect(getProjectPath('hannah')).toBe(dir)
    expect(ls(dir)).toEqual(['Audio Files', 'snow.logicx'])
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(loadLocalProjectLog('hannah').renames.map((x: any) => `${x.from} > ${x.to}`)).toEqual(['snow > hannah'])
    await followsCleanly(dir)
    w.as('max')
    expect(loadLocalProjectLog('hannah').renames).toBeUndefined()
  })

  it('a folder renamed in Finder after a Logic file of another name never renames that file', async () => {
    const w = await world('demo', ['bob'], 'project', 'snow')
    w.as('bob')
    const dir = getProjectPath('snow')!
    fs.renameSync(path.join(dir, 'snow.logicx'), path.join(dir, 'Demo.logicx'))
    await commitProject('snow', 'my name for it', 'main', 'demo-bob')
    await w.sync('bob')
    fs.renameSync(dir, path.join(path.dirname(dir), 'Demo'))
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(getProjectPath('snow')).toBe(dir)
    expect(ls(dir)).toEqual(['Audio Files', 'Demo.logicx'])
    expect(loadLocalProjectLog('snow').renames ?? []).toEqual([])
    expect(loadLocalProjectLog('snow').formerNames).toBeUndefined()
  })

  it('a rename recorded by the server is never recorded twice', async () => {
    const w = await world('recorded')
    w.as('max')
    await renameAnyProject('snow', 'hannah')
    await w.sync('bob')
    expect(loadLocalProjectLog('hannah').renames.map((x: any) => `${x.from} > ${x.to}`)).toEqual(['snow > hannah'])
  })

  it('leaves a Logic file that never carried the project’s name alone', async () => {
    const w = await world('ownname', ['bob'], 'project', 'snow')
    w.as('bob')
    const dir = getProjectPath('snow')!
    fs.renameSync(path.join(dir, 'snow.logicx'), path.join(dir, 'mix v2.logicx'))
    await commitProject('snow', 'my name for it', 'main', 'ownname-bob')
    await w.sync('bob')
    w.as('max')
    await w.sync('max')
    await renameAnyProject('snow', 'hannah')
    const r = await w.sync('bob')
    expect(r.failed).toEqual([])
    expect(ls(getProjectPath('hannah')!)).toEqual(['Audio Files', 'mix v2.logicx'])
  })
})
