/**
 * Reactive state management via signals and effects.
 *
 * Wraps plain objects in a Proxy that tracks property reads inside
 * effect callbacks and schedules re-runs on writes. Supports
 * isolated contexts, untracked reads, and async getters.
 *
 * @module signal
 */

import {
  getOrCreate,
  hasOwn,
  inPass,
  PASS,
  RAW_KEY,
  report,
  RUN,
  unwrap,
} from "./helpers.js";

/** Internal runtime state used for tracking active effects per context. */
interface Runtime {
  /** The effect whose getter is running; unset inside `untrack()`, a signal write, or an effect setter, so reads there are not tracked. */
  active?: Subscriber | null;
  /** The effect whose getter is running a signal getter, a signal setter, or `untrack()`, so writes made there count as that effect's own. */
  writer?: Subscriber | null;
  /** Effects to re-run on the next trigger; unset when none is scheduled. */
  pending?: Set<Effect> | null;
}

/** Context object that carries runtime metadata keyed by `RUNTIME_KEY`. */
type Context = Record<PropertyKey, Runtime>;

/** The subscribers of a key and, if it is a getter, its cached value. */
type Subscribers = Set<Subscriber> & { memo?: Memo };

/** The subscribers of each key of an object. */
type Deps = Map<PropertyKey, Subscribers>;

/** A reactive effect and its subscriptions. */
interface Effect {
  subs: Set<[Deps, PropertyKey]>;
  /** Creation order; an effect is always created after the one whose run created it. */
  id: number;
  /** Re-runs the effect; an error disposes it and is reported, so the caller keeps running. */
  run: () => void;
}

/** The cached value of a signal getter, dropped with the last subscriber of its key. */
interface Memo {
  subs: Effect["subs"];
  value?: unknown;
  /** The pass in which `value` was computed. */
  pass?: number;
  /** Queues the effects that read the getter. */
  notify: () => void;
}

type Subscriber = Effect | Memo;

/** The one proxy of each wrapped object. */
const PROXIES = new WeakMap<object, Record<PropertyKey, unknown>>();
const RUNTIME_KEY: unique symbol = Symbol();
/** Dependency key for the set of an object's own keys. */
const ITERATE: unique symbol = Symbol();
const GLOBAL: Context = {};
let nextEffectId = 0;

/**
 * Checks whether a function is a class or a built-in constructor (such as
 * `Array` or `Map`), which is stored as is: binding would lose its identity and
 * statics. Only these have a read-only `prototype`; a plain function's is
 * writable, and methods, arrow functions, and bound functions have none.
 */
function isClass(fn: Function): boolean {
  return Object.getOwnPropertyDescriptor(fn, "prototype")?.writable === false;
}

/** Checks whether `key` is an own getter; inherited ones are not checked, as class instances are unsupported. */
function isGetter(obj: object, key: PropertyKey): boolean {
  return !!Object.getOwnPropertyDescriptor(obj, key)?.get;
}

/**
 * Checks whether several readers of a getter can use one value. A DOM node has
 * one place in the document, so each reader needs its own. An array is copied
 * for each reader, which would lose the extra keys of, say, a `match()` result.
 */
function isShareable(value: unknown): boolean {
  const raw = unwrap(value);
  return Array.isArray(raw)
    ? Object.keys(raw).length === raw.length &&
        !raw.some((item) => unwrap(item)?.nodeType)
    : !raw?.nodeType;
}

/** Runs the effects queued by the writes since the last trigger, each once. */
function trigger(runtime: Runtime): void {
  const effects = [...runtime.pending!];
  // Writes made while the effects run start the next batch.
  runtime.pending = null;
  // Creation order runs an outer effect before the ones it created, so it can
  // dispose them before they re-run against state they no longer fit.
  inPass(() => {
    for (const eff of effects.sort((a, b) => a.id - b.id)) eff.run();
  });
}

