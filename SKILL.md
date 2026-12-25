---
name: neux
description: Keeps real DOM in sync with reactive signals through plain config objects. Use when creating signal state, defining components, binding properties, rendering lists with diffing, wiring side effects and lifecycle hooks, or adding i18n from the Neux library.
---

# Neux — Developer Skill

Neux keeps the real DOM **in sync** with reactive signal state through plain config objects, with no JSX, compiler, or virtual DOM. Follow the steps to create, mount, and sync UI correctly.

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
  // computed: re-evaluated on every read, tracked through the fields it reads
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

- A **signal** is a `Proxy` of a plain object or array. Reads inside a running effect or binding are tracked, also through getters and methods. Writes schedule one batched re-run per tick (`setTimeout`), however many properties changed.
- Nested plain objects and arrays are reactive too, including ones assigned later (`state.items = []`). Class instances, `Map`, `Set`, `Date`, and null-prototype objects are returned as is and are not reactive: replace them instead of mutating them. Do not pass a class instance to `signal()` itself.
- An item read from a signal is a proxy, not the original: `state.items.includes(original)` is `false`. Compare a field such as `id`, or an item read from the signal (`state.selected === state.items[0]` works). Likewise, a method reads as a bound copy, not as the original function.
- Keep `Object.freeze()` data outside the signal: reading a nested object, array, or method of a frozen object throws a `TypeError`.
- Assign properties; `Object.defineProperty()` does not re-run effects.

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

**Done when:** every reusable UI unit is a component function, with its own state where needed.

### 3. Mount with render

```js
render(App(), document.body); // or a selector: render(App(), "#app")
```

`render(config, target)` creates DOM nodes, appends them to `target` (an element, `DocumentFragment`, or selector), and returns them:

- One config returns a `Node` (typed with `render<HTMLElement>(…)`), an array returns `Node[]`. `null`, `undefined`, booleans, and unsupported values (a class instance, `Date`, or function) render nothing and return `null`.
- Without a target, or when the selector matches nothing, the nodes stay detached and the root gets no `mounted` event (its children do).
- An error thrown by a binding of the config on its first run is thrown by `render()`, and nothing stays in the target. One inside the result of a `children` function is reported instead (see step 4).

**Done when:** `render()` returns without error and the target contains the expected nodes.

### 4. Bind reactive properties in configs

A function value is a **binding**: it re-runs when the signals it reads change. Any other value is set once. In bindings and event handlers, `this` is the element (use `function` or method syntax, not an arrow).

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

