import { freeze_owned } from '../lib/immutable'
import { copy_text, type Drawing, type TextDraw } from './drawing'
import { make_fragment, type Fragment, type Placement } from './fragment'
import { FragmentCache } from './fragment_cache'

// Only the drawing crosses the boundary. Placements refer to earlier records
// so the receiver can reconstruct repeated children with the same identity.
type Child = Pick<Placement, 'offset' | 'transform'> & { readonly id: number }
type Glyph = readonly [id: number, x: number, y: number, advance: number, text: string]
type Run = Omit<TextDraw, 'glyphs'> & { readonly font: number; readonly glyphs: readonly Glyph[] }
type Node = Pick<Fragment, 'size' | 'clip' | 'clip_path' | 'debug' | 'content'> & {
  readonly id: number
  readonly draw: readonly (Drawing | Run)[]
  readonly children: readonly Child[]
}
type FragmentUpdate = Readonly<{
  base: number | null
  root: number
  nodes: readonly Node[]
  drop: readonly number[]
  fonts?: readonly string[]
}>

class FragmentEncoder {
  constructor(private font_id?: (text: TextDraw) => string) {}

  #next = 0
  #base: number | null = null
  #nodes: Node[] = []
  #drop: number[] = []
  #fonts: string[] = []

  // Intern only the faces needed by this update. Bytes travel out of band.
  #drawing(draw: Drawing): Drawing | Run {
    if (!this.font_id || draw.kind !== 'text' || !draw.glyphs || draw.color_font) return draw
    const key = this.font_id(draw)
    if (!key) throw new Error(`Missing font ID for ${draw.font_family}`)
    let font = this.#fonts.indexOf(key)
    if (font < 0) font = this.#fonts.push(key) - 1
    const glyphs = draw.glyphs.map(({ id, x, y, advance, text }) =>
      freeze_owned([id, x, y, advance, text] as const))
    return freeze_owned({ ...draw, font, glyphs: freeze_owned(glyphs) })
  }

  #cache = new FragmentCache<number>((fragment, ids) => {
    const id = ++this.#next
    const { size, draw, clip, clip_path, debug } = fragment
    const children = fragment.children.map(({ offset, transform }, i) =>
      freeze_owned({ id: ids[i], offset, transform }))
    const drawings = this.font_id ? freeze_owned(draw.map(d => this.#drawing(d))) : draw
    this.#nodes.push(freeze_owned({ id, size, draw: drawings, clip, clip_path, debug,
      content: debug ? fragment.content : undefined, children: freeze_owned(children) }))
    return id
  }, id => this.#drop.push(id))

  /** Emit a snapshot first, then ordered updates relative to the last root. */
  encode(fragment: Fragment): FragmentUpdate {
    const base = this.#base
    try {
      const root = this.#cache.update(fragment)
      this.#base = root
      return freeze_owned({ base, root, nodes: freeze_owned(this.#nodes), drop: freeze_owned(this.#drop),
        ...(this.#fonts.length ? { fonts: freeze_owned(this.#fonts) } : {}) })
    } finally {
      this.#nodes = []
      this.#drop = []
      this.#fonts = []
    }
  }

  /** Start the next transmission with a self-contained snapshot. */
  clear(): void {
    this.#cache.clear()
    this.#drop = []
    this.#base = null
  }
}

class FragmentDecoder {
  constructor(private font_data?: (id: string) => (() => ArrayBuffer) | undefined) {}

  #root: number | null = null
  #nodes = new Map<number, Fragment>()

  /** Apply a complete update before retiring any part of the current tree. */
  decode({ base, root, nodes, drop, fonts }: FragmentUpdate): Fragment {
    if (base !== null && base !== this.#root) throw new Error('Missing fragment update')
    const previous = base === null ? new Map<number, Fragment>() : this.#nodes
    const added = new Map<number, Fragment>()
    const removed = new Set(drop)
    const readers = fonts?.map(id => this.font_data?.(id))
    function drawing(draw: Drawing | Run): Drawing {
      if (!('font' in draw)) return draw
      const reader = readers?.[draw.font]
      if (!reader) throw new Error(`Missing font ${fonts?.[draw.font] ?? draw.font}`)
      const glyphs = draw.glyphs.map(([id, x, y, advance, text]) => ({ id, x, y, advance, text }))
      return copy_text({ ...draw, glyphs }, reader)
    }
    function lookup(id: number): Fragment {
      const node = added.get(id) ?? previous.get(id)
      if (!node || removed.has(id)) throw new Error(`Missing fragment ${id}`)
      return node
    }
    for (const { id, size, draw, clip, clip_path, debug, content, children } of nodes) {
      if (previous.has(id) || added.has(id)) throw new Error(`Duplicate fragment ${id}`)
      added.set(id, make_fragment({ size, draw: draw.map(drawing), clip, clip_path, debug, content,
        children: children.map(({ id, offset, transform }) => ({ fragment: lookup(id), offset, transform })),
      }))
    }
    const result = lookup(root)
    for (const id of removed) previous.delete(id)
    for (const [id, node] of added) previous.set(id, node)
    this.#nodes = previous
    this.#root = root
    return result
  }

  clear(): void {
    this.#nodes.clear()
    this.#root = null
  }
}

export { FragmentEncoder, FragmentDecoder, type FragmentUpdate }
