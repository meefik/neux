---
name: neux
description: Keeps real DOM in sync with reactive signals through plain config objects. Use when creating signal state, defining components, binding properties, rendering lists with diffing, wiring side effects and lifecycle hooks, or adding i18n from the Neux library.
---

# Neux — Developer Skill

Neux keeps the real DOM **in sync** with reactive signals through plain config objects: no JSX, compiler, or virtual DOM.

## Rules to check in every component

Breaking one of these gives wrong behavior **without an error**:

1. **Identity:** when a `children` function re-runs, a new child that looks like an existing one (tag, attributes, content) is dropped, and the old one stays **with its old handlers and data**. So give every child made from data a `dataset: { id }`: list rows, generated buttons, and a single form or panel that shows one record at a time.
2. **Fresh data:** a kept child also keeps the `item` it was created with, in its handlers too. So change items in place and merge reloaded data into them ([step 5](#5-render-lists-reactively)): if new objects replace them, old rows go on reading and changing the old ones. A reusable component cannot rely on its caller for that: key its rows by the object.
3. **Dynamic means a function:** `textContent: () => state.name`. A plain value is set once. A function inside a `children` **array** is ignored: make the whole `children` a function, or wrap the dynamic part in an element of its own.
4. **Handlers go in `on`**, `mounted` too. **Attributes without a property go in `attributes`:** `aria-*`, and everything in SVG. As direct keys (`click`, `mounted`, `aria-label`, `viewBox`) they do nothing.

## Process

### Prerequisite — Install and import Neux

```sh
npm install neux
```

```js
import { signal, effect, untrack, render, i18n } from "neux";
```

Without a bundler, import from `https://esm.sh/neux`, or load `https://unpkg.com/neux` with a `<script>` and use `window.neux`.

### 1. Create reactive state with signal

```js
const state = signal({
  count: 0,
  items: [{ id: 1, text: "First", done: false }],
  // computed: tracked through the fields it reads, computed once per update for all bindings
  get activeCount() {
    return this.items.filter((i) => !i.done).length;
  },
  // method: bound to the signal, so `this` always works
  toggle(id) {
    const item = this.items.find((i) => i.id === id);
    if (item) item.done = !item.done;
  },
});
```

- A **signal** is a `Proxy` of a plain object or array. Effects and bindings track what they read, also through getters and methods, and keys that do not exist yet. Writes, including `delete` and array methods, schedule one batched re-run per tick (`setTimeout`); to read the updated DOM, first `await new Promise((r) => setTimeout(r))`.
- `signal()` does not copy: writes change the object you pass. Pass `structuredClone(data)` if the caller still needs it unchanged. To copy a signal, use spread or JSON: `structuredClone(state)` throws.
- **Getters are shared:** all bindings and effects of one update (a batch of re-runs, a `render()`, a `refresh`) get the same value. So do not change an object that a getter returns (an array that it builds is safe: each reader gets a copy), and do not change plain data that a getter reads from inside a binding, effect, or lifecycle handler. Use a **method**, which is never cached, for a value that must be new on every call (`nextId()`) or can be used only once (an iterator). DOM nodes are not shared. In event handlers and `untrack()`, a getter is computed on every read.
- `sort()` and `reverse()` change the list itself: in a getter or binding use a copy, `[...this.items].sort(…)`.
- Nested plain objects and arrays are reactive too, including ones assigned later (`state.items = []`). Class instances, `Map`, `Set`, `Date`, and null-prototype objects are not: replace them instead of mutating them, and do not pass one to `signal()` itself.
- An item read from a signal is a proxy (the same one on every read), not the original: `state.items.includes(original)` is `false`. Compare a field such as `id`, or an item read from the signal (`state.selected === state.items[0]` works). Such items can be put back or moved to another list: `state.done.push(state.items[0])`.
- Keep `Object.freeze()` data outside the signal: reading an object, array, or method in it throws a `TypeError`. `Object.defineProperty()` does not re-run effects.

**Done when:** state shape matches the UI requirements, mutations are methods, and derived values are getters.

### 2. Define components

A component is a plain function that returns a **config**. Call `signal()` inside it to give each instance its own state:

```js
function Input({ onChange, ...props }) {
  return {
    tagName: "input",
    ...props,
    on: {
      change() {
        onChange(this.value.trim());
      },
    },
  };
}

function Form({ onSubmit }) {
  const state = signal({
    login: "",
    get isEmpty() {
      return !this.login;
    },
  });
  return {
    tagName: "form",
    style: { border: () => `2px solid ${state.isEmpty ? "red" : "green"}` },
    children: [
      Input({
        name: "login",
        type: "text",
        placeholder: "Your login",
        value: () => state.login,
        onChange: (v) => (state.login = v),
      }),
      { tagName: "button", type: "submit", textContent: "Login" },
    ],
    on: {
      submit(e) {
        e.preventDefault();
        onSubmit(Object.fromEntries(new FormData(this)));
      },
    },
  };
}
```

To show and hide a part, use `hidden: () => !state.open` to keep its DOM, typed text included, or `children: () => (state.open ? Panel() : null)` to create and remove it.

**Done when:** every reusable UI unit is a component function, with its own state where needed.

### 3. Mount with render

```js
render(App(), document.body); // or a selector: render(App(), "#app")
```

`render(config, target)` creates DOM nodes, appends them to `target` (an element, `DocumentFragment`, or selector), and returns them:

- One config returns a `Node` (typed with `render<HTMLElement>(…)`), an array returns `Node[]`. `null`, `undefined`, booleans, and unsupported values (a class instance, `Date`, or function) render nothing and return `null`.
- Without a target, or when the selector matches nothing, the nodes stay detached and the root gets no `mounted` event (its children do).
- An error thrown by a binding of the config on its first run is thrown by `render()`, and nothing stays in the target. One inside the result of a `children` function is reported instead (see step 4).

To take down an app or widget with its bindings and cleanup, let a `children` function remove it:

```js
const root = signal({ open: true });
render({ children: () => (root.open ? App() : null) }, "#app");
root.open = false; // on the next tick: `removed` and the `mounted` cleanup
```

**Done when:** `render()` returns without error and the target contains the expected nodes.

### 4. Bind reactive properties in configs

A function value is a **binding**: it re-runs when the signals it reads change. In bindings and event handlers, `this` is the element (use `function` or method syntax, not an arrow).

```js
render(
  {
    tagName: "p",
    style: { color: "red" }, // static
    dataset: { count: () => state.count }, // bound map entry
    textContent: () => `Count: ${state.count}`,
    className: () => ["counter", state.count > 0 && "active"],
  },
  document.body,
);
```

| Key                       | Value                                                                                                                                                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tagName`                 | Tag name, `"div"` by default.                                                                                                                                                                                                                                                                      |
| `use`                     | [Selector, HTML markup, or an existing element](#the-use-key); overrides `tagName`.                                                                                                                                                                                                                |
| `className` / `classList` | Aliases, so set only one. A class name or an array of them; replaces the classes the element has, including those from `use`. Entries are split on whitespace; `null`, `undefined`, and booleans are skipped.                                                                                      |
| `style`                   | Map of styles in camelCase or kebab-case. `!important` is ignored: use a class or `attributes: { style: "color: red !important" }` instead.                                                                                                                                                        |
| `attributes`              | Map of attributes that are not properties: `aria-label`, `role`, and every SVG and MathML attribute (`viewBox`, `d`, `x`, `fill`). Values become strings, so `disabled: false` still disables: set `disabled` as an element property.                                                              |
| `dataset`                 | Map of `data-*` attributes with camelCase keys (`testid` → `data-testid`, `userId` → `data-user-id`); a kebab-case key throws. Values become strings.                                                                                                                                              |
| `children`                | A child or a (nested) list: configs, nodes, strings, and numbers; `null`, `undefined`, and booleans are skipped. A `DocumentFragment` is emptied, so do not return the same one twice. Children of a `template` go into its `content`.                                                             |
| `on`                      | Map of event handlers, including the [lifecycle events](#7-use-lifecycle-events).                                                                                                                                                                                                                  |
| `shadowRootMode`          | `"open"` or `"closed"`: attaches a shadow root, and `children` render into it.                                                                                                                                                                                                                     |
| `adoptedStyleSheets`      | `CSSStyleSheet[]` for that shadow root.                                                                                                                                                                                                                                                            |
| `namespaceURI`            | Rarely needed: SVG and MathML are detected from the tag or inherited from the parent or target.                                                                                                                                                                                                    |
| any other key             | Element property: `value`, `checked`, `disabled`, `textContent`, or one of a custom element. Use the property name (`htmlFor`, `readOnly`, `colSpan`): an attribute name such as `for` is ignored. A function nested in an object value (`data: { label: () => … }`) is assigned as is, not bound. |

`className`, `children`, `style`, `attributes`, `dataset`, each entry of those three maps, and any element property accept a binding.

- **Clearing:** `null` or `undefined` removes the attribute, style, or `data-*` entry, and restores the original value of an element property. A property, `className`, or `children` that is nullish from the start is not written, so what `use` brought stays (pass `[]` to remove its classes or children).
- **Order:** `value` and `selectedIndex` are applied after the other keys, and `multiple` before them, wherever they are in the config.
- **Inputs:** a `value` binding writes only when its result changes, so it does not clear typed text while the state is `""` already. Write the text to the state on `input`, or call `this.reset()` in the form's `submit`.
- **Select:** if the options arrive after the value, read them in the binding too, in any key order: `value: () => (state.options.length ? state.selected : "")`. With `multiple`, bind `selected` on each option instead.
- **Errors:** a binding that throws on a re-run is reported through `reportError` and stops updating for good; handle expected errors inside it.
- **Async:** a binding may return a `Promise`; only the latest result is applied, the old one stays until then, and a rejection is reported without stopping the binding. To show loading and error states, keep them in the signal. Only reads before the first `await` are tracked, and a signal list returned as is does not track its items: copy it (`[...state.items]`) before the first `await`.

```js
const post = {
  children: async () => {
    const res = await fetch(`/posts/${state.count}`);
    return { tagName: "h3", textContent: (await res.json()).title };
  },
};
```

SVG needs no namespace, only `attributes`. `className`, `style`, `dataset`, `textContent`, and `on` work as usual:

```js
const chart = {
  tagName: "svg",
  attributes: { viewBox: "0 0 100 10" },
  children: [
    {
      tagName: "rect",
      className: () => state.count > 5 && "high",
      attributes: { height: 10, width: () => state.count },
    },
  ],
};
```

**Done when:** all dynamic properties are functions and static values are set directly.

### 5. Render lists reactively

```js
const Row = (item) => ({
  tagName: "li",
  dataset: { id: item.id }, // identity
  className: () => item.done && "done",
  textContent: () => item.text,
  on: { click: () => state.toggle(item.id) },
});

render(
  { tagName: "ul", children: () => state.items.map((item) => Row(item)) },
  document.body,
);

// new data (a reload, an undo): keep the item objects that the rows hold
function setItems(list) {
  const old = new Map(state.items.map((i) => [i.id, i]));
  state.items = list.map((i) => Object.assign(old.get(i.id) ?? {}, i));
}
```

When the list changes, each new child is compared with the existing ones (`isEqualNode`: tag, attributes, and light DOM children): if one is equal, **it is kept with its old bindings and handlers, and the new one is dropped**. A kept child is moved when the order changes; it keeps its DOM state and gets no `removed` or `mounted`. Therefore:

- Without an id, removing the first of two identical rows can leave its handlers on the other one, and a form switched from record 1 to 2 stays the form of record 1 and saves to it. If the data has no id, add a counter.
- **Reusable components** (a table, a list) get their rows from outside and cannot merge them. There an id or `rowKey` is not enough: use the object itself as the identity, so that a replaced object gets a new row, with handlers for the new object:

  ```js
  const keys = new WeakMap();
  let last = 0;
  const keyOf = (item) => {
    if (!keys.has(item)) keys.set(item, ++last);
    return keys.get(item);
  };
  const List = ({ rows, view }) => ({
    children: () =>
      rows().map((row) => ({
        dataset: { key: keyOf(row) },
        children: view(row),
      })),
  });
  ```

- Do not search the data (`find`, `findIndex`, `some`) in the bindings of every row, for the item or for the list it is in: with 1,000 rows, one change takes seconds. Pass both to the row instead: `column.cards.map((card) => Card(card, column))`. For other lookups, let one getter return a `Map` that all rows read. Searching in event handlers is fine.
- Bind properties such as `checked` or `value` (`checked: () => item.done`). They are not compared, so a plain `checked: item.done` is lost when the old child is kept.
- Shadow roots and `template` content are not compared either: children that differ only there need the attribute too.
- The rule also applies to a `Node` you return, such as a cached component: if an equal child is there, yours is not shown.
- A binding may return a signal list or map as is (`children: () => state.items`), and changing its items re-runs it. A field of a config in that list needs a function of its own.

**Done when:** the list is correct after push, splice, and item changes, and every child has its id.

### 6. Handle side effects with effect

For logging, persistence, analytics, and other non-UI reactions:

```js
const dispose = effect(
  () => state.count, // getter: its reads are tracked
  (count) => console.log(count), // optional setter: gets the result, not tracked
);
dispose(); // stop it when it is no longer needed

effect(() => {
  // re-runs on `count` only
  console.log(
    state.count,
    untrack(() => state.items.length),
  );
});
```

- The getter runs immediately, then the setter with its result, also the first time. Reads of the getter are tracked anew on every run. The setter's return value is ignored: keep what it creates (a timer) in a variable and clear it on the next run. A returned `Promise` passes its resolved value to the setter, unless the effect re-ran or was disposed meanwhile.
- An effect is not re-run by writes made in its own getter (also inside `untrack()`), but it is by writes made in its setter.
- An error of the first getter run is thrown to the caller. A later one is reported through `reportError` (or `console.error`) and stops the effect for good. A rejected promise or an error in the setter is only reported.
- An effect created inside another one is not disposed when the outer one re-runs: dispose it there first, or copies pile up.

**Done when:** every effect has an owner that disposes it, usually by returning it from a `mounted` handler.

### 7. Use lifecycle events

```js
render(
  {
    tagName: "input",
    on: {
      mounted() {
        this.focus(); // already in the target
        // a returned function runs on removal: here it stops the effect
        return effect(() => console.log(state.count));
      },
    },
  },
  document.body,
);
```

- `mounted` — the element was inserted, parents before children. An element that is removed and shown again gets it again, with its bindings rebuilt and static properties applied again (`value: ""` clears the typed text, so bind it); its static `children` are kept. A function returned from the handler (not from an `async` one) is called when the element is removed, after `removed`.
- `removed` — a `children` update removed the element, parents before children; its bindings are released. It is always paired with `mounted`.
- `updated` — a bound property got a different value (not on its first value, nor after a cleared one). `event.detail` is `{ property, oldValue, newValue }`, where `property` is a path such as `"textContent"` or `"style.color"`; the values are arrays of class names for `className` and of nodes for `children`.

Only insertions and removals made by Neux count: `el.remove()` fires nothing and leaves the bindings live. Nor does an element appended with DOM APIs to an already mounted parent get `mounted`; use `render(config, parent)` instead.

**Done when:** everything `mounted` creates is stopped by the function it returns or in `removed`, and direct DOM removals have their own cleanup.

### 8. Add internationalization with i18n

```js
const t = i18n(
  {
    en: {
      greeting: "Hello, %{name}!",
      nav: { home: "Home" },
      price: "Price: %{amount}",
    },
    es: {
      greeting: "Hola, %{name}!",
      nav: { home: "Inicio" },
      price: "Precio: %{amount}",
    },
  },
  { language: "en", fallback: "en" }, // defaults: the browser language and "en"
);

t("greeting", { name: "Ana" }); // Hello, Ana!
t("nav.home"); // Home
t("nav.home", "es"); // Inicio, the same as t("nav.home", {}, "es")
t("greeting", { name: "Ana" }, "es"); // Hola, Ana!

// Intl formatting: a number or Date, or [value, options], in a placeholder; or as the first argument
t("price", { amount: [1234.5, { style: "currency", currency: "EUR" }] }); // Price: €1,234.50
t(new Date(2026, 6, 30), { dateStyle: "long" }); // July 30, 2026
```

To switch the language at runtime, read it from a signal inside a binding:

```js
const settings = signal({ lang: "en" });
render(
  { textContent: () => t("greeting", { name: "Ana" }, settings.lang) },
  document.body,
);
```

- A code matches the nearest locale, ignoring case and `_`/`-`: `es-MX` uses `es`. A key missing there is looked up only in the fallback, so keep a regional locale such as `en-GB` complete.
- There are no plural rules: choose the key yourself, `t(n === 1 ? "items.one" : "items.other", { n }, lang)`.
- A key found nowhere, or one that names a group (`"nav"`), is returned as is and reported once per locale through `reportError`. A placeholder without a value stays in the text.
- Formatting follows the locale the text comes from. Only the language, script, and region of a code count: pass `numberingSystem: "latn"` as an option, not `ar-u-nu-latn`.
- Locale codes are read once. To load a locale later, list it from the start (`de: {}`), assign it to the object you passed (`locales.de = await load("de")`), and only then switch the language signal.

**Done when:** all user-facing strings go through `t()`.

## Reference

### Reactive contexts (isolation)

All signals share a global context. A plugin or library can isolate its own by passing an object as `this` to every function involved:

```js
const ctx = {};
const isolated = signal.call(ctx, { count: 0 });
effect.call(ctx, () => console.log(isolated.count));
render.call(ctx, { textContent: () => isolated.count }, document.body);
untrack.call(ctx, () => isolated.count);
```

Effects and bindings track only signals of their own context. Inside a signal's method, call `effect()` as is: `effect.call(this, …)` would not track the signal.

### The `use` key

```js
// selector: "tag#id.class", the tag is optional
render({ use: "div#my-id.primary.large" });
// HTML markup: its first element is used
render({ use: "<span data-info='x'>content</span>", className: "highlight" });
// existing element: bindings and listeners are attached to it
render({ use: document.querySelector("#app"), className: "ready" });
```

- In a selector, `.` and `#` always start a new class or id: set a class such as `p-1.5` with `className`. Others (`md:flex`, `w-1/2`) are fine.
- A string with a `<` or inner whitespace is markup, and markup without an element renders an empty `div`. It is parsed as HTML: for a lone `<circle/>`, use `tagName: "circle"`.
- An existing element stays where it is if you pass no target. It keeps its classes, content, and children unless you set `className`, `textContent`, or `children`; to add a class, list the old ones too, or use `this.classList` in a handler. In a custom element, call `render({ use: this, shadowRootMode: "open", … })` in the constructor.
- Render an existing element only once, or its listeners and bindings are attached twice.

### Refresh a binding manually

For bindings that read plain (non-signal) data. Prefer signals:

```js
element.dispatchEvent(new CustomEvent("refresh")); // re-run all bindings of this element
element.dispatchEvent(
  new CustomEvent("refresh", { detail: ["textContent", "style.color"] }),
);
```

The bindings run at once, also firing `updated`. Static values, parents, and children are not refreshed.

### Exported TypeScript types

- `signal(value)` returns the type of `value`; give it explicitly for `null` or empty lists: `signal<State>({ items: [], error: null })`
- `ElementConfig` — an element config; `NodeConfig` — any single child value; `NodeConfigList` — a (nested) list of them
- `ReactiveProperty<T>` — a `T`, or a function that returns a `T` or `Promise<T>`; for a component prop that you read yourself, `T | (() => T)` is easier
- `ElementFunction<A, R>` — a function with the element as `this`: an `HTMLElement`, unless it declares another type: `on: { input(this: HTMLInputElement) { … } }` (also `SVGElement`, `MathMLElement`). A native event is `any` until you annotate it: `click(event: MouseEvent)`
- `ClassName` — one `className` entry
- `ElementLifecycle` — handlers of `mounted`, `removed`, and `updated`
- `Translator` — the function returned by `i18n()`
