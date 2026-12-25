// Internal utilities shared by the signal, render, and i18n modules.

/**
 * Key of the function that re-runs an effect, set on the disposer that
 * `effect()` returns. Re-running keeps the effect's creation order, which a
 * replacement effect would lose.
 *
 * @internal
 */
export const RUN: unique symbol = Symbol();

/**
 * Key that a signal proxy answers with its object, so a proxy is stored and
 * wrapped as its object.
 *
 * @internal
 */
export const RAW_KEY: unique symbol = Symbol();

/**
 * Returns the object of a signal proxy, or any other value as is.
 *
 * @internal
 */
export function unwrap(value: any): any {
  return value?.[RAW_KEY] ?? value;
}

/**
 * The current update pass: a getter that effects read is computed once in each.
 * A new `id` drops every cached value.
 *
 * @internal
 */
export const PASS = { id: 0, depth: 0 };

/**
 * Runs `fn` as an update pass, or as a part of the one that is running.
 *
 * @internal
 */
export function inPass<T>(fn: () => T): T {
  if (!PASS.depth++) PASS.id++;
  try {
    return fn();
  } finally {
    PASS.depth--;
  }
}

/**
 * Reports an error without throwing, so the caller keeps running: through
 * `reportError` where available (so it reaches `window.onerror`), otherwise to
 * the console.
 *
 * @internal
 */
export function report(error: unknown): void {
  (globalThis.reportError || console.error)(error);
}

/**
 * Checks whether `obj` has `key` as an own property, safely for objects with
 * a null prototype or an overridden `hasOwnProperty`.
 *
 * @internal
 */
export function hasOwn(obj: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Returns the entry for `key`, creating and storing it with `create` when missing.
 *
 * @internal
 */
export function getOrCreate<K, V>(
  map: { get(key: K): V | undefined; set(key: K, value: V): unknown },
  key: K,
  create: () => V,
): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = create()));
  return value;
}
