import type { Point, Rect, RectRadii } from './geometry'

// Independent corner radii use the same SVG outline for drawings and clips.
function rect_path(rect: Rect, radius: Exclude<RectRadii, Point>, number: (value: number) => string): string {
  const { x, y, width, height } = rect, right = x + width, bottom = y + height
  // A zero radius on either axis makes that corner square, as on SVG rects.
  const square = (r: Point) => r.x === 0 || r.y === 0 ? { x: 0, y: 0 } : r
  const tl = square(radius.tl), tr = square(radius.tr), br = square(radius.br), bl = square(radius.bl)
  const arc = (r: Point, x: number, y: number) => r.x && r.y
    ? `A${number(r.x)} ${number(r.y)} 0 0 1 ${number(x)} ${number(y)}` : `L${number(x)} ${number(y)}`
  return `M${number(x + tl.x)} ${number(y)}L${number(right - tr.x)} ${number(y)}`
    + arc(tr, right, y + tr.y) + `L${number(right)} ${number(bottom - br.y)}`
    + arc(br, right - br.x, bottom) + `L${number(x + bl.x)} ${number(bottom)}`
    + arc(bl, x, bottom - bl.y) + `L${number(x)} ${number(y + tl.y)}` + arc(tl, x + tl.x, y) + 'Z'
}

function svg_font_family(family: string): string {
  // Ordinary family names need no inner quotes. Quote punctuation and CSS keywords.
  const bare_family = /^[a-z_][\w-]*(?: [a-z_][\w-]*)*$/i.test(family)
    && !/^(?:inherit|initial|unset|revert|revert-layer|default|serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|emoji|math|fangsong|caption|icon|menu|message-box|small-caption|status-bar)$/i.test(family)
  return bare_family ? family : `'${family.replace(/[\\']/g, '\\$&')}'`
}

export { rect_path, svg_font_family }
