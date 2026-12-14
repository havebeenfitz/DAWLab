// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const spaces = vi.hoisted(() => ({
  listLocalSpaces: vi.fn(),
  getSpaceForProject: vi.fn(),
  syncSpace: vi.fn(),
  syncSharedProject: vi.fn(),
  setSyncStopped: vi.fn(),
}))
vi.mock('../spaces-client', () => spaces)

import { withCancel } from '../cancel'
import { requestSpaceSync, requestManualSpaceSync, pauseSpaceSync, cancelSpaceSync, LOOP_LIMIT, SLOW_MS, requestProjectSync, requestSharedProjectSync, syncAllSpaces, startAutoSync, stopAutoSync, whileFolderIdle, type SyncStatus } from '../auto-sync'

const okResult = (folderId: string, extra: Record<string, unknown> = {}) => ({
  folderId, pushedVersions: 1, pulledVersions: 2, addedProjects: ['Lodge'], uploadedProjects: [], failed: [],
  space: { folderId, lastSync: '2026-02-01T10:00:00.000Z' }, ...extra,
})

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('auto-sync', () => {
  let statuses: SyncStatus[]

  beforeEach(() => {
    vi.useFakeTimers()
    statuses = []
    spaces.listLocalSpaces.mockReset().mockReturnValue([])
    spaces.getSpaceForProject.mockReset().mockReturnValue(null)
    spaces.syncSpace.mockReset()
    spaces.setSyncStopped.mockReset()
    startAutoSync((s) => statuses.push(s))
  })

  afterEach(() => {
    stopAutoSync()
    vi.useRealTimers()
  })

  it('reports syncing, progress and the result', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string, onProgress: (m: string) => void) => {
      onProgress('Syncing Snow...')
      return okResult(folderId)
    })
    const result = await requestSpaceSync('f1')
    expect(result?.pulledVersions).toBe(2)
    expect(statuses.map((s) => s.state)).toEqual(['syncing', 'syncing', 'synced'])
    expect(statuses[1].message).toBe('Syncing Snow...')
    expect(statuses[2]).toMatchObject({ folderId: 'f1', lastSync: '2026-02-01T10:00:00.000Z', result: { addedProjects: ['Lodge'] } })
  })

  it('reports projects that failed as an error, without throwing', async () => {
    spaces.syncSpace.mockResolvedValue(okResult('f1', { failed: [{ project: 'Snow', error: 'disk full' }] }))
    await requestSpaceSync('f1')
    expect(statuses.at(-1)).toMatchObject({ state: 'error', error: 'Snow: disk full' })
  })

  it('turns a failed sync into an error status and resolves to null', async () => {
    spaces.syncSpace.mockRejectedValue(new Error('You no longer have access'))
    await expect(requestSpaceSync('f1')).resolves.toBeNull()
    expect(statuses.at(-1)).toMatchObject({ state: 'error', error: 'You no longer have access' })
  })

  it('runs one sync per folder and queues exactly one more while it runs', async () => {
    const first = deferred<ReturnType<typeof okResult>>()
    spaces.syncSpace.mockReturnValueOnce(first.promise).mockResolvedValue(okResult('f1'))
    const a = requestSpaceSync('f1')
    const b = requestSpaceSync('f1')
    const c = requestSpaceSync('f1')
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    expect(b).toBe(a)
    expect(c).toBe(a)
    first.resolve(okResult('f1'))
    await a
    await vi.waitFor(() => expect(spaces.syncSpace).toHaveBeenCalledTimes(2))
  })

  it('syncs different folders in parallel', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    spaces.listLocalSpaces.mockReturnValue([{ folderId: 'f1' }, { folderId: 'f2' }])
    await syncAllSpaces()
    expect(spaces.syncSpace.mock.calls.map((c) => c[0]).sort()).toEqual(['f1', 'f2'])
  })

  it('syncs the folder a saved project is in, and nothing for unshared projects', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    await expect(requestProjectSync('Loose')).resolves.toBeNull()
    expect(spaces.syncSpace).not.toHaveBeenCalled()

    spaces.getSpaceForProject.mockReturnValue({ folderId: 'f9' })
    await requestProjectSync('Snow')
    expect(spaces.syncSpace).toHaveBeenCalledWith('f9', expect.any(Function))
  })

  it('syncs every folder once shortly after start, and never again on its own', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    spaces.listLocalSpaces.mockReturnValue([{ folderId: 'f1' }])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
  })

  it('runs a one-project pull after a folder sync that is already running, never alongside it', async () => {
    const folder = deferred<ReturnType<typeof okResult>>()
    const order: string[] = []
    spaces.getSpaceForProject.mockReturnValue({ folderId: 'f1' })
    spaces.syncSpace.mockImplementation(() => folder.promise.then((r) => { order.push('folder'); return r }))
    spaces.syncSharedProject.mockImplementation(async () => { order.push('project'); return { pulledVersions: 2, pushedVersions: 0 } })
    void requestSpaceSync('f1')
    const pull = requestSharedProjectSync('Snow')
    await Promise.resolve()
    expect(spaces.syncSharedProject).not.toHaveBeenCalled()
    folder.resolve(okResult('f1'))
    await expect(pull).resolves.toEqual({ pulledVersions: 2, pushedVersions: 0 })
    expect(order).toEqual(['folder', 'project'])
  })

  it('runs a rename only once the folder’s sync is done, and holds the next sync back until the rename is', async () => {
    const order: string[] = []
    const first = deferred<ReturnType<typeof okResult>>()
    spaces.syncSpace.mockImplementationOnce(() => first.promise.then((r) => { order.push('sync 1'); return r }))
      .mockImplementation(async (folderId: string) => { order.push('sync 2'); return okResult(folderId) })
    void requestSpaceSync('f1')
    const rename = deferred<string>()
    const job = whileFolderIdle('f1', () => { order.push('rename starts'); return rename.promise })
    await Promise.resolve()
    expect(order).toEqual([])
    first.resolve(okResult('f1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['sync 1', 'rename starts'])
    // A change event arrives during the rename: its sync waits, then runs.
    void requestSpaceSync('f1')
    await vi.advanceTimersByTimeAsync(0)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    rename.resolve('hannah')
    await expect(job).resolves.toBe('hannah')
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['sync 1', 'rename starts', 'sync 2'])
  })

  it('lets the folder sync again after a rename that failed, and runs at once for a project that isn’t shared', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    await expect(whileFolderIdle('f1', async () => { throw new Error('name taken') })).rejects.toThrow('name taken')
    await expect(whileFolderIdle('f1', () => { throw new Error('thrown at once') })).rejects.toThrow('thrown at once')
    await requestSpaceSync('f1')
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    await expect(whileFolderIdle(undefined, async () => 'done')).resolves.toBe('done')
  })

  it('passes errors of a one-project pull to the caller', async () => {
    spaces.getSpaceForProject.mockReturnValue(null)
    spaces.syncSharedProject.mockRejectedValue(new Error('offline'))
    await expect(requestSharedProjectSync('Loose')).rejects.toThrow('offline')
  })

  it('tries a failed sync again with growing waits, and stops once it works', async () => {
    spaces.syncSpace.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (folderId: string) => okResult(folderId))
    await requestSpaceSync('f1')
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(3)
  })

  it('does not retry when the hub closed access', async () => {
    spaces.syncSpace.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }))
    await requestSpaceSync('f1')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
  })

  it('slows a folder that is asked to sync over and over, and says so', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    for (let i = 0; i <= LOOP_LIMIT; i++) {
      await requestSpaceSync('f1')
      await vi.advanceTimersByTimeAsync(2_000)
    }
    // The ask that tips it over already waits.
    expect(spaces.syncSpace).toHaveBeenCalledTimes(LOOP_LIMIT)
    expect(statuses.at(-1)).toMatchObject({ folderId: 'f1', looping: true })
    // More asks while looping: nothing now, one sync after the slow interval.
    for (let i = 0; i < 10; i++) await requestSpaceSync('f1')
    expect(spaces.syncSpace).toHaveBeenCalledTimes(LOOP_LIMIT)
    await vi.advanceTimersByTimeAsync(SLOW_MS)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(LOOP_LIMIT + 1)
  })

  it('Stop syncing holds automatic syncs until Sync now', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    for (let i = 0; i <= LOOP_LIMIT; i++) await requestSpaceSync('f1')
    const before = spaces.syncSpace.mock.calls.length
    pauseSpaceSync('f1')
    expect(statuses.at(-1)).toMatchObject({ paused: true, looping: true })
    await requestSpaceSync('f1')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(before)
    await requestManualSpaceSync('f1')
    expect(spaces.syncSpace).toHaveBeenCalledTimes(before + 1)
    expect(statuses.at(-1)?.paused).toBeUndefined()
    expect(statuses.at(-1)?.looping).toBeUndefined()
  })

  it('a few syncs a minute are normal', async () => {
    spaces.syncSpace.mockImplementation(async (folderId: string) => okResult(folderId))
    for (let i = 0; i < LOOP_LIMIT; i++) await requestSpaceSync('f1')
    expect(statuses.some((s) => s.looping)).toBe(false)
  })

  it('Cancel stops the transfer running now and holds syncs, also after a restart, until Sync now', async () => {
    // A sync whose transfer only ends when it is cancelled, like a big upload.
    spaces.syncSpace.mockImplementation((folderId: string) => new Promise((resolve, reject) => {
      const signal = withCancel(new AbortController().signal)
      signal.addEventListener('abort', () => reject(signal.reason))
      void folderId
    }))
    const job = requestSpaceSync('f1')
    await vi.advanceTimersByTimeAsync(0)
    await cancelSpaceSync('f1')
    await expect(job).resolves.toBeNull()
    expect(spaces.setSyncStopped).toHaveBeenCalledWith('f1', true)
    expect(statuses.at(-1)).toMatchObject({ folderId: 'f1', paused: true })
    expect(statuses.some((s) => s.state === 'error')).toBe(false)

    // No retry, no automatic sync.
    spaces.syncSpace.mockReset().mockImplementation(async (folderId: string) => okResult(folderId))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await requestSpaceSync('f1')
    expect(spaces.syncSpace).not.toHaveBeenCalled()

    // DAWLab started again: the folder is still stopped.
    stopAutoSync()
    spaces.listLocalSpaces.mockReturnValue([{ folderId: 'f1', syncStopped: true, lastSync: '2026-02-01T10:00:00.000Z' }])
    startAutoSync((st) => statuses.push(st))
    expect(statuses.at(-1)).toMatchObject({ folderId: 'f1', paused: true })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(spaces.syncSpace).not.toHaveBeenCalled()

    // Sync now lifts it.
    await requestManualSpaceSync('f1')
    expect(spaces.setSyncStopped).toHaveBeenCalledWith('f1', false)
    expect(spaces.syncSpace).toHaveBeenCalledTimes(1)
    expect(statuses.at(-1)?.paused).toBeUndefined()
  })
})
