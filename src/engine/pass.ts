import { own_reference } from './reference'
import { freeze_owned } from '../lib/immutable'
import { nonnegative } from '../lib/checks'
import { Element } from './element'
import { Fonts } from './fonts'
import { element_target } from './target'
import { fragment_metadata, source_fragment, with_hit } from './fragment'
import type { Fragment } from './fragment'
import { make_rect } from './geometry'
import { finish_size, make_request, prepare_request, resolve_sizing } from './layout'
import type { AxisRequest, LayoutRequest, Sizing } from './layout'
import { resolve_style, is_resolved_style } from './style'
import type { Style } from './style'
import { make_measure, resolve_font_size, UnresolvedLengthError } from './units'
import type { LengthContext, ReferenceBox } from './units'
import { copy_coordinates } from './coordinates'
import type { Coordinates } from './coordinates'
import { projection_key } from './projection'
import { copy_math_context } from './math'
import type { MathContext } from './math'
import { fitting_mode, fitting_requests, fit_fragment } from './fitting'

type LayoutContext = Readonly<{
  style?: Style; reference?: ReferenceBox; path?: string; coordinates?: Coordinates | null
  math?: MathContext | null
}>
type Resource = Readonly<{ value: unknown; version: string | number }>
type LayoutQuery = Readonly<{
  request: LayoutRequest
  sizing: Sizing
  style: Style
  measure: LengthContext
  coordinates?: Coordinates
  math?: MathContext
  child: (
    element: Element, request: LayoutRequest, reference?: ReferenceBox, index?: number,
    context?: Pick<LayoutContext, 'coordinates' | 'style' | 'math'>,
  ) => Fragment
  resource: <T>(name: string, fallback?: T) => T
  prepare: <T>(name: string, compute: () => T) => T
}>

// Parent-owned metadata uses the child's local font and diagnostic path too.
function child_measure(element: Element, query: LayoutQuery, index = 0, reference: ReferenceBox = {}): LengthContext {
  const measure = make_measure(query.measure, { reference, path: `${query.measure.path}/${element.type.name}[${index}]` })
  return make_measure(measure, { font_size: resolve_font_size(element.props.font_size, measure) })
}

// References describe established boxes, not offers. Missing axes stay missing.
function copy_reference(reference: ReferenceBox = {}, path = 'reference'): ReferenceBox {
  const result: { width?: number; height?: number } = {}
  for (const axis of ['width', 'height'] as const) {
    const value = reference[axis]
    if (value !== undefined) result[axis] = nonnegative(value, `${path}.${axis}`)
  }
  return own_reference(result)
}

// Cache exactly the inputs visible to geometry. Diagnostic paths are not geometry.
function query_key(
  request: LayoutRequest, style: string, measure: LengthContext, epoch: number,
  coordinates?: Coordinates, math?: MathContext,
): string {
  // Style is an already-serialized complete JSON object, so concatenating it
  // after a complete JSON array is unambiguous without re-escaping its strings.
  const { width, height } = request
  return JSON.stringify([width.kind, width.kind === 'natural' ? null : width.value,
    height.kind, height.kind === 'natural' ? null : height.value,
    measure.reference.width, measure.reference.height, epoch,
    coordinates, projection_key(coordinates?.projection), math]) + style
}

class LayoutError extends Error {
  readonly path: string

  // Preserve the original failure while identifying its element instance in the tree.
  constructor(path: string, cause: unknown) {
    super(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'LayoutError'
    this.path = path
  }
}

// Retained elements can see indefinitely many sizes and inherited styles.
// Keep a small insertion-ordered working set without rounding query inputs.
function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.set(key, value)
  if (cache.size > 32) cache.delete(cache.keys().next().value!)
}

// A retained child usually sees the same allocation on the next frame.
// Compare the last ordinary query before copying or serializing its inputs.
// Coordinate and math contexts still go through the full cache key.
type Recent = { request: LayoutRequest; reference: ReferenceBox; fragment: Fragment }
type History = {
  results: Map<string, Fragment>
  active: Set<string>
  inherited?: Style
  resolved?: Style
  recent?: Recent
}

