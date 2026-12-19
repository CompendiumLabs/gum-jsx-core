import { content_bounds } from './engine/fragment'
import type { Fragment, Placement } from './engine/fragment'
import {
  identity, make_point, make_rect, placement_transform, read_point, transform_rect, union_rects, untransform_point,
} from './engine/geometry'
import type { Point, PointValue, Rect, Transform } from './engine/geometry'
import { box_region, center_region, paint_region } from './engine/hit_geometry'
import type { Region } from './engine/hit_geometry'
import { hit_handlers } from './engine/target'
import type { Hit } from './engine/target'
import { visible } from './engine/visibility'
import type { ClipFrame } from './engine/visibility'
import { nonnegative } from './lib/checks'

type Picker = Readonly<{
  interactive: boolean
  update(fragment: Fragment): void
  hits(point: PointValue, tolerance?: number): readonly Hit[]
  click(point: PointValue, tolerance?: number): Hit | undefined
  move(point: PointValue | null, tolerance?: number): Hit | undefined
}>
type Entry = {
  bounds: Rect
  test: (point: Point, tolerance: number) => Hit | undefined
}
type Search = (point: Point, tolerance: number, hits: Hit[]) => void

function nearby({ x, y }: Point, { x: left, y: top, width, height }: Rect, pad: number) {
  return x >= left - pad && x <= left + width + pad && y >= top - pad && y <= top + height + pad
}

// Split the longer axis at the median. Each target occurs in one leaf, even
// when a route spans many screen regions. Paint order is restored after lookup.
function index(entries: Entry[]): Search {
  if (entries.length <= 8) return (point, tolerance, hits) => {
    for (const entry of entries) {
      if (!nearby(point, entry.bounds, tolerance)) continue
      const hit = entry.test(point, tolerance)
      if (hit) hits.push(hit)
    }
  }
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const { bounds: b } of entries) {
    x = Math.min(x, b.x); right = Math.max(right, b.x + b.width)
    y = Math.min(y, b.y); bottom = Math.max(bottom, b.y + b.height)
  }
  const box = make_rect(x, y, right - x, bottom - y)
  const center = box.width > box.height ? (r: Rect) => r.x + r.width / 2 : (r: Rect) => r.y + r.height / 2
  entries.sort((a, b) => center(a.bounds) - center(b.bounds))
  const mid = entries.length >> 1
  const first = index(entries.slice(0, mid)), second = index(entries.slice(mid))
  return (point, tolerance, hits) => {
    if (!nearby(point, box, tolerance)) return
    first(point, tolerance, hits)
    second(point, tolerance, hits)
  }
}

function regions(fragment: Fragment, matrix: Transform, area = fragment.hit?.area): Region[] {
  if (area === 'center') return [center_region({ x: 0, y: 0, ...fragment.size }, matrix)]
  if (area === 'bounds' || (!area && (fragment.label !== undefined || fragment.content
    || (!fragment.draw.length && fragment.children.length)))) {
    return [box_region(content_bounds(fragment), matrix)]
  }
  return fragment.draw.map(draw => paint_region(draw, matrix)).filter(r => r !== undefined)
}

// Only opt-in targets are indexed. Repeated placements have different transforms,
// even when they share a cached fragment and the same callback.
function build(page: Fragment) {
  const entries: Entry[] = []
  const clips: ClipFrame[] = []
  let interactive = false
  function visit(fragment: Fragment, matrix: Transform, placement?: Placement) {
    const { hit, clip, clip_path, hit_indices } = fragment
    if (clip || clip_path) clips.push({ clip, clip_path, matrix })
    function add(shapes: Region[], transform: Transform, item?: number, placed = placement) {
      if (!hit || !shapes.length) return
      const occurrence = entries.length
      const padding = hit.padding ?? 0
      const frames = clips.slice()
      const bounds = union_rects(...shapes.map(r => transform_rect(r.bounds, make_point(), transform)))!
      const box = make_rect(bounds.x - padding, bounds.y - padding,
        bounds.width + 2 * padding, bounds.height + 2 * padding)
      interactive ||= !!hit.ref
      entries.push({ bounds: box, test(point, tolerance) {
        if (!visible(point, frames)) return
        const local = untransform_point(point, transform)!
        let distance = Infinity
        for (const shape of shapes) distance = Math.min(distance, shape.test(local, point, padding + tolerance))
        if (distance === Infinity) return
        return { id: hit.id ?? fragment.source_key, point, local, distance, fragment,
          index: item ?? hit.index, placement: placed, occurrence }
      } })
    }
    if (hit && !hit_indices) add(regions(fragment, matrix), matrix)
    if (hit && hit_indices) fragment.draw.forEach((draw, i) => {
      const region = paint_region(draw, matrix, hit.area)
      if (region) add([region], matrix, hit_indices[i])
    })
    fragment.children.forEach((child, i) => {
      const node = child.fragment
      if (!node.hit && !node.children.length && !hit_indices) return
      const transform = placement_transform(matrix, child)
      const [a, b, c, d] = transform
      if (a * d === b * c) return
      if (hit && hit_indices) {
        if (node.clip || node.clip_path) clips.push({ clip: node.clip, clip_path: node.clip_path, matrix: transform })
        add(regions(node, transform, hit.area), transform, hit_indices[fragment.draw.length + i], child)
        if (node.clip || node.clip_path) clips.pop()
      }
      visit(node, transform, child)
    })
    if (clip || clip_path) clips.pop()
  }
  visit(page, identity)
  const search = index(entries)
  function hits(at: PointValue, tolerance = 0) {
    nonnegative(tolerance, 'Hit tolerance')
    const { x, y } = read_point(at, 'point')
    const list: Hit[] = []
    search(make_point(x, y), tolerance, list)
    return list.sort((a, b) => b.occurrence - a.occurrence)
  }
  return { interactive, hits }
}

// Hosts can share the immutable index, but each pointer has its own hover state.
const indices = new WeakMap<Fragment, ReturnType<typeof build>>()
function lookup(fragment: Fragment) {
  let scene = indices.get(fragment)
  if (!scene) indices.set(fragment, scene = build(fragment))
  return scene
}

function create_picker(fragment: Fragment): Picker {
  let scene = lookup(fragment)
  let previous: Hit | undefined
  return {
    get interactive() { return scene.interactive },
    update(fragment) { scene = lookup(fragment) },
    hits(point, tolerance) { return scene.hits(point, tolerance) },
    click(point, tolerance) {
      const hit = scene.hits(point, tolerance).find(h => hit_handlers(h)?.click)
      if (hit) hit_handlers(hit)!.click!(hit)
      return hit
    },
    move(point, tolerance) {
      const hit = point === null ? undefined : scene.hits(point, tolerance).find(h => {
        const events = hit_handlers(h)
        return events?.hover || events?.enter || events?.leave
      })
      const old = previous
      previous = hit
      if (old?.occurrence !== hit?.occurrence || old?.id !== hit?.id || old?.index !== hit?.index) {
        if (old) hit_handlers(old)?.leave?.(old)
        if (hit) hit_handlers(hit)?.enter?.(hit)
      }
      if (hit) hit_handlers(hit)?.hover?.(hit)
      return hit
    },
  }
}

export { create_picker }
export type { Picker }
