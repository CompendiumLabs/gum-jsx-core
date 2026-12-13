import { own_reference } from './reference'
import { freeze_owned } from '../lib/immutable'
import { finite, nonnegative } from '../lib/checks'
import { resolve_length } from './units'
import type { Length, LengthContext } from './units'

// Inputs may use tuples; geometry results always retain named coordinates.
type PointValue<T = number> = Readonly<{ x: T; y: T }> | readonly [x: T, y: T]
// These records contain resolved pixels, never source length values.
type Point = Readonly<{ x: number; y: number }>
type Size = Readonly<{ width: number; height: number }>
type Rect = Readonly<Point & Size>
type CornerRadii<T = Point> = Readonly<Record<'tl' | 'tr' | 'br' | 'bl', T>>
type RectRadii = Point | CornerRadii
type RectRadiiValue = PointValue | CornerRadii<PointValue>
type Clip = Readonly<Rect & { radius?: RectRadii }>
type Transform = readonly [number, number, number, number, number, number]
type Insets = Readonly<{
  left: number
  top: number
  right: number
  bottom: number
}>
type InsetSides<T = Length> = Readonly<Partial<Record<keyof Insets | 't' | 'b' | 'l' | 'r' | 'h' | 'v', T>>>
// Tuple order follows Gum's horizontal/vertical and top/bottom/left/right forms.
type InsetSpec<T = Length> = T | InsetSides<T>
  | readonly [h: T, v: T]
  | readonly [t: T, b: T, l: T, r: T]

// Read the representation independently of units and finiteness. Plotting callers
// must be able to preserve nonfinite samples as gaps until they build paths.
function read_point<T>(value: PointValue<T>, name = 'point'): Readonly<{ x: T; y: T }> {
  if (value !== null && typeof value === 'object') {
    if (Array.isArray(value)) {
      if (value.length === 2 && 0 in value && 1 in value) {
        return freeze_owned({ x: value[0], y: value[1] })
      }
    } else if ('x' in value && 'y' in value) {
      return freeze_owned({ x: value.x, y: value.y })
    }
  }
  throw new TypeError(`${name} needs {x, y} or [x, y] with exactly two coordinates`)
}

// Constructors own their records; no layout dimension is infinite.
function make_size(width = 0, height = 0): Size {
  nonnegative(width, 'width')
  nonnegative(height, 'height')
  return own_reference({ width, height })
}

// An offset can lie outside the allocated box.
function make_point(x = 0, y = 0): Point {
  finite(x, 'x')
  finite(y, 'y')
  return freeze_owned({ x, y })
}

// Combine a local origin with a finite, nonnegative extent.
function make_rect(x: number, y: number, width: number, height: number): Rect {
  return freeze_owned({ ...make_point(x, y), ...make_size(width, height) })
}

// Missing named sides contribute no space.
function make_insets(sides: Partial<Insets> = {}): Insets {
  const { left = 0, top = 0, right = 0, bottom = 0 } = sides
  for (const [side, value] of Object.entries({ left, top, right, bottom })) {
    nonnegative(value, side)
  }
  return freeze_owned({ left, top, right, bottom })
}

// Combine independently resolved layers, such as border and padding.
function add_insets(a: Insets, b: Insets): Insets {
  return make_insets({
    left: a.left + b.left, top: a.top + b.top,
    right: a.right + b.right, bottom: a.bottom + b.bottom,
  })
}

function map_corners<T, U>(corners: CornerRadii<T>, map: (value: T) => U): CornerRadii<U> {
  return freeze_owned({ tl: map(corners.tl), tr: map(corners.tr), br: map(corners.br), bl: map(corners.bl) })
}

// Preserve the compact pair representation for existing uniform rectangles.
function map_radii(radius: RectRadiiValue, map: (value: PointValue) => Point): RectRadii {
  return radius !== null && typeof radius === 'object' && 'tl' in radius
    ? map_corners(radius, map) : map(radius)
}

// Each radius is capped at half its axis, keeping adjacent corners disjoint.
function clamp_radii(radius: RectRadiiValue, size: Size): RectRadii {
  return map_radii(radius, value => {
    const pair = read_point(value, 'radius')
    return make_point(Math.min(nonnegative(pair.x, 'radius.x'), size.width / 2),
      Math.min(nonnegative(pair.y, 'radius.y'), size.height / 2))
  })
}

