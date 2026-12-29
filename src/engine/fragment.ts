import { copy_target } from './target'
import type { HitBindings, HitSpec, HitTarget } from './target'
import { freeze_owned } from '../lib/immutable'
import { finite } from '../lib/checks'
import { copy_coordinates } from './coordinates'
import type { Coordinates } from './coordinates'
import { drawing_ink, copy_drawing } from './drawing'
import type { Drawing } from './drawing'
import { copy_math_metrics } from './math'
import type { MathMetrics } from './math'
import { copy_path, path_bounds } from './path'
import type { PathCommand } from './path'
import {
  make_size, make_point, make_rect, make_clip, make_insets, make_transform, read_point,
  union_rects, intersect_rects, transform_rect, bounds_overflow,
} from './geometry'
import type { Clip, Insets, Point, PointValue, Rect, Size, Transform } from './geometry'

// Named guides are vertical positions, including text baselines and the math axis.
type Guides = Readonly<Partial<Record<string, number>>>
// A connection follows an identified element's frame, independently of ink.
// Parents discover these records through placements, including their transforms.
type Connection = Readonly<{ id: string; boundary: Clip }>
const owned_fragments = new WeakSet<Fragment>()

// Only engine-owned records are safe to cache across output calls.
function is_owned_fragment(fragment: Fragment): boolean {
  return owned_fragments.has(fragment)
}

// All geometry is local to this fragment. A renderer never performs layout.
interface Fragment<Draw = Drawing> {
  readonly hit?: HitTarget
  readonly hit_indices?: readonly number[]
  readonly source_key?: string
  readonly name?: string
  readonly label?: string
  // Diagnostics become ordinary overlay drawings only after layout, during output preparation.
  readonly debug?: boolean
  readonly size: Size
  readonly guides: Guides
  readonly math?: MathMetrics
  readonly ink: Rect | null
  readonly overflow: Insets
  // Space reserved outside the allocation by frame-bounded elements, such as a
  // plot's labels. It is declared rather than measured; a hugging viewport grows by it.
  readonly outset?: Insets
  readonly draw: readonly Draw[]
  readonly children: readonly Placement<Draw>[]
  // A canvas maps pointer positions back to fractions or Cartesian coordinates.
  readonly canvas?: CanvasFrame
  readonly content?: Rect
  readonly clip?: Clip
  // Local nonzero-winding path; intersects clip when both are present.
  readonly clip_path?: readonly PathCommand[]
  readonly connection?: Connection
  // Nested networks keep their node identifiers local.
  readonly connection_scope?: boolean
}

type CanvasFrame = Readonly<{ coordinates?: Coordinates }>

// A parent owns placement; the same child fragment can have many placements.
interface Placement<Draw = Drawing> {
  readonly key?: string
  readonly position?: Point
  readonly fragment: Fragment<Draw>
  readonly offset: Point
  readonly transform?: Transform
}

type FragmentSpec = Readonly<{
  hit?: HitSpec
  hit_indices?: readonly number[]
  size: Size
  source_key?: string
  name?: string
  label?: string
  debug?: boolean
  guides?: Guides
  math?: MathMetrics
  ink?: Rect | null
  overflow?: Insets
  outset?: Insets
  draw?: readonly Drawing[]
  children?: readonly Placement[]
  canvas?: CanvasFrame
  content?: Rect
  clip?: Clip
  clip_path?: readonly PathCommand[]
  connection?: Connection
  connection_scope?: boolean
}>

// Placing a result preserves its identity and never asks for another measurement.
function place_fragment(
  fragment: Fragment, offset: PointValue = make_point(), transform?: Transform, key?: string,
): Placement {
  // Normalize external records once; results made here keep their shared identity.
  if (key !== undefined && typeof key !== 'string') throw new TypeError('Placement key must be a string')
  const owned = is_owned_fragment(fragment)
  const point = read_point(offset, 'offset')
  return freeze_owned({
    ...(key === undefined ? {} : { key }),
    fragment: owned ? fragment : make_fragment(fragment),
    offset: make_point(point.x, point.y),
    ...(transform === undefined ? {} : { transform: make_transform(transform) }),
  })
}

// Reconstruct the unclipped extent represented by a fragment's overflow edges.
function content_bounds(fragment: Pick<Fragment, 'size' | 'overflow'>): Rect {
  const { width, height } = fragment.size
  const { left, top, right, bottom } = fragment.overflow
  return make_rect(-left, -top, width + left + right, height + top + bottom)
}

// The allocation grown by the decoration space reserved around it.
function outset_bounds(fragment: Pick<Fragment, 'size' | 'outset'>): Rect {
  return content_bounds({ size: fragment.size, overflow: fragment.outset ?? make_insets() })
}

