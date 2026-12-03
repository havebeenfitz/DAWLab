import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { invokeCalls, mockInvoke } from '@/components/Sharing/__tests__/ipcTestUtils';
import type { ProjectLog } from '@/types/project.types';
import { useProjectPath } from '../useProjectPath';

const log = (name: string) => ({ id: 'p1', name, branches: [] }) as unknown as ProjectLog;

describe('useProjectPath', () => {
  it('asks for the folder of the project the page is on, whatever name its history carries', async () => {
    mockInvoke({ 'get-project-path': (name: string) => (name === 'snow' ? '/Music/snow' : null) });
    const onPathMissing = vi.fn();
    // Renamed to "hannah" for everyone, while this Mac's copy still waits as "snow".
    const history = log('hannah');
    const { result } = renderHook(() => useProjectPath('snow', history, onPathMissing));
    await waitFor(() => expect(result.current).toBe('/Music/snow'));
    expect(invokeCalls('get-project-path')).toEqual([['snow']]);
    expect(onPathMissing).not.toHaveBeenCalled();
  });

  it('asks where the project is when it has no folder yet, and nothing before it is loaded', async () => {
    mockInvoke({ 'get-project-path': () => 'NA' });
    const onPathMissing = vi.fn();
    const history = log('snow');
    const { result, rerender } = renderHook(({ loaded }) => useProjectPath('snow', loaded ? history : null, onPathMissing), { initialProps: { loaded: false } });
    expect(result.current).toBeNull();
    expect(invokeCalls('get-project-path')).toEqual([]);
    rerender({ loaded: true });
    await waitFor(() => expect(onPathMissing).toHaveBeenCalledTimes(1));
    expect(result.current).toBe('NA');
  });
});
