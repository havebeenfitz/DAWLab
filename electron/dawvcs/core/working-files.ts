/**
 * A version's files under the names they have in the project folder today:
 * a DAW file named after a former project name takes the current one (see
 * shared/renames.ts). Use it wherever a version meets the project folder:
 * comparing, restoring, showing its files. Syncing uses the stored names.
 */
import { getCommitFileMap } from './commits'
import { loadLocalProjectLog } from './log'
import { getCommitsDir } from './constants'
import { aliasFileMap, cleanRenames, followedRenames, type ProjectRename } from '../../../shared/renames'
import type { FileMapEntry } from '../types'

/**
 * The renames the project's folder on this Mac has taken, oldest first: none
 * when its log can't be read, and none yet of a rename this Mac still has to follow.
 */
export function projectRenames(projectName: string, log?: { renames?: unknown } | null): ProjectRename[] {
  try {
    return followedRenames(cleanRenames((log === undefined ? loadLocalProjectLog(projectName) : log)?.renames), projectName)
  } catch {
    return []
  }
}

export function getWorkingFileMap(
  projectName: string,
  commitId: string,
  commitsDir: string = getCommitsDir(),
  renames: ProjectRename[] = projectRenames(projectName),
): FileMapEntry[] {
  return aliasFileMap(getCommitFileMap(projectName, commitId, commitsDir), renames)
}