| Key                       | Value                                                                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tagName`                 | Tag name, `"div"` by default.                                                                                                                                                                                                          |
| `use`                     | [Selector, HTML markup, or an existing element](#the-use-key); overrides `tagName`.                                                                                                                                                    |
| `className` / `classList` | Aliases, so set only one. A class name or an array of them; replaces the classes the element has, including those from `use`. Entries are split on whitespace; `null`, `undefined`, and booleans are skipped.                          |
| `style`                   | Map of styles in camelCase or kebab-case. `!important` is ignored: use a class or `attributes: { style: "color: red !important" }` instead.                                                                                            |
| `attributes`              | Map of attributes that are not properties (`aria-label`). Values become strings, so `disabled: false` still disables: set `disabled` as an element property.                                                                           |
| `dataset`                 | Map of `data-*` attributes with camelCase keys (`userId` → `data-user-id`); a kebab-case key throws.                                                                                                                                   |
| `children`                | A child or a (nested) list: configs, nodes, strings, and numbers; `null`, `undefined`, and booleans are skipped. A `DocumentFragment` is emptied, so do not return the same one twice. Children of a `template` go into its `content`. |
| `on`                      | Map of event handlers, including the [lifecycle events](#7-use-lifecycle-events).                                                                                                                                                      |
| `shadowRootMode`          | `"open"` or `"closed"`: attaches a shadow root, and `children` render into it.                                                                                                                                                         |
| `adoptedStyleSheets`      | `CSSStyleSheet[]` for that shadow root.                                                                                                                                                                                                |
| `namespaceURI`            | Rarely needed: SVG and MathML are detected from the tag or inherited from the parent or target.                                                                                                                                        |
| any other key             | Element property: `value`, `checked`, `disabled`, `textContent`, `htmlFor`, or one of a custom element. A function nested in an object value (`data: { label: () => … }`) is assigned as is, not bound.                                |

`className`, `children`, `style`, `attributes`, `dataset`, each entry of those three maps, and any element property accept a binding.

- **Clearing:** `null` or `undefined` removes the attribute, style, or `data-*` entry, and restores the original value of an element property. A property, `className`, or `children` that is nullish from the start is not written, so what `use` brought stays (pass `[]` to remove its classes or children).
- **Order:** `value` and `selectedIndex` are applied after the other keys, and `multiple` before them, so their place in the config does not matter.
- **Errors:** a binding that throws on a re-run is reported through `reportError` and stops updating for good; handle expected errors inside it.
- **Async:** a binding may return a `Promise`; only the latest result is applied, and a rejection is reported without stopping the binding. Only reads before the first `await` are tracked, and a signal list returned as is does not track its items: copy it (`[...state.items]`) before the first `await`.

```js
const posts = signal({ page: 1 });
render(
  {
    children: async () => {
      const res = await fetch(
        `https://jsonplaceholder.typicode.com/posts/${posts.page}`,
      );
      const post = await res.json();
      return [{ tagName: "h3", textContent: post.title }];
    },
  },
  document.body,
);
```

**Done when:** all dynamic properties are functions and static values are set directly.

### 5. Render lists reactively

```js
render(
  {
    tagName: "ul",
    children: () =>
      state.items.map((item) => ({
        tagName: "li",
        // identity: tells equal-looking items apart
        dataset: { id: item.id },
        // bound on its own, so a new text does not re-run `children`
        textContent: () => item.text,
      })),
  },
  document.body,
);
```

A `children` binding re-runs when the list changes, but only DOM nodes that differ are replaced. A new child that equals an existing one (`isEqualNode`: tag, attributes, and light DOM children) is dropped, and **the existing one is kept with its old bindings and handlers**. Therefore:

- Give every child a distinguishing attribute (`id`, `data-id`), static or bound. Without it, removing the first of two identical rows can leave its handlers on the remaining one.
- Bind properties such as `checked` or `value` (`checked: () => item.done`). They are not compared, so a plain `checked: item.done` is ignored when the old child is kept.
- Shadow roots and `template` content are not compared either: children that differ only there need the attribute too.
- A `Node` you return, such as a cached component, follows the same rule: if an equal child is there, that one stays and yours is not shown.
- A binding may return a signal list or map as is (`children: () => state.items`), and changing its items re-runs it. A field of a config in that list needs a function of its own.

**Done when:** the list is correct after push, splice, and item changes, and every child has a distinguishing attribute.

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

- The getter runs immediately, and its reads are tracked anew on every run. A returned `Promise` passes its resolved value to the setter, unless the effect re-ran or was disposed meanwhile.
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
t("nav.home", "es"); // Inicio
t("greeting", { name: "Ana" }, "es"); // Hola, Ana!

// Intl formatting: [value, options] in a placeholder, or a number or date directly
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
- A key found nowhere, or one that names a group (`"nav"`), is returned as is and reported once per locale through `reportError`. A placeholder without a value stays in the text.
- Formatting follows the locale the text comes from. Only the language, script, and region of a code count: pass `numberingSystem: "latn"` as an option, not `ar-u-nu-latn`.
- Locale codes are read once. To load a locale later, list it from the start (`de: {}`) and assign it to the map when loaded.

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
- Render an existing element only once, or its listeners and bindings are attached twice.

### Refresh a binding manually

For bindings that read plain (non-signal) data. Prefer signals:

```js
element.dispatchEvent(new CustomEvent("refresh")); // re-run all bindings of this element
element.dispatchEvent(
  new CustomEvent("refresh", { detail: ["textContent", "style.color"] }),
);
```

Static values, parents, and children are not refreshed.

### Exported TypeScript types

- `ElementConfig` — an element config; `NodeConfig` — any single child value; `NodeConfigList` — a (nested) list of them
- `ReactiveProperty<T>` — a `T`, or a function that returns a `T` or `Promise<T>`
- `ElementFunction<A, R>` — a function with the element as `this`: an `HTMLElement`, unless it declares another type (`this: HTMLInputElement`, `this: SVGElement`, `this: MathMLElement`)
- `ClassName` — one `className` entry
- `ElementLifecycle` — handlers of `mounted`, `removed`, and `updated`
- `Translator` — the function returned by `i18n()`
