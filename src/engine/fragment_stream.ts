import { freeze_owned } from '../lib/immutable'
import { make_fragment, type Fragment, type Placement } from './fragment'
import { FragmentCache } from './fragment_cache'

// Only the drawing crosses the boundary. Placements refer to earlier records
// so the receiver can reconstruct repeated children with the same identity.
type Child = Pick<Placement, 'offset' | 'transform'> & { readonly id: number }
type Node = Pick<Fragment, 'size' | 'draw' | 'clip' | 'clip_path' | 'debug' | 'content'> & {
  readonly id: number
  readonly children: readonly Child[]
}
type FragmentUpdate = Readonly<{
  base: number | null
  root: number
  nodes: readonly Node[]
  drop: readonly number[]
}>

class FragmentEncoder {
  #next = 0
  #base: number | null = null
  #nodes: Node[] = []
  #drop: number[] = []
  #cache = new FragmentCache<number>((fragment, ids) => {
    const id = ++this.#next
    const { size, draw, clip, clip_path, debug } = fragment
    const children = fragment.children.map(({ offset, transform }, i) =>
      freeze_owned({ id: ids[i], offset, transform }))
    this.#nodes.push(freeze_owned({ id, size, draw, clip, clip_path, debug,
      content: debug ? fragment.content : undefined, children: freeze_owned(children) }))
    return id
  }, id => this.#drop.push(id))

  /** Emit a snapshot first, then ordered updates relative to the last root. */
  encode(fragment: Fragment): FragmentUpdate {
    const base = this.#base
    try {
      const root = this.#cache.update(fragment)
      this.#base = root
      return freeze_owned({ base, root, nodes: freeze_owned(this.#nodes), drop: freeze_owned(this.#drop) })
    } finally {
      this.#nodes = []
      this.#drop = []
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
  #root: number | null = null
  #nodes = new Map<number, Fragment>()

  /** Apply a complete update before retiring any part of the current tree. */
  decode({ base, root, nodes, drop }: FragmentUpdate): Fragment {
    if (base !== null && base !== this.#root) throw new Error('Missing fragment update')
    const previous = base === null ? new Map<number, Fragment>() : this.#nodes
    const added = new Map<number, Fragment>()
    const removed = new Set(drop)
    function lookup(id: number): Fragment {
      const node = added.get(id) ?? previous.get(id)
      if (!node || removed.has(id)) throw new Error(`Missing fragment ${id}`)
      return node
    }
    for (const { id, size, draw, clip, clip_path, debug, content, children } of nodes) {
      if (previous.has(id) || added.has(id)) throw new Error(`Duplicate fragment ${id}`)
      added.set(id, make_fragment({ size, draw, clip, clip_path, debug, content,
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