/** Runs `fn` with the given tracking state, then restores the caller's. */
function runAs<T>(
  runtime: Runtime,
  active: Runtime["active"],
  writer: Runtime["writer"],
  fn: () => T,
): T {
  const { active: outer, writer: outerWriter } = runtime;
  runtime.active = active;
  runtime.writer = writer;
  try {
    return fn();
  } finally {
    runtime.active = outer;
    runtime.writer = outerWriter;
  }
}

/**
 * Resolves the context for a `this` value. Module namespace objects (from
 * `import * as neux` or the UMD global, called as `neux.signal()`) are not
 * contexts and resolve to the global one. A signal stands for its object, as its
 * proxy would wrap the runtime stored on it.
 */
function getContext(thisArg: Record<PropertyKey, any> | void): Context {
  const ctx = unwrap(thisArg);
  return ctx && ctx[Symbol.toStringTag] !== "Module" ? ctx : GLOBAL;
}

/** Returns the runtime of the context for `thisArg`, creating it on first use. */
function getRuntime(thisArg: Record<PropertyKey, any> | void): Runtime {
  return (getContext(thisArg)[RUNTIME_KEY] ||= {});
}

/** Unsubscribes an effect or a cached getter from all tracked properties, dropping keys left without subscribers. */
function unsubscribe(eff: Subscriber): void {
  for (const [deps, key] of eff.subs) {
    // A key's set is only dropped once empty, so it still holds the effect.
    const subs = deps.get(key)!;
    subs.delete(eff);
    if (!subs.size) {
      deps.delete(key);
      if (subs.memo) unsubscribe(subs.memo);
    }
  }
  eff.subs.clear();
}

/**
 * Wraps `data` in a reactive Proxy, or returns its existing proxy; a proxy is
 * returned as is. Nested plain objects and arrays are wrapped on first read,
 * and each method is bound to the proxy once.
 */
