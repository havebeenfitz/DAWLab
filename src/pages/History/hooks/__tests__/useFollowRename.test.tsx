import { act, renderHook } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { captureIpcEvents, emitIpc } from '@/components/Sharing/__tests__/ipcTestUtils';
import { useFollowRename } from '../useFollowRename';

captureIpcEvents();

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={[{ pathname: '/history/p1', state: { projectName: 'snow', from: 'library' } }]}>{children}</MemoryRouter>
);
const synced = (result: object) => ({ folderId: 'f1', state: 'synced', result: { pushedVersions: 0, pulledVersions: 0, addedProjects: [], failed: [], ...result } });

function render(projectName: string) {
  const onFolderRenamed = vi.fn();
  const hook = renderHook(() => { useFollowRename(projectName, 'p1', onFolderRenamed); return useLocation(); }, { wrapper });
  return { ...hook, onFolderRenamed };
}

describe('useFollowRename', () => {
  it('stays on the project under its new name', () => {
    const { result, onFolderRenamed } = render('snow');
    act(() => { emitIpc('hub-status', synced({ renamedProjects: [{ from: 'rain', to: 'storm', folderRenamed: true }] })); });
    expect(result.current.state).toEqual({ projectName: 'snow', from: 'library' });
    act(() => { emitIpc('hub-status', synced({ renamedProjects: [{ from: 'snow', to: 'hannah', folderRenamed: true }] })); });
    expect(result.current.pathname).toBe('/history/p1');
    expect(result.current.state).toEqual({ projectName: 'hannah', from: 'library' });
    expect(onFolderRenamed).not.toHaveBeenCalled();
  });

  it('reloads the project when only its folder was renamed', () => {
    const { onFolderRenamed } = render('snow');
    act(() => { emitIpc('hub-status', synced({ renamedFolders: [{ project: 'rain', from: 'x' }] })); });
    expect(onFolderRenamed).not.toHaveBeenCalled();
    act(() => { emitIpc('hub-status', synced({ renamedFolders: [{ project: 'snow', from: 'my snow' }] })); });
    expect(onFolderRenamed).toHaveBeenCalledTimes(1);
  });
});
