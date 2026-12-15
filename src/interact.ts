import { Element } from './engine/element'
import { unmap_point } from './engine/coordinates'
import { handle_binding } from './engine/handle'
import {
  identity, inside_clip, intersect_rects, make_point, make_rect, placement_transform,
  transform_point, transform_rect, untransform_point,
} from './engine/geometry'
import type { Point, Rect, Transform } from './engine/geometry'
import { inside_path, path_bounds } from './engine/path'
import type { Fragment } from './engine/fragment'
import { finite } from './lib/checks'

type Parameter = Readonly<{ value: number; min?: number; max?: number; step?: number }>
type Parameters = Readonly<Record<string, Parameter>>
type Values = Readonly<Record<string, number>>
type Inverse = (position: readonly [number, number], start: Values) => Values
type HandleBinding = Inverse | readonly [x: string, y: string]
type ClipFrame = Pick<Fragment, 'clip' | 'clip_path'> & { matrix: Transform }
type Grip = Readonly<{
  label: string
  point: Point
  bounds: Rect
  unmap: (point: Point) => readonly [number, number]
  update: Inverse
} & ({ kind: 'handle' } | { kind: 'drag'; contains: (point: Point) => boolean })>
type InteractProps = Readonly<{
  params: Parameters
  render: (values: Values) => Element
}>

function record(value: unknown, path: string) {
  if (!value || typeof value !== 'object'
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new TypeError(`${path} must be a record`)
  }
}

// Count decimal places even for a step written in scientific notation.
function decimals(value: number) {
  const [digits, exponent] = String(value).split('e')
  return (digits.split('.')[1]?.length ?? 0) - Number(exponent ?? 0)
}

// Round the tick to the precision of the grid, avoiding cancellation near
// zero. The last allowed tick can fall short of the upper bound.
function constrain({ min = -Infinity, max = Infinity, step }: Parameter, value: number) {
  const bounded = Math.min(max, Math.max(min, value))
  if (step === undefined) return bounded
  const base = Number.isFinite(min) ? min : 0
  const digits = Math.max(0, decimals(base), decimals(step))
  const tick = (i: number) => digits > 100 ? base + i * step : Number((base + i * step).toFixed(digits))
  // A decimal midpoint such as 0.15 / 0.1 should round up to tick two.
  const index = (bounded - base) / step
  const i = Number.isInteger(index) ? index : Math.round(Number(index.toPrecision(15)))
  if (!Number.isSafeInteger(i)) return bounded
  const result = tick(i)
  return finite(Math.max(min, result > max ? tick(i - 1) : result), 'Interact step')
}

function parameter(name: string, input: Parameter): Parameter {
  const path = `Interact.params.${name}`
  record(input, path)
  const { value, min, max, step } = input
  finite(value, path + '.value')
  if (min !== undefined) finite(min, path + '.min')
  if (max !== undefined) finite(max, path + '.max')
  if (min !== undefined && max !== undefined && min > max) {
    throw new RangeError(`${path}.min must not exceed max`)
  }
  if (step !== undefined && finite(step, path + '.step') <= 0) {
    throw new RangeError(`${path}.step must be positive`)
  }
  const spec = Object.freeze({ value, min, max, step })
  const resolved = constrain(spec, value)
  if (Math.abs(resolved - value) > Number.EPSILON * Math.abs(value)) {
    throw new RangeError(`${path}.value must respect its bounds and step`)
  }
  return spec
}

// Both forms return the same partial update. Hosts can round pointer input
// before resolving the patch together with the other values in a pose.
function handle_inverse(params: Parameters, binding: HandleBinding): Inverse {
  if (typeof binding === 'function') return (position, start) => {
    const patch = binding(position, start)
    record(patch, 'Handle update')
    return patch
  }
  for (const key of binding) {
    if (!Object.hasOwn(params, key)) throw new TypeError(`Unknown Interact parameter "${key}" in handle`)
  }
  const [x, y] = binding
  return ([u, v]) => ({ [x]: u, [y]: v })
}

// Bound the hit area in page space. A clip can hide the canvas origin
// while leaving most of the canvas available for dragging.
function grip_bounds(area: Rect, transform: Transform, clips: ClipFrame[]): Rect | null {
  const origin = make_point()
  let bounds = transform_rect(area, origin, transform)
  for (const { clip, clip_path, matrix } of clips) {
    if (clip) bounds = intersect_rects(bounds, transform_rect(clip, origin, matrix)!)
    if (clip_path) {
      const rect = path_bounds(clip_path)
      if (!rect) return null
      bounds = intersect_rects(bounds, transform_rect(rect, origin, matrix)!)
    }
  }
  return bounds
}

// Test each clip in its own frame. Use an exact local anchor when available.
function visible(point: Point, clips: ClipFrame[], frame?: Transform, anchor?: Point) {
  return clips.every(({ clip, clip_path, matrix }) => {
    const local = matrix === frame && anchor ? anchor : untransform_point(point, matrix)!
    return (!clip || inside_clip(local, clip)) && (!clip_path || inside_path(local, clip_path))
  })
}