// Clips retain optional rounded corners; rectangular callers need no extra data.
function make_clip(rect: Rect, radius?: RectRadiiValue): Clip {
  const bounds = make_rect(rect.x, rect.y, rect.width, rect.height)
  if (radius === undefined) return bounds
  return freeze_owned({ ...bounds, radius: clamp_radii(radius, bounds) })
}

// Include boundary points after a round trip through placement transforms.
// Only the nearest corner can contain the point in its quarter ellipse.
function inside_clip(point: Point, clip: Clip): boolean {
  const { width, height, radius } = clip
  if (!width || !height) return false
  const x = point.x - clip.x, y = point.y - clip.y
  const tolerance = 32 * Number.EPSILON * Math.max(1, width, height, Math.abs(clip.x), Math.abs(clip.y))
  const dx = Math.min(x, width - x) + tolerance
  const dy = Math.min(y, height - y) + tolerance
  if (dx < 0 || dy < 0) return false
  if (!radius) return true
  const key = y < height / 2 ? x < width / 2 ? 'tl' : 'tr' : x < width / 2 ? 'bl' : 'br'
  const r = 'tl' in radius ? radius[key] : radius
  return dx >= r.x || dy >= r.y || Math.hypot(1 - dx / r.x, 1 - dy / r.y) <= 1
}

// Share shorthand expansion between layout lengths and numeric data padding.
function read_insets<T extends Length>(spec: InsetSpec<T>, path = 'padding'): Readonly<Partial<Record<keyof Insets, T>>> {
  if (typeof spec !== 'number' && typeof spec !== 'string' && (spec === null || typeof spec !== 'object')) {
    throw new TypeError(`${path}: expected a length, side object, [h, v], or [t, b, l, r]`)
  }
  let sides: InsetSides<T>
  if (typeof spec === 'number' || typeof spec === 'string' || 'unit' in spec) {
    sides = { left: spec as T, top: spec as T, right: spec as T, bottom: spec as T }
  } else if (Array.isArray(spec)) {
    if ((spec.length !== 2 && spec.length !== 4) || [...spec].some(value => value == null)) {
      throw new TypeError(`${path}: arrays need exactly two [h, v] or four [t, b, l, r] lengths`)
    }
    sides = spec.length === 2 ? { h: spec[0], v: spec[1] }
      : { t: spec[0], b: spec[1], l: spec[2], r: spec[3] }
  } else {
    sides = spec as InsetSides<T>
  }

  // Full names win over short names; individual sides win over axis defaults.
  return { left: sides.left ?? sides.l ?? sides.h, top: sides.top ?? sides.t ?? sides.v,
    right: sides.right ?? sides.r ?? sides.h, bottom: sides.bottom ?? sides.b ?? sides.v }
}

// Horizontal fractions use containing width; vertical fractions use height.
function resolve_insets(
  spec: InsetSpec = 0,
  context: Partial<LengthContext> = {},
  property = 'padding',
): Insets {
  const { reference = {}, path = 'root' } = context
  const sides = read_insets(spec, `${path}.${property}`)

  function resolve_side(side: keyof Insets, length: Length | undefined, fraction?: number): number {
    const location = `${path}.${property}.${side}`
    return nonnegative(resolve_length(length ?? 0, context, fraction, `${property}.${side}`), location)
  }

  return make_insets({
    left: resolve_side('left', sides.left, reference.width),
    top: resolve_side('top', sides.top, reference.height),
    right: resolve_side('right', sides.right, reference.width),
    bottom: resolve_side('bottom', sides.bottom, reference.height),
  })
}

// Insets belong to the outer box and cannot create negative inner dimensions.
function deflate_size(size: Size, insets: Insets): Size {
  const { width, height } = size
  const { left, top, right, bottom } = insets
  return make_size(
    Math.max(0, width - left - right),
    Math.max(0, height - top - bottom),
  )
}

// Retain the full outer extent, even when the available space is smaller.
function inflate_size(size: Size, insets: Insets): Size {
  const { width, height } = size
  const { left, top, right, bottom } = insets
  return make_size(width + left + right, height + top + bottom)
}

