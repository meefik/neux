import { suite, test, mock } from "node:test";
import { equal, deepEqual, throws } from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { signal, effect, untrack } from "./signal";
import * as ns from "./signal";

const tick = () => wait(0);

/** Runs `fn` with `reportError` replaced by a collector, and returns the reported errors. */
async function collectErrors(fn: () => Promise<void>): Promise<unknown[]> {
  const errors: unknown[] = [];
  const g = globalThis as { reportError?: (e: unknown) => void };
  const prev = g.reportError;
  g.reportError = (e) => errors.push(e);
  try {
    await fn();
  } finally {
    g.reportError = prev;
  }
  return errors;
}

/** Runs `read` in an effect on `ctx` and returns a live count of its runs. */
function track(read: () => unknown, ctx?: object) {
  const runs = { count: 0 };
  effect.call(ctx, () => {
    read();
    runs.count++;
  });
  return runs;
}

suite("signal", async () => {
  await test("passes primitives through and caches wrapped objects and methods", () => {
    const s = signal<Record<string, any>>({
      x: 1,
      nested: { x: 1 },
      foo() {
        return this.x;
      },
    });
    equal(s.x, 1, "primitive property passes through");
    s.y = 2;
    equal(s.y, 2, "dynamically assigned property is readable");
    equal(s.foo === s.foo, true, "method reference is cached");
    equal(s.foo(), 1, "cached method works correctly");
    equal(s.nested === s.nested, true, "nested proxy is cached");
    s.nested = { x: 2 };
    equal(s.nested.x, 2, "replacement is re-wrapped");
  });

  await test("tracks computed properties", async () => {
    const s = signal({
      mode: "a",
      get label() {
        return this.mode === "a" ? () => "A" : () => "B";
      },
    });
    equal(s.label(), "A");
    s.mode = "b";
    await tick();
    equal(s.label(), "B", "the new function is returned, not a cached one");
    let seen = "";
    track(() => (seen = s.label()));
    s.mode = "a";
    await tick();
    equal(seen, "A", "an effect re-runs with the new function");
  });

  await test("computes a getter once per pass for all effects, and again after a write", async () => {
    let calls = 0;
    const s = signal({
      list: [3, 1],
      get sum() {
        calls++;
        return this.list.reduce((a, b) => a + b, 0);
      },
      get double() {
        return this.sum * 2;
      },
    });
    const seen: number[] = [];
    const stops = [0, 1].map((i) =>
      effect(() => {
        seen[i] = s.sum + s.double;
      }),
    );
    calls = 0;
    s.list.push(2);
    equal(s.sum, 6, "a read outside effects is never stale");
    equal(calls, 1);
    await tick();
    deepEqual(seen, [18, 18], "every reader re-runs, also through a getter");
    equal(calls, 2, "one computation serves the whole pass");
    effect(() => {
      s.list[0] = 10;
      seen[0] = s.sum;
    })();
    equal(seen[0], 13, "a write within the pass drops the cached value");
    await tick();
    stops.forEach((stop) => stop());
    calls = 0;
    s.list.push(1);
    await tick();
    equal(calls, 0, "an unread getter is not computed");
  });

  await test("computes a getter that reads plain data anew in each pass", async () => {
    let rate = 2;
    const s = signal({
      n: 1,
      get price() {
        return rate * 10;
      },
    });
    const seen: number[] = [];
    track(() => s.price);
    effect(() => {
      seen.push(s.n && s.price);
    });
    rate = 3;
    s.n++;
    await tick();
    deepEqual(seen, [20, 30]);
  });

  await test("gives each reader of a getter its own array, and shares other values", () => {
    const s = signal({
      items: [3, 1, 2],
      text: "a1",
      get sorted() {
        return this.items.filter(() => true);
      },
      get same() {
        return this.items;
      },
      get match() {
        return this.text.match(/\d/);
      },
      get map() {
        return new Map();
      },
    });
    effect(() => {
      deepEqual(s.sorted.sort(), [1, 2, 3]);
      deepEqual(s.sorted, [3, 1, 2], "sorting one copy leaves the others");
      equal(s.same === s.items, true, "a signal list is not copied");
      equal(s.match?.index, 1, "an array keeps its extra keys");
      equal(s.map === s.map, true, "another object is shared");
      equal(untrack(() => s.map) === s.map, false, "untrack() computes anew");
    });
  });

  await test("does not cache a getter that throws, or for an inheriting object", () => {
    let fail = true;
    const s = signal({
      name: "base",
      get label() {
        if (fail) throw new Error("label");
        return this.name;
      },
    });
    const child = Object.create(s, { name: { value: "child" } });
    effect(() => {
      throws(() => s.label, /label/);
      fail = false;
      equal(s.label, "base");
      equal(child.label, "child", "the getter runs with its own `this`");
    });
  });

  await test("reads a plain value that replaces a deleted getter", async () => {
    const s = signal<{ n: number; v: any }>({
      n: 1,
      get v() {
        return this.n;
      },
    });
    const seen: number[] = [];
    [0, 1].forEach((i) => effect(() => (seen[i] = s.v?.x)));
    delete s.v;
    s.v = { x: 1 };
    await tick();
    s.v.x = 2;
    await tick();
    deepEqual(seen, [2, 2], "the new object is reactive for every reader");
  });

  await test("does not re-run an effect for writes made by a getter it reads", async () => {
    const s = signal({
      n: 0,
      set next(v) {
        this.n = v;
      },
      get next() {
        this.next = this.n + 1;
        return untrack(() => ++this.n);
      },
    });
    const own = track(() => [s.n, s.next]);
    const other = track(() => s.n);
    await tick();
    await tick();
    equal(own.count, 1, "the write is the effect's own");
    equal(other.count, 1, "an effect created later has read the new value");
    s.n = 5;
    await tick();
    await tick();
    equal(own.count, 2);
  });

  await test("does not re-run effects for an unchanged write or a delete of a missing key", async () => {
    const s = signal<Record<string, number>>({ n: NaN, v: 1 });
    const same = track(() => s.v);
    const nan = track(() => s.n);
    const keys = track(() => Object.keys(s).length);
    const missing = track(() => s.x);
    s.v = 1;
    s.n = NaN;
    delete s.x;
    await tick();
    equal(same.count, 1, "the same value is not a change");
    equal(nan.count, 1, "NaN written over NaN is not a change");
    equal(keys.count, 1, "deleting a missing key does not change the keys");
    equal(missing.count, 1, "deleting a missing key is not a change");

    s.n = 1;
    s.x = 2;
    delete s.x;
    await tick();
    equal(nan.count, 2, "a real change still re-runs");
    equal(missing.count, 2, "deleting an existing key still re-runs");
  });

  await test("tracks nested, array element, and replaced object changes", async () => {
    const s = signal({
      level1: { level2: "deep" },
      items: [{ value: 10 }],
      obj: { x: 1 },
    });
    let last;
    const nested = track(() => (last = s.level1.level2));
    const element = track(() => s.items[0].value);
    let replaced;
    const obj = track(() => (replaced = s.obj.x));
    s.level1.level2 = "deeper";
    s.items[0].value = 99;
    s.obj = { x: 999 };
    await tick();
    equal(nested.count, 2, "effect re-ran on nested change");
    equal(last, "deeper", "latest value is visible in the effect");
    equal(element.count, 2, "effect re-ran on array element change");
    equal(obj.count, 2, "effect re-ran on replaced object");
    equal(replaced, 999, "replaced object is auto-wrapped and reactive");
  });

  await test("wraps a plain object with its own `constructor` key", async () => {
    const s = signal({ item: { constructor: "x", n: 1 } });
    const runs = track(() => s.item.n);
    s.item.n = 2;
    await tick();
    equal(runs.count, 2, "a nested write re-runs the effect");
  });

  await test("prunes stale dependencies on conditional reads", async () => {
    const s = signal({ flag: true, a: 0, b: 0 });
    const runs = track(() => (s.flag ? s.a : s.b));

    // Writes `key`, then checks whether the effect re-ran.
    const write = async (key: "flag" | "a" | "b", val: number | boolean) => {
      const before = runs.count;
      (s as Record<string, unknown>)[key] = val;
      await tick();
      return runs.count - before;
    };

    equal(await write("flag", false), 1, "flag change triggers");
    equal(await write("a", 999), 0, "stale dep (a) does not trigger");
    equal(await write("b", 1), 1, "current dep (b) triggers");
    equal(await write("flag", true), 1, "flag change triggers again");
    equal(await write("b", 2), 0, "stale dep (b) does not trigger");
    equal(await write("a", 1), 1, "current dep (a) triggers");
  });

  await test("collapses rapid assignments into one re-run per effect", async () => {
    const s = signal({ a: 0, b: 0 });
    let last;
    const runs = track(() => ((last = s.a), s.b));
    s.a = 1;
    s.a = 2;
    s.a = 3;
    await tick();
    equal(runs.count, 2, "effect ran once for the collapsed change");
    equal(last, 3, "only the final value is seen");

    s.a = 4;
    s.b = 1;
    s.a = 5;
    await tick();
    equal(runs.count, 3, "one re-run for several changed properties");
    equal(last, 5);

    const list = signal([1, 2, 3, 4, 5]);
    const mapped = track(() => list.map((n) => n * 2));
    list.shift();
    await tick();
    equal(mapped.count, 2, "shift writes many indexes but re-runs once");
    list.push(6);
    list.sort((a, b) => b - a);
    await tick();
    equal(mapped.count, 3, "writes of one tick share one re-run");
  });

  await test("passes the getter value, or the resolved promise value, to the setter", async () => {
    const s = signal({ val: 10 });
    const sync: number[] = [];
    const resolved: number[] = [];
    effect(
      () => s.val,
      (v) => sync.push(v),
    );
    effect(
      () => Promise.resolve(s.val * 2),
      (v) => resolved.push(v),
    );
    await tick();
    s.val = 20;
    await tick();
    deepEqual(sync, [10, 20], "setter received initial and updated values");
    deepEqual(resolved, [20, 40], "resolved values reach the setter in order");
  });

  await test("drops a stale promise result when the effect re-runs or is disposed", async () => {
    const s = signal({ val: 1 });
    const values: string[] = [];
    effect(
      async () => {
        const v = s.val;
        await wait(v === 1 ? 30 : 0);
        return `r${v}`;
      },
      (v) => values.push(v),
    );
    s.val = 2;
    await wait(60);
    deepEqual(values, ["r2"], "only the latest result reaches the setter");

    const disposed: number[] = [];
    const dispose = effect(
      () => wait(0).then(() => 1),
      (v) => disposed.push(v),
    );
    dispose();
    await wait(10);
    deepEqual(disposed, [], "setter is not called after dispose");
  });

  await test("disposes an effect whose first run throws, without calling the setter", async () => {
    const state = signal({ n: 0 });
    let runs = 0;
    let setterCalled = false;
    try {
      effect(
        () => {
          runs++;
          void state.n;
          throw new Error("first run");
        },
        () => {
          setterCalled = true;
        },
      );
    } catch {}
    state.n = 1;
    await tick();
    equal(runs, 1, "failed effect is not re-run by later writes");
    equal(setterCalled, false, "setter was not invoked after getter threw");
  });

  await test("isolates across contexts and shares within the same context", async () => {
    const ctxA = {};
    const ctxB = {};
    const sa = signal.call(ctxA, { x: 1 });
    const sb = signal.call(ctxB, { x: 1 });
    const a = track(() => sa.x, ctxA);
    const b = track(() => sb.x, ctxB);
    sa.x = 2;
    await tick();
    equal(a.count, 2, "effect on context A re-ran for signal A");
    equal(b.count, 1, "effect on context B did not react to signal A");

    const shared = {};
    const s1 = signal.call(shared, { val: 1 });
    const s2 = signal.call(shared, { val: 10 });
    let total;
    const both = track(() => (total = s1.val + s2.val), shared);
    s1.val = 5;
    await tick();
    s2.val = 20;
    await tick();
    equal(both.count, 3, "shared-context effect reacted to both signals");
    equal(total, 25, "effect computed with latest values");
  });

  await test("defers effects that depend on a write made by another effect", async () => {
    const s = signal({ a: 0, b: 0 });
    const source = track(() => (s.b = s.a * 10));
    const downstream = track(() => s.b);
    s.a = 5;
    await tick();
    equal(source.count, 2, "source effect re-ran");
    equal(
      downstream.count,
      1,
      "downstream effect does not run in the same update",
    );
    await tick();
    equal(downstream.count, 2, "downstream effect runs in the next update");
  });

  await test("tracks keys added to and removed from an object", async () => {
    const s = signal<{ o: Record<string, unknown> }>({ o: { a: 1 } });
    let keys: string[] = [];
    const reads = {
      keys: track(() => (keys = Object.keys(s.o))),
      has: track(() => "b" in s.o),
      spread: track(() => ({ ...s.o })),
      forIn: track(() => {
        for (const _ in s.o);
      }),
    };
    const counts = () => Object.values(reads).map((r) => r.count);
    deepEqual(counts(), [1, 1, 1, 1]);

    s.o.a = 2;
    await tick();
    deepEqual(counts(), [1, 1, 2, 1], "a value change skips key readers");

    s.o.b = 1;
    await tick();
    deepEqual(counts(), [2, 2, 3, 2], "adding a key");
    deepEqual(keys, ["a", "b"]);

    delete s.o.b;
    await tick();
    // The spread read both `b` and the keys, yet re-runs once.
    deepEqual(counts(), [3, 3, 4, 3], "deleting a key");
    deepEqual(keys, ["a"]);

    s.o.c = undefined;
    await tick();
    deepEqual(counts(), [4, 3, 5, 4], "adding a key with an undefined value");
    deepEqual(keys, ["a", "c"]);
  });

  await test("untrack prevents subscription inside an effect", async () => {
    const s = signal({ a: 0, b: 0 });
    const runs = track(() => {
      s.a;
      untrack(() => s.b);
    });
    s.a = 1;
    await tick();
    equal(runs.count, 2, "tracked read (a) triggers re-run");
    s.b = 99;
    await tick();
    equal(runs.count, 2, "untracked read (b) does not trigger");
    equal(
      untrack(() => s.b),
      99,
      "untrack returns the callback result",
    );
  });

  await test("an effect created inside untrack or a signal setter tracks only its own reads", async () => {
    const inner = { untrack: { count: 0 }, setter: { count: 0 } };
    const s = signal({
      a: 0,
      b: 0,
      set x(_: number) {
        inner.setter = track(() => this.a);
        this.b;
      },
    });
    const outer = {
      untrack: track(() => {
        untrack(() => {
          inner.untrack = track(() => s.a);
          s.b;
        });
      }),
      setter: track(() => {
        s.x = 1;
      }),
    };
    s.a = 1;
    await tick();
    equal(inner.untrack.count, 2, "the effect inside untrack re-runs");
    equal(inner.setter.count, 2, "the effect inside a setter re-runs");
    s.b = 1;
    await tick();
    equal(outer.untrack.count, 1, "reads after it stay untracked in untrack");
    equal(outer.setter.count, 1, "and in the setter");
  });

  await test("tracks own-property checks by the set of keys", async () => {
    const s = signal<Record<string, number>>({ a: 1 });
    const descriptor = track(() => Object.getOwnPropertyDescriptor(s, "b"));
    const method = track(() => s.hasOwnProperty("b"));
    const keys = track(() => Object.keys(s));

    s.a = 2;
    await tick();
    deepEqual(
      [descriptor.count, method.count, keys.count],
      [1, 1, 1],
      "a value change does not affect the keys",
    );

    s.b = 1;
    await tick();
    deepEqual([descriptor.count, method.count, keys.count], [2, 2, 2]);
  });

  await test("writing back an item of a list that holds proxies is not a change", async () => {
    const s = signal({ items: [{ id: 1 }, { id: 2 }] });
    s.items = s.items.filter(() => true);
    const runs = track(() => s.items[0]);

    s.items[0] = s.items[0];
    await tick();
    equal(runs.count, 1);

    s.items[0] = s.items[1];
    await tick();
    equal(runs.count, 2, "another item is");
  });

  await test("a rejected write does not re-run effects", async () => {
    const s = signal({
      get ro() {
        return 1;
      },
    } as { ro: number });
    const runs = track(() => s.ro);
    throws(() => {
      s.ro = 2;
    }, TypeError);
    await tick();
    equal(runs.count, 1);
  });

  await test("an effect created inside another effect keeps the outer tracking", async () => {
    const s = signal({ a: 0, b: 0, c: 0, d: 0 });
    const log: string[] = [];
    effect(() => {
      log.push(`outer ${s.a}`);
      effect(
        () => s.b,
        () => log.push("inner"),
      );
      // Reads after the nested effect are still tracked by the outer one.
      s.c;
      try {
        effect(() => {
          throw new Error("boom");
        });
      } catch {}
      s.d;
    });
    equal(log.join(), "outer 0,inner");

    s.c++;
    await tick();
    equal(
      log.filter((l) => l.startsWith("outer")).length,
      2,
      "read after nested effect",
    );

    s.d++;
    await tick();
    equal(
      log.filter((l) => l.startsWith("outer")).length,
      3,
      "read after a throwing one",
    );
  });

  await test("a disposal function stops tracking, and repeated reads subscribe once", async () => {
    const s = signal({ val: 0 });
    let runs = 0;
    const dispose = effect(() => {
      runs++;
      for (let i = 0; i < 100; i++) s.val;
    });

    s.val = 1;
    await tick();
    equal(runs, 2, "a write re-runs the effect once");

    dispose();
    s.val = 2;
    await tick();
    equal(runs, 2, "disposing releases the repeated subscription");
  });

  await test("throwing effect is unsubscribed on re-run and its error is reported", async () => {
    const s = signal({ val: 0 });
    let count = 0;
    const boom = new Error("boom");
    let others = 0;
    const errors = await collectErrors(async () => {
      effect(() => {
        if (s.val === 1) throw boom;
        count++;
      });
      effect(() => {
        s.val;
        others++;
      });
      equal(count, 1, "effect runs immediately on creation");

      s.val = 1;
      await tick();
      s.val = 2;
      await tick();
    });
    equal(count, 1, "effect was cleaned up after throw and did not re-run");
    equal(others, 3, "other effects of the same update still ran");
    deepEqual(errors, [boom], "the error was reported once");
  });

  await test("a throwing accessor does not stop effects from re-running", async () => {
    const s = signal({
      n: 0,
      _v: 0,
      get v() {
        if (this._v === 99) throw new Error("get");
        return this._v;
      },
      set v(x: number) {
        if (x < 0) throw new Error("set");
        this._v = x;
      },
    });
    const runs = track(() => s.n);

    throws(() => (s.v = -1), /set/, "a throwing setter propagates");
    s._v = 99;
    throws(() => (s.v = 1), /get/, "a throwing getter propagates");
    s.n = 1;
    await tick();
    equal(runs.count, 2, "the existing effect still re-runs");

    const late = track(() => s.n);
    s.n = 2;
    await tick();
    equal(runs.count, 3);
    equal(late.count, 2, "a new effect tracks and re-runs");
  });

  await test("a throwing setter is reported and the effect keeps running", async () => {
    const s = signal({ val: 0 });
    const seen: number[] = [];
    const boom = new Error("setter");
    const errors = await collectErrors(async () => {
      effect(
        () => s.val,
        (v) => {
          seen.push(v);
          if (v === 1) throw boom;
        },
      );
      s.val = 1;
      await tick();
      s.val = 2;
      await tick();
    });
    deepEqual(seen, [0, 1, 2], "the effect re-runs after a setter error");
    deepEqual(errors, [boom], "the setter error was reported");
  });

  await test("a rejected promise is reported only while its run is current", async () => {
    const s = signal({ val: 0 });
    const seen: number[] = [];
    const pending: Array<(e: Error) => void> = [];
    const boom = new Error("rejected");
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    let dispose = () => {};
    const errors = await collectErrors(async () => {
      dispose = effect(
        () => {
          const v = s.val;
          return new Promise<number>((resolve, reject) => {
            if (v === 0) resolve(v);
            else pending.push(reject);
          });
        },
        (v) => seen.push(v),
      );
      await tick();
      // A rejection of the latest run is reported.
      s.val = 1;
      await tick();
      pending[0](boom);
      await tick();
      // A rejection of a run that was superseded is dropped.
      s.val = 2;
      await tick();
      s.val = 3;
      await tick();
      pending[1](new Error("stale"));
      await tick();
      // A rejection after disposal is dropped.
      dispose();
      pending[2](new Error("disposed"));
      await tick();
    });
    process.off("unhandledRejection", onUnhandled);
    deepEqual(errors, [boom], "only the rejection of the current run");
    deepEqual(seen, [0], "the setter is not called for a rejection");
    deepEqual(unhandled, [], "no unhandled rejection is left");
  });

  await test("falls back to the console where reportError is unavailable", async () => {
    const s = signal({ val: 0 });
    const g = globalThis as { reportError?: unknown };
    const prevReport = g.reportError;
    const prevConsole = console.error;
    const logged: unknown[] = [];
    g.reportError = undefined;
    console.error = (e: unknown) => logged.push(e);
    try {
      const boom = new Error("console");
      effect(
        () => s.val,
        () => {
          throw boom;
        },
      );
      deepEqual(logged, [boom], "the error went to console.error");
    } finally {
      g.reportError = prevReport;
      console.error = prevConsole;
    }
  });

  await test("runs an outer effect before the effects it created, so it can dispose them first", async () => {
    const s = signal({
      ids: [1, 2],
      byId: { 1: "a", 2: "b" } as Record<number, string>,
    });
    const log: string[] = [];
    const errors = await collectErrors(async () => {
      let stops: Array<() => void> = [];
      effect(() => {
        stops.forEach((stop) => stop());
        stops = s.ids.map((id) =>
          effect(() => log.push(s.byId[id].toUpperCase())),
        );
      });
      delete s.byId[2];
      s.ids = [1];
      await tick();
    });

    deepEqual(
      errors,
      [],
      "a disposed child does not run against dropped state",
    );
    deepEqual(log, ["A", "B", "A"]);
  });

  await test("treats a module namespace `this` as the global context", async () => {
    const s = ns.signal({ a: 1 });
    const runs = track(() => s.a);
    let nsRuns = 0;
    ns.effect(() => {
      s.a;
      nsRuns++;
    });
    s.a = 2;
    await tick();
    equal(runs.count, 2, "namespace-called signal shares the global context");
    equal(nsRuns, 2, "namespace-called effect tracks the signal");
    equal(
      ns.untrack(() => s.a),
      2,
      "namespace-called untrack works",
    );
  });

  await test("keys of disposed effects do not stay allocated on a live signal", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const heap = () => {
      gc();
      return process.memoryUsage().heapUsed;
    };
    const dict = signal<Record<string, number>>({});
    const before = heap();
    for (let i = 0; i < 50_000; i++) effect(() => dict[`key${i}`])();
    const grown = heap() - before;
    // Unreleased, 50k empty subscriber sets would retain over 10 MB.
    equal(grown < 3_000_000, true, `retained ${grown} bytes`);
    equal(Object.keys(dict).length, 0, "signal data is untouched");
  });

  await test("an effect disposed during its own run keeps no subscriptions", async () => {
    const s = signal({ stop: false, val: 0 });
    const timers = mock.method(globalThis, "setTimeout");
    try {
      let runs = 0;
      const dispose = effect(() => {
        runs++;
        if (s.stop) dispose();
        return s.val;
      });
      s.stop = true;
      await tick();
      equal(runs, 2);
      const scheduled = timers.mock.callCount();
      s.val = 1;
      equal(
        timers.mock.callCount(),
        scheduled,
        "a read after disposal is not subscribed",
      );
    } finally {
      timers.mock.restore();
    }
  });

  await test("a write that no effect reads schedules no trigger", async () => {
    const s = signal({ a: 1, b: 1 });
    const timers = mock.method(globalThis, "setTimeout");
    try {
      s.a = 2;
      delete (s as Record<string, unknown>).b;
      equal(timers.mock.callCount(), 0, "unwatched writes start no timer");
      const runs = track(() => s.a);
      s.a = 3;
      s.a = 4;
      equal(timers.mock.callCount(), 1, "watched writes share one timer");
      await tick();
      equal(runs.count, 2);
    } finally {
      timers.mock.restore();
    }
  });

  await test("an object reads as one proxy and a proxy is stored as its object", async () => {
    const item = { n: 1 };
    const raw = { items: [item], other: item, selected: null as unknown };
    const s = signal(raw);
    equal(s.other, s.items[0], "a shared object reads as one proxy");
    equal(signal(raw), s, "wrapping again returns the existing proxy");
    equal(signal(s), s, "a signal is returned as is");

    s.selected = s.items[0];
    equal(s.selected, s.items[0], "an assigned proxy keeps its identity");
    equal(raw.selected, item, "the data stores the plain object");

    const runs = track(() => s.items[0]);
    s.items[0] = s.items[0];
    await tick();
    equal(runs.count, 1, "assigning a proxy to its own object changes nothing");

    const names = track(() => s.items[0].n);
    s.selected.n = 2;
    await tick();
    equal(names.count, 2, "a write through either path triggers the other");

    const acc = signal({
      list: [{ done: false }],
      set mark(v: { done: boolean }) {
        v.done = true;
      },
    });
    const done = track(() => acc.list[0].done);
    acc.mark = acc.list[0];
    await tick();
    equal(done.count, 2, "a setter gets the proxy, so its writes are reactive");
  });

  await test("shrinking an array length re-runs readers of dropped indices and keys", async () => {
    const state = signal({ list: [1, 2, 3] });
    const keys = track(() => Object.keys(state.list).length);
    const dropped = track(() => state.list[2]);
    const kept = track(() => state.list[0]);
    const has = track(() => 1 in state.list);
    state.list.length = 1;
    await tick();
    equal(keys.count, 2, "keys readers re-run");
    equal(dropped.count, 2, "a dropped index reader re-runs");
    equal(has.count, 2, "an `in` reader re-runs");
    equal(kept.count, 1, "a kept index reader does not");
    equal(Object.keys(state.list).length, 1);
  });

  await test("writing an index past the end re-runs `length` readers", async () => {
    const state = signal({ list: [1, 2] });
    const length = track(() => state.list.length);
    const mapped = track(() => state.list.map((x) => x));
    const first = track(() => state.list[0]);
    state.list[state.list.length] = 3;
    await tick();
    equal(length.count, 2, "a `length` reader re-runs");
    equal(mapped.count, 2, "an iterating reader re-runs");
    equal(first.count, 1, "an unrelated index reader does not");
    state.list[0] = 0;
    await tick();
    equal(length.count, 2, "an in-bounds write leaves `length` readers alone");
    deepEqual([...state.list], [0, 2, 3]);

    const keys = track(() => Object.keys(state.list));
    state.list.length = 5;
    await tick();
    equal(length.count, 3, "a larger `length` re-runs its readers");
    equal(keys.count, 1, "but adds no keys");
  });

  await test("a class or built-in constructor in a signal is returned as is", () => {
    class A {
      static x = 1;
    }
    function plain(this: unknown) {
      return this;
    }
    const state = signal({ A, M: Map, plain, list: [1] });
    equal(state.A, A);
    equal(state.A.x, 1);
    equal(state.M, Map);
    equal(state.list.constructor, Array, "`constructor` keeps its identity");
    equal(state.plain(), state, "a plain function is still bound");
  });

  await test("a function in a signal list keeps its identity when the list changes", async () => {
    // Arrange
    const state = signal({ list: [() => 0, () => 1, () => 2] });
    const item = state.list[2];
    let runs = 0;
    const dispose = effect(() => {
      state.list.forEach((fn) => fn());
      runs++;
    });
    // Act
    state.list.splice(0, 3, ...state.list);
    await tick();
    state.list.splice(0, 1);
    const index = state.list.indexOf(item);
    state.list = state.list.filter((fn) => fn() > 1);
    // Assert
    equal(runs, 1, "writing the same functions back re-runs nothing");
    equal(index, 1);
    equal(state.list[0], item, "also in a list built from its items");
    dispose();
  });

  await test("a method replaced without a signal write reads as the new one", () => {
    // Arrange
    const data = { fn: () => 1 };
    const state = signal(data);
    state.fn();
    // Act
    data.fn = () => 2;
    // Assert
    equal(state.fn(), 2);
  });

  await test("an effect is not re-run by its own writes", async () => {
    const s = signal({ n: 0, runs: 0, log: [] as number[], order: [2, 1] });
    const runs = track(() => {
      s.log.push(s.n);
      s.order.sort();
      s.runs++;
    });
    await tick();
    await tick();
    equal(runs.count, 1, "its own writes do not re-run it");
    deepEqual([...s.log], [0]);
    deepEqual([...s.order], [1, 2]);
    s.n = 1;
    await tick();
    equal(runs.count, 2, "another key it reads still re-runs it");
    s.log.push(9);
    await tick();
    equal(runs.count, 3, "a write from outside the effect still re-runs it");
    deepEqual([...s.log], [0, 1, 9, 1]);
  });

  await test("writes made by a setter count as the writing effect's own", async () => {
    const s = signal({
      n: 0,
      set bump(_: unknown) {
        this.n++;
      },
    } as { n: number; bump: unknown });
    const runs = track(() => {
      void s.n;
      s.bump = true;
    });
    await tick();
    await tick();
    equal(runs.count, 1, "the setter's write does not re-run the effect");
    s.bump = true;
    await tick();
    equal(runs.count, 2, "a setter called from outside still re-runs it");
  });

  await test("an outside write re-runs an async effect that wrote to a signal", async () => {
    const s = signal({ written: 0, read: 0 });
    let runs = 0;
    effect(async () => {
      s.written = ++runs;
      return s.read;
    });

    s.read = 1;
    await tick();

    equal(runs, 2);
  });

  await test("writes made inside untrack count as the effect's own", async () => {
    const s = signal({ list: [] as number[] });
    const runs = track(() => {
      void s.list.length;
      untrack(() => s.list.push(1));
    });
    await tick();
    await tick();
    equal(runs.count, 1, "the untracked write does not re-run the effect");
    s.list.push(2);
    await tick();
    equal(runs.count, 2, "a write from outside still re-runs it");
  });

  await test("an effect created inside untrack writes as itself, even from its setter", async () => {
    const s = signal({ n: 0 });
    let created = false;
    const runs = track(() => {
      void s.n;
      if (created) return;
      created = true;
      untrack(() =>
        effect(
          () => 0,
          () => s.n++,
        ),
      );
    });
    await tick();
    equal(
      runs.count,
      2,
      "the inner effect's setter write re-runs the outer one",
    );
  });

  await test("a key written by an effect and by another writer re-runs it", async () => {
    const s = signal({ n: 0, go: false });
    const seen: number[] = [];
    // Created first, so it writes `n` (without reading it) before the next one.
    const disposeFirst = effect(() => {
      if (s.go) s.n = 10;
    });
    const dispose = effect(() => {
      seen.push(s.n);
      if (s.go) {
        s.go = false;
        s.n++;
      }
    });
    s.go = true;
    await tick();
    await tick();
    deepEqual(seen, [0, 10, 11], "a write before its own still re-runs it");
    s.go = true;
    await tick();
    // Lands in the same batch as the effect's own write to `n`.
    s.n = 5;
    await tick();
    deepEqual(seen, [0, 10, 11, 10, 5], "so does a write after its own");
    disposeFirst();
    dispose();
  });

  await test("a signal of a frozen context can be written", () => {
    const state = signal.call(Object.freeze({}), { n: 1 });

    state.n = 2;

    equal(state.n, 2);
  });

  await test("a signal works as a context", async () => {
    const ctx = signal({});
    const state = signal.call(ctx, { count: 0 });
    const seen: number[] = [];

    effect.call(ctx, () => seen.push(state.count));
    state.count = 1;
    await wait(0);

    deepEqual(seen, [0, 1]);
  });

  await test("reads in an effect setter are not tracked", async () => {
    const state = signal({ value: 0, other: 0 });
    let runs = 0;
    effect(
      () => {
        runs++;
        return state.value;
      },
      () => state.other,
    );

    state.other = 1;
    await tick();

    equal(runs, 1);
  });

  await test("listing keys tracks an empty object, but not writes to existing indices", async () => {
    const state = signal<{ map: Record<string, number>; list: number[] }>({
      map: {},
      list: [1, 2],
    });
    const map = track(() => Object.keys(state.map));
    const list = track(() => Object.keys(state.list));

    state.map.a = 1;
    state.list[0] = 9;
    await tick();

    equal(map.count, 2, "the first key re-runs the effect");
    equal(list.count, 1, "the keys of the list are the same");
  });
});