function wrap(
  data: Record<PropertyKey, unknown>,
  ctx: Context,
): Record<PropertyKey, unknown> {
  if (data[RAW_KEY]) return data;
  const known = PROXIES.get(data);
  if (known) return known;
  const deps: Deps = new Map();
  /** The function bound to the proxy for each method read from it. */
  let methods: WeakMap<object, unknown> | undefined;

  /** Subscribes the running effect to `key`, and returns the cache if it is a getter. */
  const track = (key: PropertyKey) => {
    const active = ctx[RUNTIME_KEY]?.active;
    if (!active) return;
    const subs = getOrCreate(deps, key, () => {
      const created: Subscribers = new Set();
      if (isGetter(data, key))
        created.memo = { subs: new Set(), notify: () => schedule(key) };
      return created;
    });
    // Record the subscription once per run; a repeated read adds nothing.
    if (!subs.has(active)) {
      subs.add(active);
      active.subs.add([deps, key]);
    }
    return subs.memo;
  };

  /** Queues the effects subscribed to `key`, one timer per context. */
  const schedule = (key: PropertyKey) => {
    const runtime = ctx[RUNTIME_KEY];
    const subs = deps.get(key);
    if (subs?.memo) subs.memo.pass = 0;
    for (const eff of subs ?? []) {
      // An effect is not re-run by its own writes, such as the `length` that
      // `push()` reads and then writes.
      if (eff === runtime.active || eff === runtime.writer) continue;
      if ("notify" in eff) {
        eff.notify();
        continue;
      }
      if (!runtime.pending) {
        runtime.pending = new Set();
        setTimeout(trigger, 0, runtime);
      }
      runtime.pending.add(eff);
    }
  };

  const proxy = new Proxy(data, {
    get(obj, prop, recv) {
      if (prop === RAW_KEY) return obj;
      const memo = track(prop);
      // The getter may have been deleted since. An object that inherits from the
      // signal is another `this` for it.
      if (memo && recv === proxy && isGetter(obj, prop)) {
        if (memo.pass !== PASS.id) {
          const runtime = ctx[RUNTIME_KEY];
          unsubscribe(memo);
          // Writes made by the getter count as the reading effect's own, too.
          memo.value = runAs(
            runtime,
            memo,
            runtime.writer ?? runtime.active,
            () => Reflect.get(obj, prop, recv),
          );
          memo.pass = isShareable(memo.value) ? PASS.id : 0;
        }
        const { value } = memo;
        // Each reader gets its own array, so it may sort it. A signal list is not copied.
        return memo.pass && Array.isArray(value) && !(value as any)[RAW_KEY]
          ? value.slice()
          : value;
      }
      const val = Reflect.get(obj, prop, recv);
      const isFn = typeof val === "function";
      // Checked by prototype, so a plain object with its own `constructor` key is wrapped too.
      const proto =
        typeof val === "object" && val && Object.getPrototypeOf(val);
      // The value of a getter is not wrapped.
      if (
        !(isFn || proto === Object.prototype || proto === Array.prototype) ||
        isGetter(obj, prop)
      )
        return val;
      if (!isFn) return wrap(val as Record<PropertyKey, unknown>, ctx);
      if ((val as any)[RAW_KEY] || isClass(val)) return val;
      return getOrCreate((methods ||= new WeakMap()), val, () => {
        const bound = val.bind(recv);
        // Stored back in a signal, it is not bound again, so it keeps its identity.
        return (bound[RAW_KEY] = bound);
      });
    },

    has(obj, prop) {
      track(prop);
      return prop in obj;
    },

    ownKeys(obj) {
      track(ITERATE);
      return Reflect.ownKeys(obj);
    },

    // Reached by `Object.hasOwn()`, and by `Object.keys()` for every key, so it
    // tracks the set of keys: tracking `prop` would re-run the latter on every
    // value change.
    getOwnPropertyDescriptor(obj, prop) {
      track(ITERATE);
      return Object.getOwnPropertyDescriptor(obj, prop);
    },

    set(obj, prop, value, recv) {
      // A proxy is stored as its object, so the data stays plain and reads back
      // as the same proxy; a setter still gets the proxy, so its writes are reactive.
      const val = Object.getOwnPropertyDescriptor(obj, prop)?.set
        ? value
        : unwrap(value);
      const had = hasOwn(obj, prop);
      const oldLength = Array.isArray(obj) && obj.length;
      let old: unknown;
      // Reads made by a getter or setter do not subscribe the writing effect,
      // but writes made by a setter still count as its own.
      // A context that no effect uses has no runtime yet, and may be frozen.
      const runtime = ctx[RUNTIME_KEY] ?? {};
      const ok = runAs(runtime, null, runtime.writer ?? runtime.active, () => {
        old = obj[prop];
        return Reflect.set(obj, prop, val, recv);
      });
      // A rejected write (e.g. to a getter-only property) changes nothing.
      if (ok) {
        // Both are unwrapped, as a list built from signal items, such as by
        // `filter()`, holds proxies. A method written back is its bound copy.
        if (
          !had ||
          !(
            Object.is(unwrap(old), unwrap(val)) ||
            (val && methods?.get(old as object) === val)
          )
        )
          schedule(prop);
        if (!had) schedule(ITERATE);
        // An index written past the end grows the array without a `length` write.
        if (oldLength !== false && obj.length !== oldLength) {
          schedule("length");
          // A shorter array drops its tail: notify readers of the dropped indices and of the keys.
          if (obj.length < oldLength) {
            for (const k of deps.keys()) {
              if (typeof k === "string" && String(+k) === k && +k >= val)
                schedule(k);
            }
            schedule(ITERATE);
          }
        }
      }
      return ok;
    },

    deleteProperty(obj, prop) {
      const had = hasOwn(obj, prop);
      const ok = Reflect.deleteProperty(obj, prop);
      if (ok && had) {
        schedule(prop);
        schedule(ITERATE);
      }
      return ok;
    },
  });
  PROXIES.set(data, proxy);
  return proxy;
}

