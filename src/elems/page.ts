import type { LayoutQuery } from '../engine/pass'
import { fit_scale, layout_content } from '../lib/composition'
import { Element } from '../engine/element'
import type { ElementProps, ElementType } from '../engine/element'
import { make_fragment, place_fragment, transform_guides } from '../engine/fragment'
import type { FragmentSpec, Placement } from '../engine/fragment'
import { make_rect, make_point, make_size, make_insets, inflate_size } from '../engine/geometry'
import { finish_size } from '../engine/layout'
import { draw_rect } from '../engine/drawing'
import { theme_color } from '../engine/theme'
import { normalize_length } from '../engine/units'
import { layout_layers } from './group'

// Subclasses can use ordinary element dimensions; plain Page validates pixels.
type PageProps = ElementProps & Readonly<{ background?: string }>

// Components keep their source layout descriptor even when adopting a new name.
const page_layouts = new WeakSet<ElementType['layout']>()

// Recognize page behavior through protocol adoption as well as subclassing.
function is_page(element: Element): element is Page {
  return page_layouts.has(element.type.layout)
}

// Page subclasses share viewport painting while choosing their own sizing and
// content layout. Plain pages clip; embedded slide layouts can leave ink visible.
function page_fragment(props: Pick<PageProps, 'background'>, query: LayoutQuery,
  layout: FragmentSpec, clip = true) {
  const { width, height } = layout.size
  const area = make_rect(0, 0, width, height)
  const background = theme_color(props.background ?? 'none', query.style.theme)
  const draw = background === 'none' ? [] : [draw_rect(area,
    { fill: background, stroke: 'none', stroke_width: 0, opacity: query.style.opacity })]
  return make_fragment({ ...layout, clip: clip ? area : undefined, draw })
}

// Measure the primary at the offered width before fitting the complete page.
function page_content(child: Element | undefined, query: LayoutQuery, index: number) {
  const layout = layout_content(child, query, make_insets(), 'start', index)
  const { request, sizing } = query
  const { width, height } = request
  let { placement, guides } = layout

  // Hugging axes include the primary's reserved labels. Exact axes clip them.
  const reserved = placement?.fragment.outset ?? make_insets()
  const measured = placement?.fragment.size ?? layout.size
  const outset = make_insets({
    ...(width.kind === 'exact' ? {} : { left: reserved.left, right: reserved.right }),
    ...(height.kind === 'exact' ? {} : { top: reserved.top, bottom: reserved.bottom }),
  })
  const extent = inflate_size(make_size(
    width.kind === 'exact' ? layout.size.width : Math.max(layout.size.width, measured.width),
    height.kind === 'exact' ? layout.size.height : Math.max(layout.size.height, measured.height),
  ), outset)
  if (placement && (outset.left || outset.top)) {
    const offset = make_point(placement.offset.x + outset.left, placement.offset.y + outset.top)
    placement = place_fragment(placement.fragment, offset)
    guides = transform_guides(guides, outset.top)
  }

  // Only maxima on hugging axes shrink the drawing. A fixed or minimum
  // dimension can still leave extra room for layers across the viewport.
  const limits = {
    width: width.kind !== 'exact' && Number.isFinite(sizing.width.max) ? sizing.width.max : undefined,
    height: height.kind !== 'exact' && Number.isFinite(sizing.height.max) ? sizing.height.max : undefined,
  }
  const scale = fit_scale(extent, limits, true)
  const size = finish_size(make_size(extent.width * scale, extent.height * scale), request, sizing)

  // Express the final page in drawing units so all layers share one scale.
  const content = scale ? make_rect(0, 0, size.width / scale, size.height / scale)
    : make_rect(0, 0, extent.width, extent.height)
  return { size, content, placement, guides, scale }
}

// Scale the complete drawing, including annotation offsets and drag anchors.
function scale_layer({ fragment, offset, position }: Placement, scale: number): Placement {
  const placed = place_fragment(fragment, make_point(offset.x * scale, offset.y * scale),
    [scale, 0, 0, scale, 0, 0])
  return position ? { ...placed, position: make_point(position.x * scale, position.y * scale) } : placed
}

class Page<Props extends PageProps = PageProps, Input extends PageProps = Props> extends Element<Props, Input> {
  // Register the descriptor once constructed; source data stays immutable.
  constructor(...args: [props?: Input] | [type: ElementType, props: Props]) {
    super(...args)
    page_layouts.add(this.type.layout)
  }

  static layout(props: PageProps, query: LayoutQuery) {
    // Omitted axes hug content. Specified viewport lengths remain explicit pixels;
    // a tight resize changes layout rather than magnifying a completed drawing.
    for (const axis of ['width', 'height'] as const) {
      const length = props[axis]
      if (length === 'fill' || length !== undefined
        && normalize_length(length, `${query.measure.path}.${axis}`).unit !== 'px') {
        throw new TypeError(`Page.${axis} requires pixels: px() or a "px" string`)
      }
    }
    const { size, guides, children, scale } = layout_layers(props.children, query,
      (child, index) => page_content(child, query, index))
    return page_fragment(props, query, {
      size, canvas: children.length > 1 ? {} : undefined,
      children: scale === 1 ? children : children.map(child => scale_layer(child, scale)),
      guides: scale === 1 ? guides : transform_guides(guides, 0, scale),
    })
  }
}

export { Page, page_fragment, is_page }
export type { PageProps }
export { Rect } from './shapes'
export type { RectProps } from './shapes'
