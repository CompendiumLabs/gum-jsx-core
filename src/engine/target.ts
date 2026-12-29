import { nonnegative } from '../lib/checks'
import { freeze_owned } from '../lib/immutable'
import type { Fragment, Placement } from './fragment'
import type { Point, Size } from './geometry'
import { resolve_length } from './units'
import type { Length, LengthContext } from './units'

type HitArea = 'paint' | 'bounds' | 'center'
type Hit = Readonly<{
  id?: string
  index?: number
  point: Point
  local: Point
  distance: number
  fragment: Fragment
  placement?: Placement
  occurrence: number
}>
type Drag = Readonly<{ hit: Hit; x: number; y: number; dx: number; dy: number; pixels: Point }>
type PointerInput = Readonly<{
  type: 'down' | 'move' | 'up' | 'cancel'
  id: string | number
  device: string
}>
type PointerEvent = PointerInput & Drag
type HitHandler = (hit: Hit) => void
type Handlers<T extends Hit = Hit> = Readonly<{
  click?(hit: T): void
  drag?(event: Drag): void
  pointer?(event: PointerEvent): void
  hover?(hit: T): void
  enter?(hit: T): void
  leave?(hit: T): void
}>
type HitProps = Handlers & Readonly<{
  hit_id?: string
  hit_padding?: Length
  hit_area?: HitArea
  hit_ref?: HitRef
}>
type HitTarget = Readonly<{
  id?: string
  index?: number
  area?: HitArea
  padding?: number
  ref?: HitRef
}>
type HitSpec = HitTarget & Handlers

// The source and its immutable layouts share a token. No function is copied
// into source data or serialized by an output backend.
const handlers = new WeakMap<HitRef, Handlers>()
const event_names = ['click', 'drag', 'pointer', 'hover', 'enter', 'leave'] as const
class HitRef {
  constructor({ click, drag, pointer, hover, enter, leave }: Handlers = {}) {
    const events = { click, drag, pointer, hover, enter, leave }
    for (const name of event_names) {
      const handler = events[name]
      if (handler !== undefined && typeof handler !== 'function') throw new TypeError(name + ' needs a function')
    }
    handlers.set(this, Object.freeze(events))
    Object.freeze(this)
  }
}

function event_ref(events: Handlers) {
  for (const name of event_names) if (events[name] !== undefined) return new HitRef(events)
}

function bind_handlers<T extends HitProps>(props: T): T {
  const ref = event_ref(props)
  if (!ref) return props
  const { click, drag, pointer, hover, enter, leave, ...data } = props
  return { ...data, hit_ref: ref } as T
}

type HitBindings = ReadonlyMap<HitRef, HitRef>

function hit_handlers(hit: Hit, bindings?: HitBindings): Handlers | undefined {
  const ref = hit.fragment.hit?.ref
  return ref && handlers.get(bindings?.get(ref) ?? ref)
}

function copy_target(spec: HitSpec): HitTarget {
  const { id, index, area, padding } = spec
  const ref = event_ref(spec) ?? spec.ref
  if (id !== undefined && (typeof id !== 'string' || !id)) throw new TypeError('Expected a nonempty hit_id')
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw new TypeError('Invalid hit index')
  if (area !== undefined && !['bounds', 'paint', 'center'].includes(area)) throw new TypeError('Unknown hit_area')
  if (padding !== undefined) nonnegative(padding, 'hit_padding')
  if (ref !== undefined && !handlers.has(ref)) throw new TypeError('Invalid hit handler token')
  return freeze_owned({ id, index, area, padding, ref })
}

function element_target(props: HitProps & { id?: string; source_key?: string },
  size: Size, measure: LengthContext): HitTarget | undefined {
  if (!props.hit_ref && props.hit_id === undefined) return
  const padding = resolve_length(props.hit_padding ?? 0, measure, Math.min(size.width, size.height), 'hit_padding')
  return { id: props.hit_id ?? props.id ?? props.source_key, area: props.hit_area, padding, ref: props.hit_ref }
}

export { HitRef, bind_handlers, copy_target, element_target, hit_handlers }
export type { Handlers, HitBindings, Drag, PointerInput, PointerEvent, Hit, HitHandler, HitArea, HitProps, HitSpec, HitTarget }
