import { resolve_alignment } from '../lib/composition'
import type { AlignmentValue } from '../lib/composition'
import { Element, element_children } from '../engine/element'
import type { Child, ElementProps } from '../engine/element'
import { HandleRef } from '../engine/handle'
import type { HandleBinding, HandleInverse } from '../interact'
import { make_fragment, place_fragment } from '../engine/fragment'
import { make_point, make_rect } from '../engine/geometry'
import { coordinate_point } from '../engine/coordinates'
import type { Coordinates } from '../engine/coordinates'
import type { Size } from '../engine/geometry'
import { read_coordinate } from '../engine/coordinate'
import type { CoordinatePosition } from '../engine/coordinate'
import { available, make_request, shape_size } from '../engine/layout'
import type { LayoutRequest } from '../engine/layout'
import type { LayoutQuery } from '../engine/pass'
import { child_measure } from '../engine/pass'

type AnchorValue = Exclude<AlignmentValue, 'stretch' | 'fill'>
type Anchor = AnchorValue | Readonly<{ x?: AnchorValue; y?: AnchorValue }>
  | readonly [x: AnchorValue, y: AnchorValue]
type PositionSpec = Readonly<{
  pos?: CoordinatePosition
  anchor?: Anchor
  handle?: HandleBinding | HandleRef
  interactive_only?: boolean
}>
type GroupProps = ElementProps & Readonly<{ clip?: boolean; drag?: HandleInverse | HandleRef }>

// Only canvases interpret drag. Keep the updater out of immutable source data.
function canvas_props<T extends GroupProps>(props: T): T {
  const { drag } = props
  if (drag === undefined || drag instanceof HandleRef) return props
  if (typeof drag !== 'function') throw new TypeError('drag needs an updater function')
  return { ...props, drag: new HandleRef(drag) }
}

// The canvas owns the gesture, in the same frame used to position its children.
function drag_frame({ drag }: GroupProps, coordinates?: Coordinates) {
  return drag instanceof HandleRef ? { ref: drag, coordinates } : undefined
}

// A canvas selects its extent before measuring children. Finite offers are used
// in full; a preferred aspect can derive a missing axis. There is no child-sized
// fallback or percentage feedback, so an unbounded canvas needs explicit sizing.
function group_size(query: LayoutQuery) {
  const missing = (['width', 'height'] as const).filter(axis => query.request[axis].kind === 'natural')
  if (missing.length && (missing.length === 2 || query.sizing.aspect === undefined)) {
    throw new TypeError(`Group needs a finite ${missing.join(' and ')}; provide dimensions or an offer, `
      + 'or one dimension and aspect')
  }
  return shape_size(query.request, query.sizing)
}

// Dedicated controls are absent from static layouts, including their ink.
function positioned_children(children: Child, query: LayoutQuery) {
  const elements = element_children(children)
  if (!elements.some(item => item.props.interactive_only)) return elements
  return query.resource<boolean>('interactive', false) ? elements : elements.filter(item => !item.props.interactive_only)
}

// Group and Graph share placement. Only Graph supplies a data coordinate
// system. Capture the resolved position before subtracting the child's anchor.
function position_child(element: Element, query: LayoutQuery, size: Size,
  request: LayoutRequest, index: number, coordinates?: Coordinates) {
  const { pos, handle, anchor = pos === undefined ? 'start' : 'center' } = element.props
  const measure = child_measure(element, query, index, size)
  const { path } = measure
  const align = resolve_alignment(anchor, `${path}.anchor`)
  if (typeof align.x !== 'number' || typeof align.y !== 'number') {
    throw new TypeError(`${path}.anchor selects a point; use width and height to size the child`)
  }

  // A grip must have a reversible mapping back to the authored units.
  if (handle !== undefined && (coordinates?.projection || pos === undefined ||
      !Object.values(read_coordinate(pos)).every(value => typeof value === 'number'))) {
    throw new TypeError(`${path}.handle requires a numeric Cartesian pos`)
  }
  const point = pos === undefined ? make_point()
    : coordinate_point(pos, size, measure, coordinates, 'pos')
  if (!point) return place_fragment(make_fragment({ size: { width: 0, height: 0 } }))
  const fragment = query.child(element, request, size, index, coordinates ? { coordinates } : undefined)
  const offset = make_point(point.x - fragment.size.width * align.x,
    point.y - fragment.size.height * align.y)
  const placed = place_fragment(fragment, offset)
  return handle instanceof HandleRef ? { ...placed, handle: { ref: handle, point, coordinates } } : placed
}

class Group extends Element<GroupProps> {
  static normalize = canvas_props
  static layout(props: GroupProps, query: LayoutQuery) {
    const size = group_size(query)
    const request = make_request({ width: available(size.width), height: available(size.height) })
    const children = positioned_children(props.children, query).map((element, index) =>
      position_child(element, query, size, request, index))

    // Source order is paint order. The canvas owns its size, while fragment bounds
    // retain child overflow, including when an optional canvas clip hides the ink.
    const clip = props.clip ? make_rect(0, 0, size.width, size.height) : undefined
    return make_fragment({ size, children, clip, drag: drag_frame(props) })
  }
}

export { Group, group_size, canvas_props, drag_frame, position_child, positioned_children }
export type { GroupProps, PositionSpec, Anchor, AnchorValue }