/**
 * Creates a reactive proxy around the given data object.
 *
 * Property reads inside an active {@link effect} are automatically tracked.
 * Nested plain objects and arrays are wrapped too; class instances, `Map`,
 * `Set`, `Date`, and objects with a null prototype are returned as is and are
 * not reactive.
 * An object always reads as the same proxy, wherever it is reached from, so
 * `state.selected = state.items[0]` keeps `state.selected === state.items[0]`;
 * a proxy is stored as its plain object. Wrapping an object a second time, or
 * passing a signal to `signal()`, returns the existing proxy and its context.
 * The proxy is not the original object, so `state.items.includes(original)` is
 * `false`; compare a field such as `id`, or an item read from the signal.
 * Writing an index past the end of an array re-runs the effects that read
 * `length`; assigning a smaller `length` re-runs the effects that read
 * `length`, a dropped index, or the keys.
 * Methods are returned bound to the proxy (cached, so a method reads as the
 * same function each time, but not as the original); classes and built-in
 * constructors (so `state.items.constructor === Array`) are returned as is.
 * Reading a read-only, non-configurable property (such as one of a frozen
 * object) that holds a nested object, array, or method throws a `TypeError`;
 * keep frozen data outside the signal.
 * Defining a property with `Object.defineProperty()` does not re-run effects;
 * assign it instead.
 * A getter that effects or bindings read is computed at most once per update
 * pass (a batch of effect re-runs, a `render()` call, or a `refresh` event),
 * and again after a write to a property it reads. They share its value: each
 * gets its own copy of an array that the getter builds, but the same object. DOM
 * nodes, and arrays that contain them, are not shared. Anywhere else, such as in
 * an event handler or in {@link untrack}, a getter is computed on every read.
 * Writes and deletions schedule one batched re-run per tick of the dependent
 * effects: an effect re-runs once, however many of its properties changed.
 *
 * @typeParam T The initial data type. Defaults to a plain object.
 * @this {object} Reactive context; defaults to the shared global context when
 *     called without an explicit receiver. To isolate signals, bind or call with
 *     a custom object: `signal.call(myCtx, data)`.
 * @param data The initial data, a plain object or array. Defaults to an empty
 *     plain object. A class instance is not supported: simple ones may work, but
 *     methods that use `#private` fields, and those of built-ins such as `Map`
 *     and `Date`, throw a `TypeError`.
 * @returns A reactive Proxy that mirrors `data`, preserving array vs object shape.
 *
 * @category Signal
 *
 * @example
 * ```ts
 * // creates a reactive signal
 * const state = signal({
 *   // reactive field
 *   page: 1,
 *   // computed reactive field
 *   get left() {
 *     return 100 - this.page;
 *   },
 *   // methods, bound to the proxy
 *   nextPost() {
 *     if (this.page < 100) this.page++;
 *   },
 *   prevPost() {
 *     if (this.page > 1) this.page--;
 *   },
 *   async fetchPost() {
 *     const response = await fetch(
 *       `https://jsonplaceholder.typicode.com/posts/${this.page}`,
 *     );
 *     return await response.json();
 *   },
 * });
 * ```
 */
export function signal<
  T extends Record<PropertyKey, any> = Record<PropertyKey, any>,
>(this: object | void, data: T = {} as T): T {
  return wrap(data, getContext(this)) as T;
}

/**
 * Runs a function without tracking property accesses.
 *
 * Reads performed inside the callback will not subscribe the current
 * {@link effect} to the accessed properties. Useful for breaking cycles
 * or performing intentional non-reactive reads. Writes made inside still
 * count as the effect's own, so they do not re-run it.
 *
 * The context is determined by `this`, following the same rules as
 * {@link signal}.
 *
 * @typeParam T The type of the returned value.
 * @this {object} Reactive context; defaults to the shared global context.
 * @param fn The function to run outside the tracking system.
 * @returns The value returned by `fn`.
 *
 * @category Signal
 *
 * @example
 * ```ts
 * const state = signal({ count: 0, label: "Count" });
 * const dispose = effect(() => {
 *   // reads `label` without subscribing
 *   const label = untrack(() => state.label);
 *   console.log(`${label}: ${state.count}`);
 * });
 * // does not trigger the effect
 * state.label = "Total";
 * // triggers the effect
 * state.count += 1;
 * // later …
 * dispose();
 * ```
 */
