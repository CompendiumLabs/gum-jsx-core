import { Element } from './engine/element'
import { finite } from './lib/checks'

type Parameter = Readonly<{ value: number; min?: number; max?: number; step?: number }>
type Parameters = Readonly<Record<string, Parameter>>
type Values = Readonly<Record<string, number>>
type State<T> = { value: T }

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
  return finite(Math.max(min, result > max ? tick(i - 1) : result), 'parameter step')
}

function parameter(name: string, input: Parameter): Parameter {
  const path = `params.${name}`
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

// State belongs to one evaluation. The host decides when to draw a dirty program.
class Store {
  dirty = true
  specs: Parameters = {}
  defaults: Values = {}
  values: Record<string, number> = {}

  readonly invalidate?: () => void

  constructor(invalidate?: () => void) {
    this.invalidate = invalidate
  }

  change() {
    if (this.dirty) return
    this.dirty = true
    this.invalidate?.()
  }

  // Closing over the store keeps callbacks valid across renders.
  state = <T>(value: T): State<T> => {
    const store = this
    return {
      get value() { return value },
      set value(next) {
        if (Object.is(next, value)) return
        value = next
        store.change()
      },
    }
  }

  // A named set of numeric cells also describes sliders and export overrides.
  params = (specs: Parameters) => {
    record(specs, 'params')
    const props: PropertyDescriptorMap = Object.create(null)
    for (const [name, input] of Object.entries(specs)) {
      if (Object.hasOwn(this.specs, name)) throw new TypeError('Duplicate parameter ' + name)
      const spec = parameter(name, input)
      this.specs = { ...this.specs, [name]: spec }
      this.values = { ...this.values, [name]: spec.value }
      props[name] = {
        enumerable: true,
        get: () => this.values[name],
        set: (next: number) => {
          const value = constrain(spec, finite(next, name))
          if (this.values[name] === value) return
          this.values[name] = value
          this.change()
        },
      }
    }
    this.defaults = Object.freeze({ ...this.values })
    return Object.freeze(Object.create(null, props)) as Record<string, number>
  }
}

// A render function reads the same cells on every draw. Keep the last tree
// until a write invalidates it, including across viewport-only changes.
class Program {
  #element?: Element
  readonly #draw: () => Element
  readonly #store: Store

  constructor(draw: () => Element, store: Store) {
    this.#draw = draw
    this.#store = store
  }

  get dirty() { return this.#store.dirty }
  get params() { return this.#store.specs }
  get defaults() { return this.#store.defaults }
  get values(): Values { return { ...this.#store.values } }

  // Apply slider bounds and steps to a host-supplied snapshot.
  resolve(overrides: Values): Values {
    record(overrides, 'Parameter values')
    const result = { ...this.defaults }
    for (const [name, value] of Object.entries(overrides)) {
      if (!Object.hasOwn(this.params, name)) throw new TypeError('Unknown parameter ' + name)
      result[name] = constrain(this.params[name], finite(value, name))
    }
    return result
  }

  // Apply a set of named inputs to the live drawing in one update.
  set(values: Values) {
    const next = this.resolve({ ...this.values, ...values })
    if (Object.keys(next).every(name => next[name] === this.#store.values[name])) return
    this.#store.values = next
    this.#store.change()
  }

  // Restore live state after sampling a pose for a slide or animation.
  render(overrides?: Values): Element {
    if (overrides) {
      const saved = this.#store.values
      this.#store.values = this.resolve(overrides)
      try { return this.element() }
      finally { this.#store.values = saved }
    }
    if (!this.#element || this.dirty) {
      this.#element = this.element()
      this.#store.dirty = false
    }
    return this.#element
  }

  private element() {
    const element = this.#draw()
    if (!(element instanceof Element)) throw new TypeError('A render function must return a Gum element')
    return element
  }
}

export { Store, Program }
export type { State, Parameter, Values as ParameterValues }