function same_axis(a: AxisRequest, b: AxisRequest): boolean {
  if (b.kind === 'natural') return a?.kind === 'natural'
  return a?.kind === b.kind && a.value === b.value
}

class LayoutPass {
  #cache = new WeakMap<Element, History>()
  #prepared = new WeakMap<Element, Map<string, unknown>>()
  #resources = new Map<string, Resource>()
  #style_keys = new WeakMap<Style, string>()
  #styles = new Map<string, Style>()
  #epoch = 0
  #queries = 0
  #layouts = 0
  #hits = 0

  // Resources and cache lifetimes belong to this pass, never to source elements.
  constructor(resources: Readonly<Record<string, Resource>> = {}) {
    if (!resources.fonts) this.set_resource('fonts', new Fonts(), 0)
    if (!resources.text_mode) this.set_resource('text_mode', 'path', 'path')
    for (const [name, resource] of Object.entries(resources)) {
      this.set_resource(name, resource.value, resource.version)
    }
  }

  // Version changes conservatively invalidate the whole pass until finer reuse is useful.
  set_resource(name: string, value: unknown, version: string | number): void {
    const old = this.#resources.get(name)
    if (old && old.value === value && old.version === version) return
    this.#resources.set(name, freeze_owned({ value, version }))
    this.#epoch++
    this.#cache = new WeakMap()
    this.#prepared = new WeakMap()
  }

  // Resource access occurs during measurement; the renderer needs no resources.
  resource<T>(name: string, fallback?: T): T {
    const resource = this.#resources.get(name)
    if (!resource) {
      if (fallback !== undefined) return fallback
      throw new Error(`Missing layout resource: ${name}`)
    }
    return resource.value as T
  }

