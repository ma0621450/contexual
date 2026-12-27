export type DriveFolderNode = {
  id: string;
  name: string;
  parentId?: string | null;
};

export type DriveFolderTreeRow = {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  hasChildren: boolean;
};

/**
 * Flatten folders into a tree order. Roots are folders whose parent is missing
 * from the set (top-level in this snapshot), not every nested folder as a peer.
 */
export function buildFolderTreeRows(
  folders: DriveFolderNode[],
): DriveFolderTreeRow[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const children = new Map<string | null, DriveFolderNode[]>();

  for (const folder of folders) {
    const parentId =
      folder.parentId && byId.has(folder.parentId) ? folder.parentId : null;
    const list = children.get(parentId) ?? [];
    list.push(folder);
    children.set(parentId, list);
  }

  for (const list of children.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const rows: DriveFolderTreeRow[] = [];

  function walk(parentId: string | null, depth: number) {
    const list = children.get(parentId) ?? [];
    for (const folder of list) {
      const kids = children.get(folder.id) ?? [];
      rows.push({
        id: folder.id,
        name: folder.name,
        parentId: parentId,
        depth,
        hasChildren: kids.length > 0,
      });
      walk(folder.id, depth + 1);
    }
  }

  walk(null, 0);
  return rows;
}

/** Visible rows given which parents are expanded. Roots always visible. */
export function visibleFolderTreeRows(
  rows: DriveFolderTreeRow[],
  expandedIds: Set<string>,
): DriveFolderTreeRow[] {
  const visible: DriveFolderTreeRow[] = [];
  const parentExpanded = new Map<string, boolean>();

  for (const row of rows) {
    const parentId = row.parentId;
    const canShow =
      parentId === null ||
      (expandedIds.has(parentId) &&
        (parentExpanded.get(parentId) ?? true));

    if (!canShow) {
      parentExpanded.set(row.id, false);
      continue;
    }

    visible.push(row);
    parentExpanded.set(
      row.id,
      row.hasChildren ? expandedIds.has(row.id) : true,
    );
  }

  return visible;
}
