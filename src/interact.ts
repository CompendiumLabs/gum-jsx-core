import { Element } from './engine/element'
import { unmap_point } from './engine/coordinates'
import { identity, inside_clip, placement_transform, transform_point, untransform_point } from './engine/geometry'
import type { Point, Transform } from './engine/geometry'
import { inside_path } from './engine/path'
import type { Fragment } from './engine/fragment'
import { finite } from './lib/checks'

type Parameter = Readonly<{ value: number; min?: number; max?: number; step?: number }>
type Parameters = Readonly<Record<string, Parameter>>
type Values = Readonly<Record<string, number>>
type Inverse = (position: readonly [number, number], start: Values) => Values
type HandleBinding = Inverse | readonly [x: string, y: string]
type Grip = Readonly<{ name: string; point: Point; unmap: (point: Point) => readonly [number, number] }>
type InteractProps = Readonly<{
  params: Parameters
  render: (values: Values) => Element
  handles?: Readonly<Record<string, HandleBinding>>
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
function handle_inverse(params: Parameters, name: string, binding: HandleBinding): Inverse {
  const path = `Interact.handles.${name}`
  if (typeof binding === 'function') return (position, start) => {
    const patch = binding(position, start)
    record(patch, `Result of ${path}`)
    return patch
  }
  const known = (key: string) => typeof key === 'string' && Object.hasOwn(params, key)
  if (!Array.isArray(binding) || binding.length !== 2 || binding[0] === binding[1]
    || !known(binding[0]) || !known(binding[1])) {
    throw new TypeError(`${path} needs a function or two distinct parameter names`)
  }
  const [x, y] = binding
  return ([u, v]) => ({ [x]: u, [y]: v })
}

// Like a timeline, an Interact owns callbacks outside the immutable element
// tree. Every pose is an ordinary element usable in any output format.
class Interact {
  readonly params: Parameters
  readonly defaults: Values
  readonly handles: Readonly<Record<string, Inverse>>
  readonly #draw: InteractProps['render']

  constructor({ params, render, handles = {} }: InteractProps) {
    record(params, 'Interact.params')
    record(handles, 'Interact.handles')
    if (typeof render !== 'function') throw new TypeError('Interact.render must be a function')
    const entries = Object.entries(params).map(([k, p]) => [k, parameter(k, p)] as const)
    this.params = Object.freeze(Object.fromEntries(entries))
    this.defaults = Object.freeze(Object.fromEntries(entries.map(([k, p]) => [k, p.value])))
    this.handles = Object.freeze(Object.fromEntries(Object.entries(handles).map(([name, binding]) =>
      [name, handle_inverse(this.params, name, binding)])))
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
  drag(name: string, position: readonly [number, number], start: Values = this.defaults): Values {
    if (!Object.hasOwn(this.handles, name)) throw new TypeError(`Unknown Interact handle "${name}"`)
    const initial = this.resolve(start)
    const patch = this.handles[name](position, initial)
    return this.resolve({ ...initial, ...patch })
  }

  // Resolve one grip per placement, even when several share a fragment.
  // The inverse uses the exact same frame as the displayed position.
  grips(page: Fragment): readonly Grip[] {
    const grips: Grip[] = []
    const clips: { fragment: Fragment; matrix: Transform }[] = []
    const visit = (parent: Fragment, matrix: Transform) => {
      const { size, clip, clip_path } = parent
      if (clip || clip_path) clips.push({ fragment: parent, matrix })
      for (const child of parent.children) {
        const { handle, fragment } = child
        if (handle && size.width && size.height) {
          const { name, coordinates } = handle
          if (!Object.hasOwn(this.handles, name)) throw new TypeError(`Unknown Interact handle "${name}"`)
          const point = transform_point(handle.point, matrix)
          // Test in each clip's own frame. The immediate parent already
          // has the original point, including exact boundary coordinates.
          const visible = clips.every(({ fragment: { clip, clip_path }, matrix: frame }) => {
            const local = frame === matrix ? handle.point : untransform_point(point, frame)!
            return (!clip || inside_clip(local, clip)) && (!clip_path || inside_path(local, clip_path))
          })
          if (visible) {
            const unmap: Grip['unmap'] = target => {
              const local = untransform_point(target, matrix)!
              if (!coordinates) return [local.x / size.width, local.y / size.height]
              const { x, y } = unmap_point(local, coordinates, size)
              return [x, y]
            }
            grips.push({ name, point, unmap })
          }
        }
        if (fragment.children.length) {
          const transform = placement_transform(matrix, child)
          const [a, b, c, d] = transform
          if (a * d !== b * c) visit(fragment, transform)
        }
      }
      if (clip || clip_path) clips.pop()
    }
    visit(page, identity)
    return grips
  }
}

export { Interact }
export type { InteractProps, Parameter, Values as ParameterValues, Inverse as HandleInverse, HandleBinding, Grip }
