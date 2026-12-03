// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  aliasFileMap, cleanRenames, followedRenames, isDawFileName, mergeRenames, nextRename, numberedName, projectNameProblem,
  renamedDawFile, type ProjectRename,
} from '../renames'

const r = (from: string, to: string, at: string): ProjectRename => ({ from, to, at })
const snowToHannah = r('snow', 'hannah', '2026-12-01T10:00:00Z')
const hannahToLena = r('hannah', 'lena', '2026-12-02T10:00:00Z')
const paths = (entries: Array<{ path: string }>) => entries.map((e) => e.path)

describe('project renames', () => {
  const at = '2026-11-30T09:00:00.000Z'

  it('keeps only well-formed renames, each once, oldest first', () => {
    expect(cleanRenames(null)).toEqual([])
    expect(cleanRenames({ from: 'a', to: 'b', at })).toEqual([])
    expect(cleanRenames([
      hannahToLena, snowToHannah, { ...snowToHannah }, null, 'x', { from: 'a', to: 'a', at }, { from: 'a', to: 3, at },
      { from: '', to: 'b', at }, { from: 'a', to: 'b' }, { from: 'a'.repeat(121), to: 'b', at },
      { from: 'a', to: 'b', at, extra: 'dropped' },
    ])).toEqual([r('a', 'b', at), snowToHannah, hannahToLena])
  })

  it('drops a rename whose name could point outside the project folder, or whose time isn’t one', () => {
    for (const bad of ['../evil', '..', 'a/b', 'a\\b', '.hidden', 'a:b', 'a\u0000b', '/etc/passwd']) {
      expect(cleanRenames([r('snow', bad, at)]), bad).toEqual([])
      expect(cleanRenames([r(bad, 'snow', at)]), bad).toEqual([])
    }
    for (const time of ['1', '2026-12-03', 'yesterday', '2026-12-03T10:00:00', '9999']) {
      expect(cleanRenames([r('snow', 'hannah', time)]), time).toEqual([])
    }
  })

  it('reads names the same however a Mac spells their accents', () => {
    const composed = 'caf\u00e9', decomposed = 'cafe\u0301'
    expect(cleanRenames([r(decomposed, 'bar', at)])).toEqual([r(composed, 'bar', at)])
    expect(cleanRenames([r(decomposed, 'bar', at), r(composed, 'bar', at)])).toHaveLength(1)
    // A file Finder spelled its own way still follows, and comes back spelled like the project.
    expect(renamedDawFile(`${decomposed}.logicx`, [r(composed, 'bar', at)])).toBe('bar.logicx')
    expect(renamedDawFile(`${decomposed}.logicx`, [snowToHannah])).toBe(`${decomposed}.logicx`)
    expect(followedRenames([r('snow', composed, at)], decomposed)).toHaveLength(1)
  })

  it('says why a name can’t be a project name', () => {
    for (const ok of ['hannah', 'Snow (2)', 'caf\u00e9 demo', 'a.b', 'x'.repeat(120)]) expect(projectNameProblem(ok), ok).toBeNull()
    for (const bad of ['', '.x', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\nb', 'x'.repeat(121)]) {
      expect(projectNameProblem(bad), bad).toEqual(expect.any(String))
    }
  })

  it('times a new rename after the last one, whatever the clocks say', () => {
    const now = new Date('2026-12-03T10:00:00.000Z')
    expect(nextRename(undefined, 'a', 'b', now)).toEqual(r('a', 'b', '2026-12-03T10:00:00.000Z'))
    expect(nextRename([snowToHannah], 'hannah', 'lena', now).at).toBe('2026-12-03T10:00:00.000Z')
    // The last rename was stamped by a clock running ahead: the new one still sorts after it.
    const ahead = r('snow', 'hannah', '2027-01-01T00:00:00.000Z')
    const next = nextRename([ahead], 'hannah', 'lena', now)
    expect(next.at).toBe('2027-01-01T00:00:00.001Z')
    expect(cleanRenames([next, ahead])).toEqual([ahead, next])
  })

  it('merges two lists without losing a rename from either', () => {
    expect(mergeRenames([hannahToLena], [snowToHannah, hannahToLena])).toEqual([snowToHannah, hannahToLena])
    expect(mergeRenames(undefined, 'junk')).toEqual([])
  })

  it('tells DAW project files by extension, in any case', () => {
    for (const name of ['a.logicx', 'a.LOGICX', 'a.als', 'a.flp', 'a.rpp', 'a.ptx']) {
      expect(isDawFileName(name)).toBe(true)
    }
    for (const name of ['a.wav', 'logicx', '.logicx', 'a.logicx.zip', 'Audio Files']) expect(isDawFileName(name)).toBe(false)
  })

  it('follows a DAW file through every rename, and leaves other files alone', () => {
    expect(renamedDawFile('snow.logicx', [snowToHannah, hannahToLena])).toBe('lena.logicx')
    expect(renamedDawFile('snow.logicx', [hannahToLena])).toBe('snow.logicx')
    expect(renamedDawFile('snow.wav', [snowToHannah])).toBe('snow.wav')
    expect(renamedDawFile('snow backup.logicx', [snowToHannah])).toBe('snow backup.logicx')
    expect(renamedDawFile('snow.logicx', [snowToHannah, r('hannah', 'snow', '2026-12-03')])).toBe('snow.logicx')
    // A name that isn't a file name is never taken, even from a list nobody cleaned.
    expect(renamedDawFile('snow.logicx', [r('snow', '../../evil', '2026-12-03')])).toBe('snow.logicx')
    expect(renamedDawFile('snow.logicx', [r('snow', 'a/b', '2026-12-03')])).toBe('snow.logicx')
  })

  it('shows a version’s files under today’s names, inside packages too', () => {
    const version = [
      { path: 'snow.logicx/Alternatives/000/ProjectData', hash: '1' },
      { path: 'Audio Files/snow.logicx.wav', hash: '2' },
      { path: 'snow.als', hash: '3' },
      { path: 'Bounces/snow.logicx', hash: '4' },
    ]
    expect(paths(aliasFileMap(version, [snowToHannah]))).toEqual([
      'hannah.logicx/Alternatives/000/ProjectData', 'Audio Files/snow.logicx.wav', 'hannah.als', 'Bounces/snow.logicx',
    ])
    expect(aliasFileMap(version, [snowToHannah])[0].hash).toBe('1')
    expect(aliasFileMap(version, [])).toBe(version)
  })

  it('never takes over a name the version already uses for another file', () => {
    const version = [{ path: 'snow.logicx/a', hash: '1' }, { path: 'hannah.logicx/a', hash: '2' }]
    expect(paths(aliasFileMap(version, [snowToHannah]))).toEqual(['snow.logicx/a', 'hannah.logicx/a'])
  })

  it('numbers a copy whose name is taken', () => {
    expect(numberedName('hannah', 1)).toBe('hannah')
    expect(numberedName('hannah', 2)).toBe('hannah (2)')
  })

  it('applies only the renames a copy has followed', () => {
    const all = [snowToHannah, hannahToLena]
    expect(followedRenames(all, 'lena')).toEqual(all)
    expect(followedRenames(all, 'lena (2)')).toEqual(all)
    expect(followedRenames(all, 'hannah')).toEqual([snowToHannah]) // still waiting for "lena"
    expect(followedRenames(all, 'snow')).toEqual([]) // hasn't followed any yet
    expect(followedRenames(all, 'snow (2)')).toEqual([])
    expect(followedRenames(all, 'lena (x)')).toEqual([])
    expect(followedRenames(all, 'lena(2)')).toEqual([])
    const back = [snowToHannah, r('hannah', 'snow', '2026-12-02T10:00:00Z')]
    expect(followedRenames(back, 'snow')).toEqual(back)
    // A numbered copy renamed to the plain name hasn't followed until it carries that name.
    const unnumbered = [r('demo (2)', 'demo', '2026-12-02T10:00:00Z')]
    expect(followedRenames(unnumbered, 'demo (2)')).toEqual([])
    expect(followedRenames(unnumbered, 'demo')).toEqual(unnumbered)
  })
})
