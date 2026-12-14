import type { HandleBinding } from '../interact'

// Elements and their placements share an immutable token. A callback lives
// only as long as its token, even across simultaneous poses of the same model.
const bindings = new WeakMap<HandleRef, HandleBinding>()

class HandleRef {
  readonly label?: string

  constructor(binding: HandleBinding) {
    if (typeof binding !== 'function') {
      if (!Array.isArray(binding) || binding.length !== 2 || binding[0] === binding[1]
        || ![binding[0], binding[1]].every(key => typeof key === 'string' && key)) {
        throw new TypeError('handle needs an updater function or two distinct parameter names')
      }
      binding = Object.freeze([binding[0], binding[1]] as const)
      this.label = binding.join(', ')
    }
    bindings.set(this, binding)
    Object.freeze(this)
  }
}

function handle_binding(ref: HandleRef) {
  const binding = bindings.get(ref)
  if (!binding) throw new TypeError('Missing handle binding')
  return binding
}

export { HandleRef, handle_binding }
