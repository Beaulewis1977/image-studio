// Lineage: how images came from each other (an edit's result has the edited
// image as its parent). The tree for an image: up to its root (the first
// image, or the photo you attached), then every image made from that root.

import { assetSource, type Asset } from '@shared/entities'
import type { LineageNode, LineageTree } from '@shared/edits'

/** The most images a tree shows (a guard against pathological data). */
const MAX_NODES = 500

export function parentOf(a: Asset): string | null {
  return a.lineage?.parentId ?? a.parentId ?? null
}

export function lineageTree(assets: Asset[], id: string): LineageTree | null {
  const byId = new Map(assets.map((a) => [a.id, a]))
  const start = byId.get(id)
  if (!start) return null
  // Copies the app made to send (without location, PNG, smaller) aren't shown:
  // edits record the image you picked, never its copy.
  const shown = (a: Asset): boolean => {
    const s = assetSource(a)
    return (s === 'generated' || s === 'upload') && !a.derivedFrom
  }
  const first = start.derivedFrom ? byId.get(start.derivedFrom.assetId) : start
  if (!first || !shown(first)) return null
  const path: string[] = [first.id]
  const seen = new Set(path)
  let cur = first
  for (;;) {
    const p = parentOf(cur)
    const next = p ? byId.get(p) : undefined
    if (!next || seen.has(next.id) || !shown(next)) break
    path.unshift(next.id)
    seen.add(next.id)
    cur = next
  }
  const children = new Map<string, Asset[]>()
  for (const a of assets) {
    if (!shown(a)) continue
    const p = parentOf(a)
    if (!p || p === a.id) continue
    const list = children.get(p) ?? []
    list.push(a)
    children.set(p, list)
  }
  let count = 0
  const visited = new Set<string>()
  const node = (a: Asset): LineageNode => {
    count++
    visited.add(a.id)
    const kids = (children.get(a.id) ?? [])
      .filter((c) => !visited.has(c.id))
      .sort((x, y) => x.createdAt - y.createdAt)
    const out: LineageNode = {
      assetId: a.id,
      name: a.name,
      ...(a.lineage?.kind ? { kind: a.lineage.kind } : {}),
      source: assetSource(a) === 'upload' ? 'upload' : 'generated',
      createdAt: a.createdAt,
      children: []
    }
    for (const c of kids) {
      if (count >= MAX_NODES) break
      out.children.push(node(c))
    }
    return out
  }
  const root = node(byId.get(path[0])!)
  return { root, path, count }
}
