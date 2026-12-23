/**
 * Groups. An item names the groups it is in, the outermost first. Items of one group lie next
 * to each other, so a group has one place in the order of the page.
 */
import { onPage, type Item, type Scene } from './scene.js';

export const mostGroupDepth = 8;

const inside = (item: Item, path: readonly string[]): boolean =>
  path.every((id, depth) => item.groups?.[depth] === id);

/** Consecutive items that are one thing at this depth: a whole group, or a single item. */
export function units(items: readonly Item[], depth = 0): Item[][] {
  const found: Item[][] = [];
  const at = new Map<string, Item[]>();
  for (const item of items) {
    const group = item.groups?.[depth];
    const key = group === undefined ? undefined : item.groups!.slice(0, depth + 1).join('/');
    const known = key === undefined ? undefined : at.get(key);
    if (known) known.push(item);
    else {
      const unit = [item];
      found.push(unit);
      if (key !== undefined) at.set(key, unit);
    }
  }
  return found;
}

/** Brings the members of every group together, where its first one lies. */
export function gather(items: readonly Item[], depth = 0): Item[] {
  if (!items.some((item) => (item.groups?.length ?? 0) > depth)) return [...items];
  return units(items, depth).flatMap((unit) =>
    unit[0]!.groups?.[depth] === undefined ? unit : gather(unit, depth + 1),
  );
}

/** A group of one is no group. */
export function tidyGroups(items: readonly Item[]): Item[] {
  const members = new Map<string, number>();
  for (const item of items)
    for (const id of item.groups ?? []) members.set(id, (members.get(id) ?? 0) + 1);
  return items.map((item) => {
    if (!item.groups?.some((id) => members.get(id)! < 2)) return item;
    const groups = item.groups.filter((id) => members.get(id)! > 1);
    const next = { ...item, groups };
    if (!groups.length) delete (next as { groups?: string[] }).groups;
    return next;
  });
}

/** Everything that moves together with these items, seen from inside the groups of `path`. */
export function wholeUnits(
  items: readonly Item[],
  ids: ReadonlySet<string>,
  path: readonly string[] = [],
): Item[][] {
  return units(items, path.length).filter((unit) =>
    unit.some((item) => ids.has(item.id) && inside(item, path)),
  );
}

function withItems(scene: Scene, pageId: string, change: (items: Item[]) => Item[] | undefined) {
  return onPage(scene, pageId, (page) => {
    const items = change(page.items);
    return items ? { ...page, items } : page;
  });
}

/** Makes one group out of what is picked. It takes the place of its topmost part. */
export function groupItems(
  scene: Scene,
  pageId: string,
  ids: ReadonlySet<string>,
  id: string,
  path: readonly string[] = [],
): Scene {
  return withItems(scene, pageId, (items) => {
    const picked = wholeUnits(items, ids, path);
    if (picked.length < 2 || path.length >= mostGroupDepth) return undefined;
    const members = picked.flat();
    if (members.some((item) => (item.groups?.length ?? 0) >= mostGroupDepth)) return undefined;
    const gone = new Set(members);
    const rest = items.filter((item) => !gone.has(item));
    const top = items.indexOf(members.at(-1)!);
    const at = top + 1 - members.length;
    const joined = members.map((item) => ({
      ...item,
      groups: (item.groups ?? []).toSpliced(path.length, 0, id),
    }));
    return tidyGroups(rest.toSpliced(Math.max(0, at), 0, ...joined));
  });
}

export function ungroupItems(
  scene: Scene,
  pageId: string,
  ids: ReadonlySet<string>,
  path: readonly string[] = [],
): Scene {
  return withItems(scene, pageId, (items) => {
    const gone = new Set(
      wholeUnits(items, ids, path).flatMap((unit) => unit[0]!.groups?.[path.length] ?? []),
    );
    if (!gone.size) return undefined;
    return items.map((item) => {
      if (!item.groups?.some((id) => gone.has(id))) return item;
      const groups = item.groups.filter((id) => !gone.has(id));
      const next = { ...item, groups };
      if (!groups.length) delete (next as { groups?: string[] }).groups;
      return next;
    });
  });
}

/** Copies are in groups of their own, inside the groups of `path`. */
export function regroup(
  items: readonly Item[],
  newId: () => string,
  path: readonly string[] = [],
): Item[] {
  const renamed = new Map<string, string>();
  return items.map((item) => {
    const own = (item.groups ?? []).map((id) => {
      let next = renamed.get(id);
      if (!next) renamed.set(id, (next = newId()));
      return next;
    });
    const groups = [...path, ...own].slice(0, mostGroupDepth);
    const next = { ...item, groups };
    if (!groups.length) delete (next as { groups?: string[] }).groups;
    return next;
  });
}
