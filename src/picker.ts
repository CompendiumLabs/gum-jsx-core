import { unmap_point } from './engine/coordinates'
import { content_bounds, hit_views } from './engine/fragment'
import type { Fragment, Placement } from './engine/fragment'
import {
  identity, make_point, make_rect, placement_transform, read_point, transform_rect, union_rects, untransform_point,
} from './engine/geometry'
import type { Point, PointValue, Rect, Transform } from './engine/geometry'
import { box_region, center_region, paint_region } from './engine/hit_geometry'
import type { Region } from './engine/hit_geometry'
import { hit_handlers } from './engine/target'
import type { Hit, HitBindings, Handlers, PointerInput } from './engine/target'
import { visible } from './engine/visibility'
import type { ClipFrame } from './engine/visibility'
import { nonnegative } from './lib/checks'

// Hosts capture a press once and supply incremental page-pixel motion.
type Press = Readonly<{
  click?: () => void
  drag?: (dx: number, dy: number) => void
  pointer?: (input: PointerInput, dx?: number, dy?: number) => void
}>
type Frame = { fragment: Fragment; matrix: Transform; position?: Point }
type Picker = Readonly<{
  interactive: boolean
  update(fragment: Fragment): void
  hits(point: PointValue, tolerance?: number): readonly Hit[]
  press(point: PointValue, tolerance?: number): Press
  click(point: PointValue, tolerance?: number): Hit | undefined
  move(point: PointValue | null, tolerance?: number): Hit | undefined
}>
type Entry = {
  bindings?: HitBindings
  matrix: Transform
  parent?: Frame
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
  if (fragment.canvas && !area) return [box_region(fragment.content ?? { x: 0, y: 0, ...fragment.size }, matrix)]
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
  function visit(fragment: Fragment, matrix: Transform, placement?: Placement, parent?: Frame, bindings?: HitBindings) {
    // An embedded view keeps its own handlers, even when placed twice.
    bindings = hit_views.get(fragment)?.bindings ?? bindings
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
      entries.push({ matrix: transform, parent, bindings, bounds: box, test(point, tolerance) {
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
      // A positioned child moves its anchor in the parent's coordinate system.
      const parent = child.position && { fragment, matrix, position: child.position }
      visit(node, transform, child, parent, bindings)
    })
    if (clip || clip_path) clips.pop()
  }
  visit(page, identity)
  // The index sorts in place. Keep entries in paint order for drag.occurrence.
  const search = index(entries.slice())
  function hits(at: PointValue, tolerance = 0) {
    nonnegative(tolerance, 'Hit tolerance')
    const { x, y } = read_point(at, 'point')
    const list: Hit[] = []
    search(make_point(x, y), tolerance, list)
    return list.sort((a, b) => b.occurrence - a.occurrence)
  }
  return { interactive, hits, entries }
}

// Each gesture captures the first handler of its kind in paint order.
// Later commits can change the next press without redirecting this one.
function press(scene: ReturnType<typeof build>, events: (hit: Hit) => Handlers | undefined,
  point: PointValue, tolerance?: number): Press {
  let click: Press['click'], drag: Press['drag'], pointer: Press['pointer']
  for (const hit of scene.hits(point, tolerance)) {
    const handlers = events(hit)
    if (!handlers) continue
    const { parent, matrix } = scene.entries[hit.occurrence]
    if (!click && handlers.click) click = () => handlers.click!(hit)
    if (!drag && handlers.drag) {
      const motion = capture(hit, parent ?? { fragment: hit.fragment, matrix })
      const move = handlers.drag
      drag = (dx, dy) => move(motion(dx, dy))
    }
    if (!pointer && handlers.pointer) {
      // Raw samples always belong to the target, even on a positioned child.
      const motion = capture(hit, { fragment: hit.fragment, matrix })
      const send = handlers.pointer
      pointer = (input, dx = 0, dy = 0) => send({ ...input, ...motion(dx, dy) })
    }
    if (click && drag && pointer) break
  }
  return { click, drag, pointer }
}

// Freeze the inverse transform at press time so a redraw cannot move the
// coordinate system underneath a gesture. Preserve the grab offset on a handle.
function capture(hit: Hit, { fragment, matrix, position }: Frame) {
  const { canvas, size, content } = fragment
  const area = content ?? { x: 0, y: 0, ...size }
  const start = untransform_point(hit.point, matrix)!

  function local(point: Point) {
    let { x, y } = untransform_point(point, matrix)!
    if (position) {
      x += position.x - start.x
      y += position.y - start.y
    }
    if (!canvas || !area.width || !area.height) return { x, y }
    x -= area.x
    y -= area.y
    const coord = canvas.coordinates
    if (!coord) return { x: x / area.width, y: y / area.height }
    return unmap_point({ x, y }, coord, area)
  }

  let point = hit.point, previous = local(point)
  return (dx: number, dy: number) => {
    const pixels = make_point(dx, dy)
    point = make_point(point.x + dx, point.y + dy)
    const next = local(point)
    const event = { hit, pixels, ...next, dx: next.x - previous.x, dy: next.y - previous.y }
    previous = next
    return event
  }
}

// Hosts can share the immutable index, but each pointer has its own hover state.
const indices = new WeakMap<Fragment, ReturnType<typeof build>>()
function lookup(fragment: Fragment) {
  let scene = indices.get(fragment)
  if (!scene) indices.set(fragment, scene = build(fragment))
  return scene
}

function create_picker(fragment: Fragment): Picker {
  let view = hit_views.get(fragment)
  let previous: Hit | undefined, previous_events: Handlers | undefined

  // Frames with no pointer input never need a spatial index.
  const scene = () => lookup(view?.source ?? fragment)
  const events = (hit: Hit) => hit_handlers(hit, scene().entries[hit.occurrence].bindings ?? view?.bindings)
  return {
    get interactive() { return scene().interactive },
    update(next) {
      fragment = next
      view = hit_views.get(next)
    },
    press(point, tolerance) { return press(scene(), events, point, tolerance) },
    hits(point, tolerance) { return scene().hits(point, tolerance) },
    click(point, tolerance) {
      const hit = scene().hits(point, tolerance).find(h => events(h)?.click)
      if (hit) events(hit)!.click!(hit)
      return hit
    },
    move(point, tolerance) {
      const hit = point === null ? undefined : scene().hits(point, tolerance).find(h => {
        const active = events(h)
        return active?.hover || active?.enter || active?.leave
      })
      const old = previous, old_events = previous_events
      const active = hit && events(hit)
      previous = hit
      previous_events = active
      if (old?.occurrence !== hit?.occurrence || old?.id !== hit?.id || old?.index !== hit?.index) {
        if (old) old_events?.leave?.(old)
        if (hit) active?.enter?.(hit)
      }
      if (hit) active?.hover?.(hit)
      return hit
    },
  }
}

export { create_picker }
export type { Picker, Press }