// Compare unclipped content bounds with the allocated rectangle at the origin.
function bounds_overflow(size: Size, bounds: Rect | null): Insets {
  if (bounds === null) return make_insets()
  const { x, y, width, height } = bounds
  return make_insets({
    left: Math.max(0, -x),
    top: Math.max(0, -y),
    right: Math.max(0, x + width - size.width),
    bottom: Math.max(0, y + height - size.height),
  })
}

// Union nullable bounds, preserving the difference between no paint and zero size.
function union_rects(...rects: readonly (Rect | null)[]): Rect | null {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  let found = false
  for (const rect of rects) {
    if (rect === null) continue
    found = true
    x = Math.min(x, rect.x)
    y = Math.min(y, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return found ? make_rect(x, y, right - x, bottom - y) : null
}

// A clip with no overlapping area leaves no visible ink.
function intersect_rects(a: Rect | null, b: Rect): Rect | null {
  if (a === null) return null
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return right <= x || bottom <= y ? null : make_rect(x, y, right - x, bottom - y)
}

// Own a finite affine matrix: x' = ax + cy + e; y' = bx + dy + f.
function make_transform(values: Transform): Transform {
  if (values.length !== 6) throw new TypeError('An affine transform needs six values')
  values.forEach(value => finite(value, 'transform'))
  return freeze_owned([...values]) as Transform
}

const identity: Transform = [1, 0, 0, 1, 0, 0]

function transform_point(p: Point, [a, b, c, d, e, f]: Transform): Point {
  return make_point(a * p.x + c * p.y + e, b * p.x + d * p.y + f)
}

// Apply the child's local transform and offset before its parent's transform.
function placement_transform(parent: Transform, placement: { offset: Point; transform?: Transform }): Transform {
  const [a, b, c, d, e, f] = parent
  const [g, h, i, j, k, l] = placement.transform ?? identity
  const x = k + placement.offset.x, y = l + placement.offset.y
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
    a * x + c * y + e, b * x + d * y + f]
}

// Undo a placement at a single point. Collapsed placements have no inverse.
function untransform_point(point: Point, [a, b, c, d, e, f]: Transform): Point | null {
  const det = a * d - b * c
  if (!det) return null
  const x = point.x - e, y = point.y - f
  return make_point((d * x - c * y) / det, (a * y - b * x) / det)
}

// Transform in child coordinates, then add the parent's placement offset.
function transform_rect(rect: Rect | null, offset: PointValue, transform?: Transform): Rect | null {
  if (rect === null) return null
  const translation = read_point(offset, 'offset')
  const { x, y, width, height } = rect
  const x2 = x + width, y2 = y + height
  if (transform == null && Number.isFinite(x) && Number.isFinite(y)
    && Number.isFinite(x2) && Number.isFinite(y2)) {
    // Match the identity matrix's arithmetic, including signed zero and the
    // rounding of both endpoints after translation. Invalid corners retain the
    // general path's validation below.
    const start_x = finite(x + 0 + translation.x, 'x')
    const start_y = finite(y + 0 + translation.y, 'y')
    const end_x = finite(x2 + 0 + translation.x, 'x')
    const end_y = finite(y2 + 0 + translation.y, 'y')
    const left = Math.min(start_x, end_x), top = Math.min(start_y, end_y)
    return make_rect(left, top, Math.max(start_x, end_x) - left, Math.max(start_y, end_y) - top)
  }
  const [a, b, c, d, e, f] = transform ?? [1, 0, 0, 1, 0, 0]
  const corners = [[x, y], [x2, y], [x, y2], [x2, y2]]
  const points = corners.map(([x, y]) => make_point(
    a * x + c * y + e + translation.x,
    b * x + d * y + f + translation.y,
  ))
  const left = Math.min(...points.map(point => point.x))
  const top = Math.min(...points.map(point => point.y))
  const right = Math.max(...points.map(point => point.x))
  const bottom = Math.max(...points.map(point => point.y))
  return make_rect(left, top, right - left, bottom - top)
}

export {
  read_point, make_size, make_point, make_rect, make_clip, make_insets, add_insets, read_insets, resolve_insets,
  map_radii, clamp_radii, inside_clip,
  deflate_size, inflate_size, bounds_overflow,
  identity, transform_point, placement_transform, untransform_point,
  union_rects, intersect_rects, make_transform, transform_rect,
}
export type { Point, PointValue, Size, Rect, CornerRadii, RectRadii, RectRadiiValue, Clip, Transform, Insets, InsetSpec }
