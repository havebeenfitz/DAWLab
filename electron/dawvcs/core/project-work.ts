/**
 * Work in flight on a project: a save, a restore, a draft capture. Each reads
 * the project by name, takes its time, and writes under that name when done.
 * A rename waits for all of it with `projectIdle` and then renames without
 * yielding, so nothing is written under the old name afterwards.
 */
const inFlight = new Map<string, Set<Promise<void>>>()

/** Runs `work` as work in flight on the project. */
export function projectWork<T>(projectName: string, work: () => Promise<T>): Promise<T> {
  const job = (async () => work())()
  const settled = job.then(() => undefined, () => undefined)
  const set = inFlight.get(projectName) ?? new Set<Promise<void>>()
  inFlight.set(projectName, set.add(settled))
  void settled.then(() => {
    set.delete(settled)
    if (!set.size && inFlight.get(projectName) === set) inFlight.delete(projectName)
  })
  return job
}

/** Resolves once nothing is in flight on the project. The caller's next lines run before anything new can start. */
export async function projectIdle(projectName: string): Promise<void> {
  for (let set = inFlight.get(projectName); set?.size; set = inFlight.get(projectName)) await Promise.all(set)
}
