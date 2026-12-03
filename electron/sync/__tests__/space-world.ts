/**
 * A small world for shared-folder tests: an in-process hub, an owner who shares
 * Library folder "Album" with one Logic project, and members who join it.
 * Each test file mocks os and constants to a temporary home (see spaces-rename.test.ts).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import type { AddressInfo } from 'net'
import { setUsername } from '../../dawvcs/core/constants'
import { getUserConfigManager } from '../../dawvcs/core/config'
import { initProject } from '../../dawvcs/operations/init'
import { commitProject } from '../../dawvcs/operations/commit'
import { loadLocalProjectLog } from '../../dawvcs/core/log'
import { loadRegistry } from '../../dawvcs/core/registry'
import { getUnsavedChanges } from '../../dawvcs/operations/discard'
import { saveHubSettings } from '../hub-client'
import { shareFolder, syncSpace, joinSpace, createInvite, changeMemberRole, getSpaceDetails, type SpaceSyncResult } from '../spaces-client'
import { createHub } from '../../../server/src/app.ts'
import { FsStorage } from '../../../server/src/storage.ts'

export const KEY = 'secret-key-for-rename-tests'
let server: http.Server | null = null
export let hubUrl = ''
/** Where projects are made, in the (mocked) home folder. */
export const workDir = () => path.join(os.homedir(), 'work')

export async function startHub() {
  server = http.createServer(createHub({ storage: new FsStorage(path.join(os.homedir(), 'hub-data')), createKey: KEY }))
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

export function stopHub() {
  server?.close()
  server = null
}

/** A Logic project as Logic saves it: a folder with the .logicx package and Audio Files next to it. */
export function logicProject(dir: string, name: string, take = 'take 1') {
  fs.mkdirSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000'), { recursive: true })
  fs.writeFileSync(path.join(dir, `${name}.logicx`, 'Alternatives', '000', 'ProjectData'), `${name} data`)
  fs.writeFileSync(path.join(dir, `${name}.logicx`, 'Resources', 'ProjectInformation.plist').replace('/Resources/', '/'), 'info')
  fs.mkdirSync(path.join(dir, 'Audio Files'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'Audio Files', 'gtr.wav'), take)
}

export const ls = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n !== '.dawlabproject').sort() : null)
export const unsaved = async (name: string) => (await getUnsavedChanges(name)).changes.map((c) => `${c.kind} ${c.path}`)
export const commitIds = (name: string) =>
  loadLocalProjectLog(name).branches.flatMap((b: any) => b.commits).map((c: any) => String(c.commit_id))
export const projectId = (name: string) => String(loadRegistry()[name].project_id)
export const quiet = (r: SpaceSyncResult) => ({ failed: r.failed, added: r.addedProjects })

/**
 * The owner shares Library folder "Album" with one Logic project "snow"; `members` join as editors.
 * `roots` puts the owner's project or the members' copies somewhere else than the work folder (on a drive).
 */
export async function world(
  tag: string, members: string[] = ['bob'], storageMode: 'home' | 'project' = 'project', folderName = 'snow',
  roots: { owner?: string; members?: string } = {},
) {
  const owner = `${tag}-max`
  // A drive for the members' copies is there (plugged in) when they join.
  if (roots.members) fs.mkdirSync(roots.members, { recursive: true })
  setUsername(owner)
  saveHubSettings({ hubUrl, hubKey: KEY })
  const dir = path.join(roots.owner ?? workDir(), tag, owner, folderName)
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
    joined[m] = (await joinSpace(code, path.join(roots.members ?? workDir(), tag, user))).folderId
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

