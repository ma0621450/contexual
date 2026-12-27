import { describe, expect, it } from 'vitest';
import {
  buildFolderTreeRows,
  visibleFolderTreeRows,
} from './drive-folder-tree';

describe('drive-folder-tree', () => {
  const folders = [
    { id: 'a', name: 'Alpha', parentId: null },
    { id: 'b', name: 'Beta', parentId: 'a' },
    { id: 'c', name: 'Charlie', parentId: 'b' },
    { id: 'd', name: 'Delta', parentId: null },
  ];

  it('orders folders as a tree with depths', () => {
    const rows = buildFolderTreeRows(folders);
    expect(rows.map((row) => ({ id: row.id, depth: row.depth }))).toEqual([
      { id: 'a', depth: 0 },
      { id: 'b', depth: 1 },
      { id: 'c', depth: 2 },
      { id: 'd', depth: 0 },
    ]);
    expect(rows.find((row) => row.id === 'a')?.hasChildren).toBe(true);
    expect(rows.find((row) => row.id === 'd')?.hasChildren).toBe(false);
  });

  it('hides nested rows until parents are expanded', () => {
    const rows = buildFolderTreeRows(folders);
    expect(visibleFolderTreeRows(rows, new Set()).map((row) => row.id)).toEqual(
      ['a', 'd'],
    );
    expect(
      visibleFolderTreeRows(rows, new Set(['a'])).map((row) => row.id),
    ).toEqual(['a', 'b', 'd']);
    expect(
      visibleFolderTreeRows(rows, new Set(['a', 'b'])).map((row) => row.id),
    ).toEqual(['a', 'b', 'c', 'd']);
  });
});
