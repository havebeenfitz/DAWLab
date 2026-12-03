// @vitest-environment node
/** Renaming a project on this Mac: folder, DAW file, versions, log and registry move together, or not at all. */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import fs from 'fs'
import path from 'path'

const { MOCK_HOME } = vi.hoisted(() => {
  const os = require('os')
  const path = require('path')
  const fs = require('fs')
  return { MOCK_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'dawlab-rename-')) as string }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const actualDefault = (actual as unknown as { default: typeof import('os') }).default
  return { ...actual, default: { ...actualDefault, homedir: () => MOCK_HOME }, homedir: () => MOCK_HOME }
})

vi.mock('../../core/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/constants')>()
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
vi.mock('../../../workers/metadataManager', () => ({ extractMetadataInBackground: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => MOCK_HOME }, shell: { trashItem: vi.fn() } }))

import { setUsername, HOME, VCS_DIR, VOLUMES_DIR, getCommitsDir, getLogsDir } from '../../core/constants'
import { initProject } from '../init'
import { commitProject } from '../commit'
import { loadLocalProjectLog, saveProjectLog, moveProjectLog } from '../../core/log'
import { loadRegistry, saveRegistry, getProjectPath } from '../../core/registry'
import { getUnsavedChanges } from '../discard'
import { rollbackProject } from '../rollback'
import {
  folderRenameBlocker, renameProject, recordRename, dawFileRenamePlan, applyDawFileRenames,
  rememberFolderIdentities, findMovedProjects, projectNamed, relinkProject, folderOffline, finishInterruptedRenames,
  setOwnFolder, isOwnFolder,
} from '../rename'
import { projectIdle, projectWork } from '../../core/project-work'

afterAll(() => fs.rmSync(MOCK_HOME, { recursive: true, force: true }))

let n = 0
const work = () => path.join(MOCK_HOME, 'work', String(++n))
const ls = (dir: string) => fs.readdirSync(dir).filter((f) => f !== '.dawlabproject').sort()
const unsaved = async (name: string) => (await getUnsavedChanges(name)).changes.map((c) => `${c.kind} ${c.path}`)

/** A saved Logic project in `<parent>/<folder>`. */
async function logicProject(name: string, opts: { folder?: string; parent?: string; storageMode?: 'home' | 'project' } = {}) {
  const dir = path.join(opts.parent ?? work(), opts.folder ?? name)
  fs.mkdirSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000'), { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000', 'ProjectData'), 'data')
  fs.mkdirSync(path.join(dir, 'Audio Files'))
  fs.writeFileSync(path.join(dir, 'Audio Files', 'gtr.wav'), 'gtr')
  await initProject(name, dir, { storageMode: opts.storageMode ?? 'home', author: 'max' })
  await commitProject(name, 'first', 'main', 'max')
  return dir
}

beforeEach(() => setUsername(`max${++n}`))

describe('when a folder can’t take the new name', () => {
  it('another folder already has it', async () => {
    const dir = await logicProject('snow')
    fs.mkdirSync(path.join(path.dirname(dir), 'hannah'))
    expect(folderRenameBlocker(dir, 'hannah', 'snow')).toBe('there is already a folder named “hannah” next to it')
    expect(folderRenameBlocker(dir, 'lena', 'snow')).toBeNull()
  })

  it('it isn’t a project folder of its own', () => {
    const notAProject = [HOME, '/', '/Users', path.join(VOLUMES_DIR, 'Studio'), path.join(HOME, 'Music'), path.join(HOME, 'Desktop'), path.join(HOME, 'Library')]
    for (const dir of notAProject) expect(folderRenameBlocker(dir, 'x', 'snow'), dir).toBe('it isn’t a project folder of its own')
    expect(folderRenameBlocker(path.join(VCS_DIR, 'users'), 'x', 'snow')).toBe('it holds DAWLab’s own data')
    // A project kept right in the home folder, or on a drive, is a project folder like any other.
    for (const dir of [path.join(HOME, 'snow'), path.join(HOME, 'Music', 'snow'), path.join(VOLUMES_DIR, 'Studio', 'snow')]) {
      expect(folderRenameBlocker(dir, 'x', 'snow'), dir).toBeNull()
    }
  })

  it('it holds another project, or is inside one', async () => {
    const outer = await logicProject('album')
    const inner = await logicProject('snow', { parent: outer })
    expect(folderRenameBlocker(outer, 'x', 'album')).toBe('it also holds the project “snow”')
    expect(folderRenameBlocker(inner, 'x', 'snow')).toBe('it is inside the project “album”')
  })
})