// Translation and uniform fitting move guides along with the completed child.
function transform_guides(guides: Guides, y: number, scale = 1): Guides {
  return freeze_owned(Object.fromEntries(Object.entries(guides)
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .map(([key, value]) => [key, finite(y + scale * value, `guide ${key}`)])))
}

// Projected graphs report drags in their displayed Cartesian plane.
function copy_canvas({ coordinates }: CanvasFrame) {
  if (!coordinates) return freeze_owned({})
  const { projection, ...plane } = coordinates
  return freeze_owned({ coordinates: copy_coordinates(plane) })
}

// Own drawing and placement data, then aggregate geometry once during layout.
// Overflow uses unclipped content; ink is intersected with this fragment's clip.
function make_fragment(spec: FragmentSpec): Fragment {
  const size = make_size(spec.size.width, spec.size.height)
  const guides = Object.fromEntries(Object.entries(spec.guides ?? {})
    .filter((entry): entry is [string, number] => entry[1] !== undefined)
    .map(([key, value]) => [key, finite(value, `guide ${key}`)]))
  const draw = (spec.draw ?? []).map(copy_drawing)
  const children = (spec.children ?? []).map(child => {
    const placed = place_fragment(child.fragment, child.offset, child.transform, child.key)
    if (!child.position) return placed
    const { x, y } = child.position
    return freeze_owned({ ...placed, position: make_point(x, y) })
  })

  // Custom leaves may supply more precise ink; drawing bounds are the default.
  const own_ink = spec.ink === undefined ? union_rects(...draw.map(drawing_ink)) : spec.ink
  const ink = union_rects(own_ink, ...children.map(child => {
    // A singular SVG transform paints nothing; its collapsed layout bounds
    // still participate in overflow below (for example, fitting at scale zero).
    if (child.transform) {
      const [a, b, c, d] = child.transform
      if (a * d - b * c === 0) return null
    }
    return transform_rect(child.fragment.ink, child.offset, child.transform)
  }))
  const own_bounds = content_bounds({ size, overflow: make_insets(spec.overflow) })
  const bounds = union_rects(own_bounds, ink, ...children.map(child =>
    transform_rect(content_bounds(child.fragment), child.offset, child.transform)))

  const clip = spec.clip === undefined ? undefined : make_clip(spec.clip, spec.clip.radius)
  const clip_path = spec.clip_path === undefined ? undefined : copy_path(spec.clip_path)
  const path_clip_bounds = clip_path === undefined ? undefined : path_bounds(clip_path)
  const clipped_bounds = (rect: Rect | null): Rect | null => {
    if (path_clip_bounds === null) return null
    if (clip !== undefined) rect = intersect_rects(rect, clip)
    return path_clip_bounds === undefined ? rect : intersect_rects(rect, path_clip_bounds)
  }
  // Only declared outsets propagate, and a clip hides whatever it cuts away.
  const reserved = union_rects(outset_bounds({ size, outset: make_insets(spec.outset) }), ...children.map(child => {
    if (!child.fragment.outset) return null
    const rect = transform_rect(outset_bounds(child.fragment), child.offset, child.transform)
    return clipped_bounds(rect)
  }))
  const outset = bounds_overflow(size, reserved)
  const content = spec.content === undefined ? undefined
    : make_rect(spec.content.x, spec.content.y, spec.content.width, spec.content.height)
  let connection: Connection | undefined
  if (spec.connection !== undefined) {
    const { id, boundary } = spec.connection
    if (typeof id !== 'string' || !id.length) throw new TypeError('A connection needs a nonempty string id')
    connection = freeze_owned({ id, boundary: make_clip(boundary, boundary.radius) })
  }
  if (spec.source_key !== undefined && typeof spec.source_key !== 'string') {
    throw new TypeError('Fragment source_key must be a string')
  }
  if (spec.hit_indices && (spec.hit_indices.length !== draw.length + children.length
    || spec.hit_indices.some(i => !Number.isSafeInteger(i) || i < 0))) {
    throw new TypeError('Expected one original hit index per drawing and child')
  }
  const fragment: Fragment = {
    ...(spec.hit ? { hit: copy_target(spec.hit) } : {}),
    ...(spec.hit_indices ? { hit_indices: freeze_owned([...spec.hit_indices]) } : {}),
    ...(spec.source_key === undefined ? {} : { source_key: spec.source_key }),
    ...(spec.name === undefined ? {} : { name: spec.name }),
    ...(spec.label === undefined ? {} : { label: spec.label }),
    ...(spec.debug === true ? { debug: true } : {}),
    size, guides: freeze_owned(guides),
    ...(spec.math === undefined ? {} : { math: copy_math_metrics(spec.math) }),
    ink: clipped_bounds(ink),
    overflow: bounds_overflow(size, bounds),
    ...(Object.values(outset).some(Boolean) ? { outset } : {}),
    draw: freeze_owned(draw), children: freeze_owned(children),
    ...(spec.canvas && { canvas: copy_canvas(spec.canvas) }),
    ...(content === undefined ? {} : { content }),
    ...(clip === undefined ? {} : { clip }),
    ...(clip_path === undefined ? {} : { clip_path }),
    ...(connection === undefined ? {} : { connection }),
    ...(spec.connection_scope === true ? { connection_scope: true } : {}),
  }
  owned_fragments.add(fragment)
  return freeze_owned(fragment)
}