  // Counters make repeated queries and reuse observable without changing results.
  get stats() {
    return freeze_owned({ queries: this.#queries, layouts: this.#layouts, hits: this.#hits })
  }

  // Natural queries and final allocations run the same element implementation.
  layout(element: Element, request = make_request(), context: LayoutContext = {}): Fragment {
    if (!(element instanceof Element)) throw new TypeError('Layout requires a next Element')
    const path = context.path ?? element.type.name
    this.#queries++

    try {
      let history = this.#cache.get(element)
      if (!history) {
        history = { results: new Map(), active: new Set() }
        this.#cache.set(element, history)
      }
      const { results: cache, active, recent } = history
      const resolved = history.inherited === context.style ? history.resolved : undefined
      if (resolved && recent && !context.coordinates && !context.math && context.reference !== null
        && same_axis(request.width, recent.request.width) && same_axis(request.height, recent.request.height)
        && context.reference?.width === recent.reference.width
        && context.reference?.height === recent.reference.height) {
        this.#hits++
        return recent.fragment
      }

      request = make_request(request)
      const reference = copy_reference(context.reference)
      const inherited = make_measure({ reference, path })
      // Only engine-owned styles can safely match by identity.
      let style = resolved ?? resolve_style(element.props, context.style, inherited)
      const reusable = context.style === undefined || is_resolved_style(context.style)
      // A rebuilt parent can pass the same style to its retained children.
      let style_key = this.#style_keys.get(style)
      if (style_key === undefined) {
        style_key = JSON.stringify(style)
        const known = this.#styles.get(style_key)
        if (known) style = known
        else {
          remember(this.#styles, style_key, style)
          this.#style_keys.set(style, style_key)
        }
      }
      const measure = make_measure(inherited, { font_size: style.font_size })
      const coordinates = context.coordinates ? copy_coordinates(context.coordinates) : undefined
      const math = context.math ? copy_math_context(context.math) : undefined
      const key = query_key(request, style_key, measure, this.#epoch, coordinates, math)
      const retain = (fragment: Fragment) => {
        history.inherited = reusable ? context.style : undefined
        history.resolved = reusable ? style : undefined
        history.recent = reusable && !coordinates && !math ? { request, reference, fragment } : undefined
        return fragment
      }
      const cached = cache.get(key)
      if (cached) {
        this.#hits++
        return retain(cached)
      }

      // Detect recursive requests without caching failures or poisoning later queries.
      if (active.has(key)) throw new Error('Recursive layout request')
      active.add(key)
      try {
        const own_sizing = resolve_sizing(element.props, measure, request)
        // Only a complete formula entering ordinary layout fits automatically.
        // Internal TeX queries carry a math context; inline text measures its
        // operands naturally. Explicit fit (including false) always takes precedence.
        const auto_fit = element.type.auto_fit && !math && (request.width.kind !== 'natural'
          || request.height.kind !== 'natural' || own_sizing.width.max < Infinity || own_sizing.height.max < Infinity)
        const fit = fitting_mode(element.props.fit === undefined && auto_fit ? true : element.props.fit)
        const fitting = fit && fitting_requests(request, own_sizing)
        const sizing = fitting ? fitting.intrinsic : own_sizing
        const prepared = fitting ? fitting.natural : prepare_request(request, sizing)
        const query: LayoutQuery = freeze_owned({
          request: prepared, sizing, style, measure, coordinates, math,
          child: (child, offer, basis = {}, index = 0, context = {}) => this.layout(child, offer, {
            style, coordinates, math, ...context, reference: basis, path: `${path}/${child.type.name}[${index}]`,
          }),
          resource: <T>(name: string, fallback?: T) => this.resource<T>(name, fallback),
          // Preparation depends on inherited style, math context, and resources.
          // Local offers and percentage references do not affect it.
          prepare: <T>(name: string, compute: () => T): T => {
            const cache = this.#prepared.get(element) ?? new Map<string, unknown>()
            this.#prepared.set(element, cache)
            const key = JSON.stringify([name, this.#epoch, math]) + style_key
            if (!cache.has(key)) remember(cache, key, compute())
            return cache.get(key) as T
          },
        })

        // Resizing a fitted element can reuse its natural drawing. This key
        // includes every input visible to the source layout, but not the target.
        const intrinsic_key = fitting
          ? `intrinsic:${query_key(prepared, style_key, measure, this.#epoch, coordinates, math)}` : undefined
        let result = intrinsic_key ? cache.get(intrinsic_key) : undefined
        if (result) this.#hits++
        else {
          this.#layouts++
          result = element.type.layout(element, query)
          // Bind before fitting so the picker follows the same transform as the drawing.
          const target = element_target(element.props, result.size, measure)
          if (target) result = with_hit(result, target)
        }
        const size = finish_size(result.size, prepared, sizing)
        if (size.width !== result.size.width || size.height !== result.size.height) {
          throw new Error('Element returned a size outside its sizing policy; use finish_size')
        }
        if (fitting) {
          remember(cache, intrinsic_key!, result)
          // Attach a leaf's fallback connection before scaling so its boundary
          // follows the visible source, not a potentially letterboxed target.
          if (element.props.id !== undefined && result.connection === undefined) {
            result = fragment_metadata(result, {
              connection: { id: element.props.id, boundary: make_rect(0, 0, size.width, size.height) } })
          }
          result = fit_fragment(result, fitting.request, fitting.target, fit!, element.props.fit_align)
        }
        // An id makes any element connectable; elements may refine the boundary.
        const { id } = element.props
        const connection = id === undefined ? result.connection
          : { id, boundary: result.connection?.boundary ?? make_rect(0, 0, result.size.width, result.size.height) }
        const fragment = source_fragment(fragment_metadata(result, { name: element.type.name,
          debug: element.props.debug ?? result.debug, connection }), element.props.source_key)
        remember(cache, key, fragment)
        return retain(fragment)
      } finally {
        active.delete(key)
      }
    } catch (error) {
      if (error instanceof LayoutError || error instanceof UnresolvedLengthError) throw error
      throw new LayoutError(path, error)
    }
  }
}

export { LayoutPass, LayoutError, child_measure }
export type { LayoutContext, LayoutQuery, Resource }
