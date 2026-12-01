import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { PreviewBar } from '../PreviewBar';
import { getABItems, clearAB } from '@/pages/ABPlayer/abStore';

const commit = { commit_id: 'c2', message: 'louder chorus', preview_file: 'abc', timestamp: '2', author: 'max' } as never;
const player = { isPlaying: false, handleRewind: vi.fn(), handleTogglePlay: vi.fn(), audioRef: { current: null }, progressContainerRef: { current: null } } as never;
const upload = { isDraggingFile: false, isUploadingPreview: false } as never;

describe('PreviewBar', () => {
  it('offers a labelled Compare versions button that does not toggle playback', () => {
    const onCompare = vi.fn();
    render(<MemoryRouter><PreviewBar activeCommit={commit} versionNumber={2} player={player} upload={upload} canCompare onCompare={onCompare} /></MemoryRouter>);
    const button = screen.getByRole('button', { name: 'Compare versions' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onCompare).toHaveBeenCalledTimes(1);
    expect((player as { handleTogglePlay: ReturnType<typeof vi.fn> }).handleTogglePlay).not.toHaveBeenCalled();
  });

  it('explains why it is off when no other version has a preview', () => {
    render(<MemoryRouter><PreviewBar activeCommit={commit} versionNumber={2} player={player} upload={upload} canCompare={false} onCompare={vi.fn()} /></MemoryRouter>);
    const button = screen.getByRole('button', { name: 'Compare versions' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Attach a preview to another version to compare them');
  });

  it('adds the preview to the A/B player, then offers to open it', () => {
    clearAB();
    render(<MemoryRouter><PreviewBar activeCommit={commit} versionNumber={2} player={player} upload={upload} canCompare onCompare={vi.fn()} projectName="snow" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Add to A/B' }));
    expect(getABItems()).toEqual([
      { id: 'preview:snow:c2', kind: 'preview', project: 'snow', commitId: 'c2', previewFile: 'abc', label: 'snow · Version 2 · louder chorus' },
    ]);
    expect(screen.getByRole('button', { name: 'In A/B' })).toBeInTheDocument();
    expect((player as { handleTogglePlay: ReturnType<typeof vi.fn> }).handleTogglePlay).not.toHaveBeenCalled();
    clearAB();
  });
});
