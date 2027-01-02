import assert from 'node:assert/strict'
import { bind_hits, draw_rect, HitRef, make_fragment, make_rect, place_fragment, render_svg } from '../src'
import { FragmentCache, FragmentDecoder, FragmentEncoder } from '../src/engine/output'

const size = { width: 80, height: 40 }
const ref = new HitRef()
const mark = make_fragment({ size, hit: { ref }, draw: [
  draw_rect(make_rect(0, 0, 10, 8), { fill: 'red', stroke: 'none', stroke_width: 0 }),
] })
const pair = make_fragment({ size, children: [place_fragment(mark), place_fragment(mark, [20, 0])] })
const moved = make_fragment({ size, clip: make_rect(0, 0, 50, 40),
  children: [place_fragment(mark, [30, 5], [2, 0, 0, 1, 0, 0])] })

// One resource per identity, including across a failed replacement.
let count = 0
const freed: number[] = []
const cache = new FragmentCache<number>((node, children) => {
  if (node.name === 'fail') throw Error('failed')
  if (node === pair) assert.deepEqual(children, [1, 1])
  return ++count
}, id => freed.push(id))
assert.equal(cache.update(pair), 2)
assert.equal(cache.update(bind_hits(pair, new Map([[ref, new HitRef()]]))), 2)
assert.throws(() => cache.update(make_fragment({ size, name: 'fail', children: [place_fragment(moved)] })))
assert.deepEqual(freed, [3])
assert.equal(cache.update(pair), 2)
assert.equal(cache.update(moved), 4)
assert.deepEqual(freed, [3, 2])
cache.clear()
cache.clear()
assert.deepEqual(freed, [3, 2, 4, 1])

// Round-trip through JSON. A bad or missing update needs a new snapshot.
const encoder = new FragmentEncoder(), decoder = new FragmentDecoder()
const first = encoder.encode(pair)
assert.equal(first.nodes.length, 2)
const a = decoder.decode(JSON.parse(JSON.stringify(first)))
const child = a.children[0].fragment
assert.equal(a.children[1].fragment, child)
assert.equal(child.hit, undefined)
const change = encoder.encode(moved)
assert.equal(change.nodes.length, 1)
assert.deepEqual(change.drop, [first.root])
assert.throws(() => decoder.decode({ ...change, root: 999 }), /Missing fragment/)
const b = decoder.decode(JSON.parse(JSON.stringify(change)))
assert.equal(b.children[0].fragment, child)
assert.equal(render_svg(b), render_svg(moved))
const same = encoder.encode(moved)
assert.equal(same.nodes.length, 0)
assert.equal(decoder.decode(same), b)
assert.throws(() => new FragmentDecoder().decode(same), /Missing fragment update/)
encoder.clear()
assert.equal(render_svg(decoder.decode(encoder.encode(pair))), render_svg(pair))
console.log('ok - retained fragment resources and incremental drawing updates')