// Rebinding creates a shallow view. Pickers share the source's spatial
// index while old views and in-progress gestures keep their own handlers.
const hit_views = new WeakMap<Fragment, { source: Fragment; bindings: HitBindings }>()

function bind_hits(fragment: Fragment, bindings: HitBindings): Fragment {
  const original = hit_views.get(fragment)?.source ?? fragment
  if (!bindings.size) return original
  const source = is_owned_fragment(original) ? original : make_fragment(original)
  return hit_view(source, new Map(bindings))
}

function hit_view(source: Fragment, bindings: HitBindings): Fragment {
  const view = { ...source }
  owned_fragments.add(view)
  hit_views.set(view, { source, bindings })
  return freeze_owned(view)
}

// A derived fragment keeps the original view's immutable bindings.
function derived_fragment(original: Fragment, result: Fragment): Fragment {
  if (is_owned_fragment(original)) owned_fragments.add(result)
  const view = hit_views.get(original)
  freeze_owned(result)
  return view ? hit_view(result, view.bindings) : result
}

// Bind a cached label or other low-level fragment without copying its geometry.
function with_hit(fragment: Fragment, target: HitSpec): Fragment {
  const source = is_owned_fragment(fragment) ? fragment : make_fragment(fragment)
  return derived_fragment(source, { ...source, hit: copy_target(target) })
}

// Layout metadata does not change geometry. Normalize external results, while
// preserving an owned fragment's drawing, placement, and bounds calculations.
function fragment_metadata(fragment: Fragment, metadata: Pick<FragmentSpec, 'name' | 'debug' | 'connection'>): Fragment {
  if (!is_owned_fragment(fragment)) return make_fragment({ ...fragment, ...metadata })
  const result = { ...fragment, ...metadata }
  if (result.name === undefined) delete result.name
  if (result.debug !== true) delete result.debug
  if (result.connection === undefined) delete result.connection
  else if (result.connection !== fragment.connection) {
    const { id, boundary } = result.connection
    if (typeof id !== 'string' || !id.length) throw new TypeError('A connection needs a nonempty string id')
    result.connection = freeze_owned({ id, boundary: make_clip(boundary, boundary.radius) })
  }
  return derived_fragment(fragment, result)
}

// A custom element may return its child's result directly. Retain both ownership
// boundaries in that case, with the existing geometry and one connection record.
function source_fragment(fragment: Fragment, source_key: string | undefined): Fragment {
  if (source_key === undefined || fragment.source_key === source_key) return fragment
  const result: Fragment = fragment.source_key === undefined
    ? { ...fragment, source_key }
    : { ...fragment, source_key, clip: undefined, clip_path: undefined, debug: undefined, canvas: undefined,
      hit: undefined, hit_indices: undefined,
      draw: freeze_owned([]), children: freeze_owned([place_fragment(
        fragment_metadata(fragment, { connection: undefined }),
      )]) }
  return derived_fragment(fragment, result)
}

// Framed elements publish their visible outline when identified. LayoutPass
// falls back to the whole allocation for elements that describe no frame.
function frame_connection(id: string | undefined, boundary: Clip): Pick<FragmentSpec, 'connection'> {
  return id === undefined ? {} : { connection: { id, boundary } }
}

// Guides (including baseline) use pixels from the local origin. Ink describes
// painted bounds after clipping; overflow records excess content before clipping.
// An explicit transform acts in child coordinates, before the placement offset.
export { make_fragment, with_hit, place_fragment, content_bounds, outset_bounds, transform_guides, frame_connection }
export { fragment_metadata, source_fragment, is_owned_fragment, hit_views, bind_hits, derived_fragment }
export type { Transform, Guides, Connection, Fragment, Placement, FragmentSpec }