describe('renaming a project', () => {
  it('renames the folder named after it, versions, log and registry; the DAW file follows its rename', async () => {
    const dir = await logicProject('snow')
    const record = { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' }
    const r = renameProject('snow', 'hannah', { folder: 'if-named-after', record })
    const moved = path.join(path.dirname(dir), 'hannah')
    expect(r).toEqual({ name: 'hannah', path: moved, folderRenamed: true })
    expect(loadRegistry().snow).toBeUndefined()
    expect(getProjectPath('hannah')).toBe(moved)
    expect(loadLocalProjectLog('hannah')).toMatchObject({ name: 'hannah', renames: [record] })
    expect(fs.existsSync(path.join(getCommitsDir(), 'hannah'))).toBe(true)
    expect(fs.existsSync(path.join(getCommitsDir(), 'snow'))).toBe(false)

    expect(dawFileRenamePlan('hannah')).toEqual([{ from: 'snow.logicx', to: 'hannah.logicx' }])
    expect(await unsaved('hannah')).toEqual(['deleted hannah.logicx/Alternatives/000/ProjectData', 'added snow.logicx/Alternatives/000/ProjectData'])
    saveProjectLog('hannah', { ...loadLocalProjectLog('hannah'), primaryFile: 'snow.logicx' })
    expect(applyDawFileRenames('hannah')).toEqual({ done: [{ from: 'snow.logicx', to: 'hannah.logicx' }], failed: [] })
    expect(ls(moved)).toEqual(['Audio Files', 'hannah.logicx'])
    expect(loadLocalProjectLog('hannah').primaryFile).toBe('hannah.logicx')
    expect(await unsaved('hannah')).toEqual([])
    expect(dawFileRenamePlan('hannah')).toEqual([])
  })

  it('keeps a folder with a name of its own, unless told to follow', async () => {
    const dir = await logicProject('snow', { folder: 'Snow sessions' })
    expect(renameProject('snow', 'hannah', { folder: 'if-named-after' })).toEqual({ name: 'hannah', path: dir, folderRenamed: false })
    expect(renameProject('hannah', 'lena', { folder: 'keep' })).toEqual({ name: 'lena', path: dir, folderRenamed: false })
    const r = renameProject('lena', 'lena', { folder: 'follow' })
    expect(r).toEqual({ name: 'lena', path: path.join(path.dirname(dir), 'lena'), folderRenamed: true })
    expect(renameProject('lena', 'lena', { folder: 'follow' })).toEqual({ name: 'lena', path: r.path, folderRenamed: false })
  })

  it('following, a folder that can’t be renamed is kept and the name still changes', async () => {
    const dir = await logicProject('snow')
    fs.mkdirSync(path.join(path.dirname(dir), 'hannah'))
    expect(renameProject('snow', 'hannah', { folder: 'follow' })).toEqual({
      name: 'hannah', path: dir, folderRenamed: false, folderKept: 'there is already a folder named “hannah” next to it',
    })
    expect(() => renameProject('hannah', 'lena', { folder: 'if-named-after' })).not.toThrow()
  })

  it('refuses, changing nothing, when the folder can’t be renamed and isn’t only following', async () => {
    const dir = await logicProject('snow')
    fs.mkdirSync(path.join(path.dirname(dir), 'hannah'))
    expect(() => renameProject('snow', 'hannah', { folder: 'if-named-after' }))
      .toThrow('The folder can’t be renamed: there is already a folder named “hannah” next to it.')
    expect(getProjectPath('snow')).toBe(dir)
  })

  it('refuses a name another project has, in any case', async () => {
    await logicProject('snow')
    await logicProject('Hannah')
    expect(projectNamed('hannah')).toBe('Hannah')
    expect(projectNamed('hannah', 'Hannah')).toBeNull()
    expect(() => renameProject('snow', 'hannah', { folder: 'keep' })).toThrow('There is already a project named “Hannah”.')
    expect(loadRegistry().snow).toBeDefined()
  })

  it('changes only the case, with versions and the log kept', async () => {
    const dir = await logicProject('snow', { storageMode: 'project' })
    const versions = loadLocalProjectLog('snow').branches[0].commits.length
    const r = renameProject('snow', 'Snow', { folder: 'if-named-after' })
    expect(r).toEqual({ name: 'Snow', path: path.join(path.dirname(dir), 'Snow'), folderRenamed: true })
    expect(loadLocalProjectLog('Snow').branches[0].commits).toHaveLength(versions)
    expect(fs.readdirSync(getLogsDir()).filter((f) => f.endsWith('-Snow.json'))).toHaveLength(1)
    expect(fs.readdirSync(getLogsDir()).filter((f) => f.endsWith('-snow.json'))).toHaveLength(0)
    expect(await unsaved('Snow')).toEqual([])
  })

  it('puts everything back when a step fails', async () => {
    const dir = await logicProject('snow')
    fs.mkdirSync(path.join(getCommitsDir(), 'hannah', 'x'), { recursive: true })
    const before = loadLocalProjectLog('snow')
    expect(() => renameProject('snow', 'hannah', { folder: 'if-named-after', record: { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' } }))
      .toThrow('Versions for “hannah” already exist on this Mac.')
    expect(fs.existsSync(dir)).toBe(true)
    expect(fs.existsSync(path.join(path.dirname(dir), 'hannah'))).toBe(false)
    expect(getProjectPath('snow')).toBe(dir)
    expect(loadLocalProjectLog('snow')).toEqual(before)
    expect(fs.readdirSync(getLogsDir())).toEqual([`${before.id}-snow.json`])
    expect(await unsaved('snow')).toEqual([])
  })

  it('puts the log back when it can’t be moved', async () => {
    await logicProject('snow')
    const before = loadLocalProjectLog('snow')
    const logs = getLogsDir()
    const real = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === path.join(logs, `${before.id}-hannah.json`)) throw new Error('disk says no')
      return real(from, to)
    })
    try {
      expect(() => renameProject('snow', 'hannah', { folder: 'keep', record: { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' } }))
        .toThrow('disk says no')
    } finally {
      spy.mockRestore()
    }
    expect(loadRegistry().snow).toBeDefined()
    expect(loadLocalProjectLog('snow')).toEqual(before)
    expect(fs.readdirSync(logs)).toEqual([`${before.id}-snow.json`])
  })

  it('never renames a DAW file over another file, or one in a subfolder', async () => {
    const dir = await logicProject('snow', { folder: 'hannah' })
    fs.mkdirSync(path.join(dir, 'hannah.logicx'))
    fs.mkdirSync(path.join(dir, 'Bounces'))
    fs.writeFileSync(path.join(dir, 'Bounces', 'snow.als'), 'x')
    renameProject('snow', 'hannah', { folder: 'keep' })
    recordRename('hannah', { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' })
    recordRename('hannah', { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' })
    expect(loadLocalProjectLog('hannah').renames).toHaveLength(1)
    expect(dawFileRenamePlan('hannah')).toEqual([])
    expect(applyDawFileRenames('hannah')).toEqual({ done: [], failed: [] })
    expect(ls(dir)).toEqual(['Audio Files', 'Bounces', 'hannah.logicx', 'snow.logicx'])
  })

  it('never moves a file out of the project folder, whatever a log says', async () => {
    const dir = await logicProject('snow')
    renameProject('snow', 'hannah', { folder: 'keep' })
    // Renames as a tampered hub or Mac could send them: none is a file name.
    const evil = ['../../stolen', '..', 'sub/hannah', '/tmp/stolen', '.hidden'].map((to, i) => ({ from: 'snow', to, at: `2026-12-01T10:00:0${i}Z` }))
    saveProjectLog('hannah', { ...loadLocalProjectLog('hannah'), renames: evil })
    expect(dawFileRenamePlan('hannah')).toEqual([])
    expect(applyDawFileRenames('hannah')).toEqual({ done: [], failed: [] })
    expect(ls(dir)).toEqual(['Audio Files', 'snow.logicx'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('a file set aside as “not the project” stays set aside under its new name', async () => {
    const dir = await logicProject('snow')
    fs.writeFileSync(path.join(dir, 'snow.als'), 'a sketch in another DAW')
    saveProjectLog('snow', { ...loadLocalProjectLog('snow'), ignoredFiles: ['snow.als'] })
    renameProject('snow', 'hannah', { folder: 'keep', record: { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' } })
    expect(applyDawFileRenames('hannah').done).toEqual([{ from: 'snow.als', to: 'hannah.als' }, { from: 'snow.logicx', to: 'hannah.logicx' }])
    // The old name stays listed: a Mac that hasn't renamed its file yet reads the same list.
    expect(loadLocalProjectLog('hannah').ignoredFiles).toEqual(['snow.als', 'hannah.als'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('says which DAW file couldn’t be renamed, and renames it the next time', async () => {
    const dir = await logicProject('snow')
    renameProject('snow', 'hannah', { folder: 'keep', record: { from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' } })
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('file is locked') })
    try {
      expect(applyDawFileRenames('hannah')).toEqual({ done: [], failed: ['Couldn’t rename snow.logicx to hannah.logicx: file is locked'] })
    } finally {
      spy.mockRestore()
    }
    expect(ls(dir)).toEqual(['Audio Files', 'snow.logicx'])
    expect(applyDawFileRenames('hannah').done).toHaveLength(1)
    expect(ls(dir)).toEqual(['Audio Files', 'hannah.logicx'])
  })

  it('waits for a save in flight, so nothing is written under the old name afterwards', async () => {
    await logicProject('snow')
    const logs = getLogsDir()
    const save = commitProject('snow', 'second', 'main', 'max')
    const restore = projectWork('snow', async () => { await new Promise((r) => setTimeout(r, 20)); return 'restored' })
    await projectIdle('snow')
    renameProject('snow', 'hannah', { folder: 'if-named-after' })
    const saved = await save
    expect(await restore).toBe('restored')
    expect(loadLocalProjectLog('hannah').branches[0].commits.map((c: any) => String(c.commit_id))).toContain(String(saved.commitId))
    expect(fs.readdirSync(logs).filter((f) => f.endsWith('.json'))).toEqual([`${loadLocalProjectLog('hannah').id}-hannah.json`])
    expect(fs.readdirSync(getCommitsDir())).toEqual(['hannah'])
    expect(await unsaved('hannah')).toEqual([])
    // Idle again: nothing to wait for, also for a project nothing ever ran on.
    await projectIdle('hannah')
    await projectIdle('never heard of it')
    await expect(projectWork('hannah', () => { throw new Error('fails at once') })).rejects.toThrow('fails at once')
    await projectIdle('hannah')
  })
})

describe('a folder of your own', () => {
  it('is remembered on this Mac', async () => {
    await logicProject('snow')
    expect(isOwnFolder('snow')).toBe(false)
    setOwnFolder('snow', true)
    expect(isOwnFolder('snow')).toBe(true)
    // The note travels with the project through a rename.
    renameProject('snow', 'hannah', { folder: 'keep' })
    expect(isOwnFolder('hannah')).toBe(true)
    setOwnFolder('hannah', false)
    expect(isOwnFolder('hannah')).toBe(false)
    setOwnFolder('gone', true)
    expect(isOwnFolder('gone')).toBe(false)
  })
})

describe('a project on a drive that isn’t connected', () => {
  const drive = path.join(VOLUMES_DIR, 'Studio')
  const unplugged = path.join(MOCK_HOME, 'unplugged-studio')

  it('is told apart from a folder that was deleted', async () => {
    fs.mkdirSync(drive, { recursive: true })
    expect(folderOffline(path.join(drive, 'songs', 'snow'))).toBe(false)
    fs.renameSync(drive, unplugged)
    expect(folderOffline(path.join(drive, 'songs', 'snow'))).toBe(true)
    expect(folderOffline(drive)).toBe(true)
    expect(folderOffline(VOLUMES_DIR)).toBe(false)
    expect(folderOffline(path.join(HOME, 'Music', 'snow'))).toBe(false)
    fs.renameSync(unplugged, drive)
  })

  it('isn’t renamed until the drive is back: its versions are on that drive too', async () => {
    const dir = await logicProject('snow', { parent: path.join(drive, 'songs'), storageMode: 'project' })
    const before = loadLocalProjectLog('snow')
    fs.renameSync(drive, unplugged)
    expect(() => renameProject('snow', 'hannah', { folder: 'if-named-after' }))
      .toThrow('“snow” is on a drive that isn’t connected. Connect it, then rename.')
    expect(getProjectPath('snow')).toBe(dir)
    expect(loadLocalProjectLog('snow')).toEqual(before)
    expect(fs.existsSync(drive)).toBe(false)

    // Nothing is laid out where the drive would be either.
    const first = String(before.branches[0].commits[0].commit_id)
    await expect(rollbackProject('snow', first, undefined, { author: 'max', trash: async () => {} }))
      .rejects.toThrow('“snow” is on a drive that isn’t connected. Connect it, then try again.')
    expect(fs.existsSync(drive)).toBe(false)

    fs.renameSync(unplugged, drive)
    const r = renameProject('snow', 'hannah', { folder: 'if-named-after' })
    expect(r.path).toBe(path.join(drive, 'songs', 'hannah'))
    expect(fs.readdirSync(path.join(r.path, '.dawlabproject', 'commits'))).toEqual(['hannah'])
    expect(await unsaved('hannah')).toEqual([])
  })
})

describe('a rename that was cut short', () => {
  it('is finished from where the log is: nothing looks lost meanwhile', async () => {
    const dir = await logicProject('snow')
    const log = loadLocalProjectLog('snow')
    const versions = log.branches[0].commits.map((c: any) => String(c.commit_id))
    // DAWLab was closed after the folder and the log were renamed, before the versions and the registry.
    const moved = path.join(path.dirname(dir), 'hannah')
    fs.renameSync(dir, moved)
    moveProjectLog('snow', 'hannah', { ...log, name: 'hannah', renames: [{ from: 'snow', to: 'hannah', at: '2026-12-01T10:00:00Z' }] })
    expect(loadRegistry().snow).toBeDefined()
    // Still readable under the name the registry has.
    expect(loadLocalProjectLog('snow').branches[0].commits).toHaveLength(versions.length)

    expect(finishInterruptedRenames()).toEqual([{ from: 'snow', to: 'hannah' }])
    expect(loadRegistry().snow).toBeUndefined()
    expect(loadLocalProjectLog('hannah')).toMatchObject({ name: 'hannah', renames: [{ from: 'snow', to: 'hannah' }] })
    expect(fs.readdirSync(getCommitsDir())).toEqual(['hannah'])
    // The folder renamed before the cut is found by its identity.
    const [found] = findMovedProjects(['hannah'])
    expect(found).toEqual({ name: 'hannah', from: dir, to: moved })
    relinkProject('hannah', moved)
    expect(applyDawFileRenames('hannah').done).toEqual([{ from: 'snow.logicx', to: 'hannah.logicx' }])
    expect(await unsaved('hannah')).toEqual([])
    expect(finishInterruptedRenames()).toEqual([])
  })

  it('never takes the log of another project for it', async () => {
    await logicProject('snow')
    const log = loadLocalProjectLog('snow')
    // A second copy of the same shared project on this Mac carries the same id.
    saveRegistry({ ...loadRegistry(), 'snow (2)': { ...loadRegistry().snow, name: 'snow (2)', path: 'NA' } })
    moveProjectLog('snow', 'snow (2)', { ...log, name: 'snow (2)' })
    expect(loadLocalProjectLog('snow')).toBeNull()
    expect(finishInterruptedRenames()).toEqual([])
    expect(Object.keys(loadRegistry()).sort()).toEqual(['snow', 'snow (2)'])
  })

  it('versions kept next to the project take its name once its folder is found again', async () => {
    const dir = await logicProject('snow', { storageMode: 'project' })
    const elsewhere = path.join(work(), 'moved far away')
    fs.mkdirSync(path.dirname(elsewhere), { recursive: true })
    fs.renameSync(dir, elsewhere)
    // Renamed while its folder couldn't be found: only the name changes.
    expect(renameProject('snow', 'hannah', { folder: 'if-named-after' })).toEqual({ name: 'hannah', path: dir, folderRenamed: false })
    relinkProject('hannah', elsewhere)
    expect(fs.readdirSync(path.join(elsewhere, '.dawlabproject', 'commits'))).toEqual(['hannah'])
    expect(await unsaved('hannah')).toEqual([])
  })

  it('versions of another project in a folder are never taken over', async () => {
    const mine = await logicProject('snow', { storageMode: 'project' })
    const theirs = await logicProject('rain', { storageMode: 'project' })
    // "snow" is pointed at the folder of "rain" by mistake.
    relinkProject('snow', theirs)
    expect(fs.readdirSync(path.join(theirs, '.dawlabproject', 'commits'))).toEqual(['rain'])
    relinkProject('snow', mine)
    expect(fs.readdirSync(path.join(mine, '.dawlabproject', 'commits'))).toEqual(['snow'])
    expect(await unsaved('snow')).toEqual([])
    expect(await unsaved('rain')).toEqual([])
  })
})

describe('finding a folder renamed or moved outside DAWLab', () => {
  it('by its identity on disk, whatever is in it now', async () => {
    const dir = await logicProject('snow')
    fs.rmSync(path.join(dir, 'snow.logicx'), { recursive: true })
    fs.rmSync(path.join(dir, 'Audio Files'), { recursive: true })
    const to = path.join(path.dirname(dir), 'my snow')
    fs.renameSync(dir, to)
    fs.mkdirSync(path.join(path.dirname(dir), 'other'))
    expect(findMovedProjects(['snow'])).toEqual([{ name: 'snow', from: dir, to }])
  })

  it('restoring a version goes into the renamed folder, never a new one with the old name', async () => {
    const dir = await logicProject('snow')
    const first = String(loadLocalProjectLog('snow').branches[0].commits[0].commit_id)
    const to = path.join(path.dirname(dir), 'my snow')
    fs.renameSync(dir, to)
    fs.rmSync(path.join(to, 'Audio Files', 'gtr.wav'))
    await rollbackProject('snow', first, undefined, { author: 'max', trash: async () => {} })
    expect(fs.existsSync(dir)).toBe(false)
    expect(getProjectPath('snow')).toBe(to)
    expect(fs.readFileSync(path.join(to, 'Audio Files', 'gtr.wav'), 'utf8')).toBe('gtr')
  })

  it('by its files when its identity isn’t known, but never when two folders look the same', async () => {
    const dir = await logicProject('snow')
    const parent = path.dirname(dir)
    const { folder_id: _unknown, ...entry } = loadRegistry().snow
    saveRegistry({ ...loadRegistry(), snow: entry })
    fs.renameSync(dir, path.join(parent, 'a'))
    expect(findMovedProjects(['snow'])).toEqual([{ name: 'snow', from: dir, to: path.join(parent, 'a') }])
    fs.cpSync(path.join(parent, 'a'), path.join(parent, 'b'), { recursive: true })
    expect(findMovedProjects(['snow'])).toEqual([])
    // Seen once, it is known from then on.
    fs.rmSync(path.join(parent, 'b'), { recursive: true })
    fs.renameSync(path.join(parent, 'a'), dir)
    rememberFolderIdentities(['snow'])
    fs.renameSync(dir, path.join(parent, 'a'))
    fs.cpSync(path.join(parent, 'a'), path.join(parent, 'b'), { recursive: true })
    expect(findMovedProjects(['snow'])).toEqual([{ name: 'snow', from: dir, to: path.join(parent, 'a') }])
  })
})

describe('the log file', () => {
  it('moves from its old name, also from before logs carried the project id', async () => {
    await logicProject('snow')
    const log = loadLocalProjectLog('snow')
    const logs = getLogsDir()
    fs.renameSync(path.join(logs, `${log.id}-snow.json`), path.join(logs, 'snow.json'))
    moveProjectLog('snow', 'hannah', { ...log, name: 'hannah' })
    expect(fs.readdirSync(logs).sort()).toEqual([`${log.id}-hannah.json`])
  })
})