export function untrack<T = any>(this: object | void, fn: () => T): T {
  const runtime = getRuntime(this);
  // Writes made inside still count as the running effect's own.
  return runAs(runtime, null, runtime.writer ?? runtime.active, fn);
}

/**
 * Creates a reactive effect that re-runs whenever tracked properties change.
 *
 * The `getter` function is executed immediately. Any property read on a
 * signal during this execution is subscribed to the effect. When a
 * subscribed property is written, the effect is scheduled to re-run
 * (batched via `setTimeout(…, 0)`: one re-run per effect, however many of its
 * properties were written in the meantime). An effect is not re-run by its
 * own writes made during its getter, such as the `length` that `push()` reads
 * and then writes; a write to the same key from elsewhere in the same tick
 * still re-runs it.
 *
 * An optional `setter` receives the return value of `getter`. When the
 * getter returns a `Promise`, `setter` is called with its resolved value,
 * unless the effect re-ran or was disposed in the meantime.
 *
 * An error thrown by `getter` on the first run propagates to the caller and
 * leaves the effect disposed. On a later run it unsubscribes the effect
 * permanently, and an error thrown by `setter` is kept from stopping the
 * effect; both are reported through `reportError` (or `console.error` where it
 * is unavailable) rather than thrown, so other effects of the same update still
 * run. A promise that rejects is reported the same way, unless the effect re-ran
 * or was disposed in the meantime, and the effect keeps running.
 *
 * An effect created inside another effect is independent: a re-run of the outer
 * one does not dispose it, so dispose it there before creating it again.
 *
 * The context is determined by `this`, following the same rules as
 * {@link signal}.
 *
 * @this {object} Reactive context; defaults to the shared global context.
 * @param getter Function that reads reactive properties and optionally returns a value.
 * @param setter Optional callback that receives the return value of `getter`, or its resolved value when getter returns a promise.
 * @returns A disposal function that unsubscribes the effect from all tracked properties.
 *
 * @category Signal
 *
 * @example
 * ```ts
 * // creates a reactive signal
 * const state = signal({ count: 0 });
 * // subscribes to changes
 * const dispose = effect(() => {
 *   // read with subscription
 *   console.log(state.count);
 * });
 * // triggers the effect
 * state.count += 1;
 * // later …
 * dispose();
 * ```
 */
export function effect(
  this: object | void,
  getter: () => any | Promise<any>,
  setter?: (value: any) => void,
): () => void {
  const runtime = getRuntime(this);
  // The number of the current run; negative once disposed.
  let run = 0;

  const set = (v: any) => {
    try {
      setter?.(v);
    } catch (e) {
      report(e);
    }
  };

  const dispose = () => {
    run = -1;
    unsubscribe(eff);
  };

  const execute = () => {
    // A disposed effect can still be queued in a trigger's snapshot; it must not re-subscribe.
    if (run < 0) return;
    const id = ++run;
    unsubscribe(eff);
    // An effect created inside another effect's getter, `untrack()`, or a
    // signal setter tracks its own reads, and its writes, including its
    // setter's, are not the caller's.
    const value = inPass(() => runAs(runtime, eff, null, getter));
    // Disposed during its own run, the effect drops the reads it tracked after that.
    if (run < 0) unsubscribe(eff);
    // A pending promise is dropped once the effect re-runs or is disposed.
    // A rejection is reported, and the effect keeps running.
    if (value instanceof Promise)
      value.then(
        (v) => id === run && set(v),
        (e) => id === run && report(e),
      );
    else runAs(runtime, null, null, () => set(value));
  };

  const eff: Effect = {
    subs: new Set(),
    id: nextEffectId++,
    run() {
      try {
        execute();
      } catch (e) {
        dispose();
        report(e);
      }
    },
  };

  try {
    execute();
  } catch (e) {
    // The caller gets no disposer, so a failed first run must not stay subscribed.
    dispose();
    throw e;
  }
  return Object.assign(dispose, { [RUN]: eff.run });
}