// Use the canvas origin as a reference, so the same host gesture that moves
// an anchor yields a vector here. Only the directed spans affect displacement.
function canvas_grip(params: Parameters, fragment: Fragment, matrix: Transform, clips: ClipFrame[]): Grip | null {
  const { drag, size: { width, height } } = fragment
  if (!drag || !width || !height) return null
  const area = make_rect(0, 0, width, height)
  const bounds = grip_bounds(area, matrix, clips)
  if (!bounds) return null

  const { ref, coordinates: coord } = drag
  const sx = coord ? (coord.xlim[1] - coord.xlim[0]) * (coord.flip_x ? -1 : 1) : 1
  const sy = coord ? (coord.ylim[1] - coord.ylim[0]) * (coord.flip_y ? -1 : 1) : 1
  const point = transform_point(make_point(), matrix)
  const unmap: Grip['unmap'] = target => {
    const { x, y } = untransform_point(target, matrix)!
    return [x === 0 ? 0 : x / width * sx, y === 0 ? 0 : y / height * sy]
  }

  // Keep only the clipping geometry, without retaining the page tree.
  const frames = clips.slice()
  const contains = (p: Point) => inside_clip(untransform_point(p, matrix)!, area) && visible(p, frames)
  const update = handle_inverse(params, handle_binding(ref))
  const label = fragment.connection?.id ?? fragment.name ?? 'drag'
  return { kind: 'drag', label, point, bounds, unmap, update, contains }
}

// Every pose is an ordinary element usable in any output format.
class Interact {
  readonly params: Parameters
  readonly defaults: Values
  readonly #draw: InteractProps['render']

  constructor(props: InteractProps) {
    if ('handles' in props) throw new TypeError('Move Interact.handles bindings to handle on each positioned element')
    const { params, render } = props
    record(params, 'Interact.params')
    if (typeof render !== 'function') throw new TypeError('Interact.render must be a function')
    const entries = Object.entries(params).map(([k, p]) => [k, parameter(k, p)] as const)
    this.params = Object.freeze(Object.fromEntries(entries))
    this.defaults = Object.freeze(Object.fromEntries(entries.map(([k, p]) => [k, p.value])))
    this.#draw = render
    Object.freeze(this)
  }

  // Sliders, inverse mappings and programmatic renders share one domain.
  resolve(overrides: Values = this.defaults): Values {
    if (overrides === this.defaults) return this.defaults
    record(overrides, 'Interact overrides')
    const values = { ...this.defaults }
    for (const [name, value] of Object.entries(overrides)) {
      if (!Object.hasOwn(this.params, name)) throw new TypeError(`Unknown Interact parameter "${name}"`)
      values[name] = constrain(this.params[name], finite(value, name))
    }
    return Object.freeze(values)
  }

  // Keep the drawing and the exact values seen by its callback together.
  pose(overrides?: Values) {
    const values = this.resolve(overrides)
    const element = this.#draw(values)
    if (!(element instanceof Element)) throw new TypeError('Interact.render must return a Gum element')
    return { values, element }
  }

  render(overrides?: Values): Element {
    return this.pose(overrides).element
  }

  // Recompute from the start pose on every move, independent of event rate.
  drag(grip: Grip, position: readonly [number, number], start: Values = this.defaults): Values {
    const initial = this.resolve(start)
    const patch = grip.update(position, initial)
    return this.resolve({ ...initial, ...patch })
  }

  // Resolve one grip per placement, even when several share a fragment.
  // The inverse uses the exact same frame as the displayed position.
  grips(page: Fragment): readonly Grip[] {
    const drags: Grip[] = []
    const grips: Grip[] = []
    const clips: ClipFrame[] = []
    const visit = (parent: Fragment, matrix: Transform) => {
      const { size, clip, clip_path } = parent
      if (clip || clip_path) clips.push({ clip, clip_path, matrix })
      if (parent.drag) {
        const grip = canvas_grip(this.params, parent, matrix, clips)
        if (grip) drags.push(grip)
      }
      for (const child of parent.children) {
        const { handle, fragment } = child
        const descend = fragment.drag || fragment.children.length
        if (!handle && !descend) continue
        const transform = placement_transform(matrix, child)
        const [a, b, c, d] = transform
        if (a * d === b * c) continue
        if (handle && size.width && size.height) {
          const { ref, coordinates } = handle
          const update = handle_inverse(this.params, handle_binding(ref))
          const label = fragment.connection?.id ?? ref.label ?? fragment.name ?? 'handle'
          const point = transform_point(handle.point, matrix)
          if (visible(point, clips, matrix, handle.point)) {
            const unmap: Grip['unmap'] = target => {
              const local = untransform_point(target, matrix)!
              if (!coordinates) return [local.x / size.width, local.y / size.height]
              const { x, y } = unmap_point(local, coordinates, size)
              return [x, y]
            }
            const ink = fragment.ink ?? make_rect(0, 0, fragment.size.width, fragment.size.height)
            const bounds = grip_bounds(ink, transform, clips) ?? make_rect(point.x, point.y, 0, 0)
            grips.push({ kind: 'handle', label, point, bounds, unmap, update })
          }
        }
        if (descend) visit(fragment, transform)
      }
      if (clip || clip_path) clips.pop()
    }
    visit(page, identity)
    // Hosts paint back to front. Nested canvases take precedence over their
    // parents, and positioned controls remain reachable over every canvas.
    return [...drags, ...grips]
  }
}

export { Interact }
export type { InteractProps, Parameter, Values as ParameterValues, Inverse as HandleInverse, HandleBinding, Grip }
