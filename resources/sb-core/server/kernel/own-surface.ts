/**
 * ArcaneMP copies an object's own properties when it hands it to another resource. Class methods
 * and getters live on the prototype, so another resource would get a player with no `notify()`
 * and no `data`. This copies the named ones onto the instance itself (bound, so `this` still
 * works). Only list the public surface: everything visible gets copied on every hand-over.
 */
export function exposeOwn<T extends object>(obj: T, keys: readonly string[]): T {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) continue;
    let desc: PropertyDescriptor | undefined;
    for (let proto = Object.getPrototypeOf(obj); proto && !desc; proto = Object.getPrototypeOf(proto)) {
      desc = Object.getOwnPropertyDescriptor(proto, key);
    }
    if (!desc) throw new Error(`exposeOwn: ${key} does not exist`);
    if (desc.get) {
      Object.defineProperty(obj, key, { get: desc.get.bind(obj), enumerable: true, configurable: true });
    } else if (typeof desc.value === 'function') {
      Object.defineProperty(obj, key, { value: desc.value.bind(obj), enumerable: true, writable: true, configurable: true });
    }
  }
  return obj;
}
