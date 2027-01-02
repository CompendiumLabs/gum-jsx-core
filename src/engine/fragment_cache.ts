import { hit_views, is_owned_fragment, type Fragment } from './fragment'

type Entry<T> = {
  source: Fragment
  value: T
  children: Entry<T>[]
  refs: number
}

// The current root and each placement own a reference. Acquiring the next
// root first lets a branch move between parents without being rebuilt.
class FragmentCache<T> {
  #entries = new WeakMap<Fragment, Entry<T>>()
  #root?: Entry<T>

  constructor(
    private compile: (fragment: Fragment, children: readonly T[]) => T,
    private dispose?: (value: T) => void,
  ) {}

  // A hit skips the entire branch. Handler bindings don't change its drawing.
  #retain(fragment: Fragment): Entry<T> {
    const source = hit_views.get(fragment)?.source ?? fragment
    const cached = this.#entries.get(source)
    if (cached) {
      cached.refs++
      return cached
    }
    const children: Entry<T>[] = []
    try {
      for (const child of source.children) children.push(this.#retain(child.fragment))
      const value = this.compile(source, children.map(child => child.value))
      const entry = { source, value, children, refs: 1 }
      if (is_owned_fragment(source)) this.#entries.set(source, entry)
      return entry
    } catch (error) {
      // A failed compile must leave the last successful tree usable.
      for (const child of children) this.#release(child)
      throw error
    }
  }

  #release(entry: Entry<T>) {
    if (--entry.refs) return
    this.#entries.delete(entry.source)
    this.dispose?.(entry.value)
    for (const child of entry.children) this.#release(child)
  }

  /** Borrow the compiled root until the next successful update or clear. */
  update(fragment: Fragment): T {
    const next = this.#retain(fragment)
    if (this.#root) this.#release(this.#root)
    this.#root = next
    return next.value
  }

  clear(): void {
    if (this.#root) this.#release(this.#root)
    this.#root = undefined
  }
}

export { FragmentCache }
