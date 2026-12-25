# Neux

[Neux](https://neux.dev "Native Element UI eXtension") is a lightweight frontend library for building dynamic user interfaces using declarative element definitions and reactive signals to modify them. It leverages native JavaScript and DOM APIs to minimize boilerplate, making it ideal for creating single page applications (SPAs) and custom web components.

**Try it in the playground:**

- 📝 [To-Do App](https://v49.livecodes.io/?x=id/yadr5hya8mm)
- 🧩 [15 Puzzle](https://v49.livecodes.io/?x=id/d752rxemyk6)
- 🎲 [Tic-Tac-Toe](https://v49.livecodes.io/?x=id/ryvyt24ixrn)
- ⏰ [SVG Clock](https://v49.livecodes.io/?x=id/ufnp33xxxv4)
- 🎨 [Sketch](https://v49.livecodes.io/?x=id/ycy3uewd3ni)
- 👑 [WebAwesome](https://v49.livecodes.io/?x=id/8jsi5xgduey)

## Features

- No JSX, no compiler — works at runtime.
- Framework-agnostic, use any part of the library independently.
- Declarative wrapper around low-level DOM APIs without complex abstractions.
- Function-based reactivity with direct DOM manipulation, no virtual DOM.
- Built-in localization support for dynamic language adaptation.
- Easy integration with CSS modules, Tailwind CSS, and other styling solutions.
- Minimal bundle size (about 4.5 KB gzipped) with zero dependencies.
- Open source and available under the MIT license.

## For AI Agents

Install the Neux skill to get tailored help when coding with this library:

```sh
npx skills add meefik/neux
```

## Getting Started

Neux works with or without a build step. To use it with a bundler such as Vite, install it from npm:

```sh
npm install neux
```

Or import it as an ES module:

```html
<script type="module">
  // Import Neux functions
  import { render, signal } from "https://esm.sh/neux";
  // Start building your app right away!
</script>
```

To use Neux directly in the browser without npm, add the following to your HTML page:

```html
<script src="https://unpkg.com/neux"></script>
<script>
  // Import Neux functions
  const { render, signal } = window.neux;
  // Start building your app right away!
</script>
```

This example creates a button with a counter. Each click increments the count, and the text updates automatically:

```js
import { render, signal } from "neux";
// Create reactive state
const state = signal({ count: 1 });
// Render button element and mount to document.body
render(
  {
    // Tag name
    tagName: "button",
    // Class names
    className: ["btn", "primary"],
    // Event listeners
    on: {
      // Increment count on click
      click: () => state.count++,
    },
    // Dynamic text content
    children: () => [`Count: ${state.count}`],
  },
  document.body,
);
```

## Rendering Elements

`render(config, target)` creates DOM nodes from plain JavaScript objects and appends them to the target: an element, a `DocumentFragment`, or a CSS selector. (A `template` receives them in its `content`.)

- One config returns a `Node`, and an array of configs returns `Node[]`. In TypeScript, `render<HTMLElement>(…)` types the result.
- `null`, `undefined`, booleans, and unsupported values (a class instance, `Date`, or function) render nothing, and `render()` returns `null`.
- Without a target, or when the selector matches nothing, the nodes stay detached: attach them yourself. The root then receives no `mounted` event, but its children do.
- If a property function of the config throws on its first run, `render()` throws the error and leaves nothing in the target.

```js
import { render } from "neux";

const el = render({
  tagName: "ul",
  className: ["list"],
  children: ["Item 1", "Item 2"].map((item, index) => {
    return {
      tagName: "li",
      style: { color: "red" },
      attributes: { title: item },
      dataset: { index },
      textContent: item,
    };
  }),
});
```

The `el` variable will contain an HTML element with the following markup:

```html
<ul class="list">
  <li style="color: red;" title="Item 1" data-index="0">Item 1</li>
  <li style="color: red;" title="Item 2" data-index="1">Item 2</li>
</ul>
```

### Element configuration

- `tagName`: The tag name, `"div"` by default.
- `use`: A tag selector, HTML markup, or an existing element; takes precedence over `tagName`. See [Ways to create an element](#ways-to-create-an-element).
- `className`: A class name or an array of them. They replace the classes the element already has, including those from `use`. Entries are split on whitespace; `null`, `undefined`, and booleans are skipped, so `cond && "active"` is safe.
- `classList`: An alias of `className`. Both set the same class list, so use only one of them.
- `style`: A map of inline styles, in camelCase (`backgroundColor`) or kebab-case (`background-color`). A value with `!important` is ignored, as in `element.style`: use a class, or `attributes: { style: "color: red !important" }` instead of `style`.
- `attributes`: A map of attributes that are not element properties, such as `aria-label` and all SVG and MathML attributes (`viewBox`, `d`, `fill`). As direct keys of the config they are ignored without an error. Values are converted to strings, so `disabled: false` still disables the element: set boolean attributes as element properties instead.
- `dataset`: A map of `data-*` attributes with camelCase keys (`userId` sets `data-user-id`). A kebab-case key throws a `SyntaxError`.
- `children`: A child or an array of them, which may be nested. A child is a config, a `Node`, a string, or a number; `null`, `undefined`, and booleans are skipped. A function inside the array is ignored: make the whole `children` a function, or wrap the changing part in an element of its own. A `DocumentFragment` contributes its child nodes, which empties it, so a function must not return the same one again.
- `on`: A map of event handlers, including the [lifecycle events](#lifecycle-events). A handler next to `on`, such as a `mounted` key in the config itself, does not work.
- `shadowRootMode`: `"open"` or `"closed"` attaches a [shadow root](https://developer.mozilla.org/docs/Web/API/Web_components/Using_shadow_DOM), and `children` render into it.
- `adoptedStyleSheets`: An array of [CSSStyleSheet](https://developer.mozilla.org/docs/Web/API/CSSStyleSheet) objects for that shadow root.
- `namespaceURI`: The [XML namespace](https://developer.mozilla.org/docs/Web/API/Document/createElementNS). Rarely needed, as SVG and MathML are detected from the tag name or inherited from the parent element or the target.

Any other key is an element property, such as `id`, `value`, `checked`, `disabled`, `textContent`, `innerHTML`, or a property of a custom element.

`value` and `selectedIndex` are applied after the other keys and `multiple` before them, so their position in the config does not matter. A later change to `max` or the options does not apply `value` again. Setting `value` also resets the text selection, so set `selectionStart` and `selectionEnd` in a `mounted` handler.

### Reactive properties

Use a function to make a property reactive: it re-runs when the [signals](#reactive-signals) it reads change. This works for `className`, `style`, `attributes`, `dataset`, `children`, any element property, and each key inside `style`, `attributes`, and `dataset`. A function nested in another object value, such as `data: { label: () => … }`, is assigned as is.

```js
import { render, signal } from "neux";

const state = signal({ count: 0, color: "green" });
render(
  {
    tagName: "button",
    disabled: () => state.count >= 10,
    className: () => ["btn", state.count > 0 && "active"],
    style: { color: () => state.color },
    textContent: () => `Count: ${state.count}`,
    on: { click: () => state.count++ },
  },
  document.body,
);
```

- `this` is the element in property functions and event handlers (except in arrow functions). TypeScript sees it as an `HTMLElement`; declare another type when you need it, such as `HTMLInputElement`, `SVGElement`, or `MathMLElement`: `click(this: SVGElement) { … }`.
- Returning `null` or `undefined` clears the property: it removes the attribute, style, or dataset entry, and restores the original value of an element property.
- A property, `className`, or `children` that is `null` or `undefined` from the start is not written, so optional values can be passed straight through (`{ title: props.title }`). Pass `[]` to remove the classes or children that came with `use`.
- A function may return a signal list or map as is, such as `children: () => state.items` or `style: () => state.style`: changing its items re-runs the function. If the items are element configs, make their changing fields functions too.
- A function that throws on a re-run is reported through `reportError` and stops updating the element, so handle expected errors inside it.

When functions read plain (non-signal) data, dispatch a `refresh` event to re-run them:

```js
// Re-run every function of the element
el.dispatchEvent(new CustomEvent("refresh"));
// Re-run only the given ones, such as "textContent" or "style.color"
el.dispatchEvent(new CustomEvent("refresh", { detail: ["textContent"] }));
```

Static values are not applied again, and the children and parents of the element are not refreshed.

### Lifecycle events

- `mounted` fires when the element is inserted, on parents before their children. An element that was removed and is shown again receives it again: its reactive properties are rebuilt, and static ones are applied again, so `value: ""` clears what the user typed (use a function instead). Static `children` are kept. A function returned from the handler is called when the element is removed, after its `removed` handler. Use it to stop what the handler started. An `async` handler cannot return one.
- `updated` fires when a reactive property gets a different value, but not for its first value, nor after a cleared one. `event.detail` is `{ property, oldValue, newValue }`, where `property` is a path such as `"textContent"` or `"style.color"`. The values are arrays of class names for `className`, and of child nodes for `children`.
- `removed` fires when a `children` update removes the element, on parents before their children, and stops its reactive properties. It is always paired with `mounted`.

```js
import { render, effect, signal } from "neux";

const state = signal({ title: "Hello" });
render(
  {
    on: {
      mounted() {
        // The effect stops when the element is removed
        return effect(() => {
          document.title = state.title;
        });
      },
    },
  },
  document.body,
);
```

Only insertions and removals made by Neux count. Removing an element with `el.remove()` fires nothing, leaves its reactive properties live, and does not call the function returned from `mounted`. An element appended with DOM APIs to a parent that is already mounted never receives these events either: render into the parent with `render(config, parent)` instead.

```js
import { render, signal } from "neux";

const state = signal({ count: 0, show: false });
render(
  {
    on: {
      mounted() {
        state.show = true;
      },
    },
    children() {
      return (
        state.show && [
          {
            on: {
              mounted(e) {
                console.log("mounted", e);
                state.count++;
              },
              updated(e) {
                console.log("updated", e);
                state.show = false;
              },
              removed(e) {
                console.log("removed", e);
              },
            },
            textContent: () => `Count: ${state.count}`,
          },
        ]
      );
    },
  },
  document.body,
);
```

### Ways to create an element

Besides `tagName`, the `use` property creates an element from HTML markup, a tag selector, or an existing element.

**HTML markup** is any string with a `<` or inner whitespace, and its first element is used. For example, you can include an SVG icon and change its styles:

```js
import { render } from "neux";

const svg = render({
  use: `<svg viewBox="0 0 100 100" fill="currentColor"><circle cx="50" cy="50" r="50"/></svg>`,
  className: ["icon"],
  style: {
    color: "green",
  },
  attributes: {
    width: "64px",
    height: "64px",
  },
});

console.log(svg.outerHTML);
```

HTML output:

```html
<svg
  viewBox="0 0 100 100"
  fill="currentColor"
  class="icon"
  style="color: green;"
  width="64px"
  height="64px"
>
  <circle cx="50" cy="50" r="50"></circle>
</svg>
```

Markup without an element, such as plain text, renders an empty `div`. It is parsed as HTML, so a lone `"<circle/>"` does not become an SVG element: use `tagName: "circle"` instead.

**A tag selector** sets the tag, id, and classes. In it, `.` and `#` always start a new class or id, so set a class such as `p-1.5` with `className`:

```js
import { render } from "neux";

const button = render({
  use: "button#my-btn.btn.primary",
  textContent: "Click Me",
});

console.log(button.outerHTML);
```

HTML output:

```html
<button id="my-btn" class="btn primary">Click Me</button>
```

**An existing element** is used as is. Render it only once, or its event listeners and reactive properties are attached twice:

```js
import { render } from "neux";

render({
  use: document.querySelector("#app"),
  className: "ready",
});
```

## Reactive Signals

A signal is a reactive proxy of a plain object or array. It tracks what each effect and reactive property reads, and re-runs them when that changes.

```js
import { signal } from "neux";

const state = signal({
  // reactive fields
  count: 1,
  list: [{ text: "Item 1" }, { text: "Item 2", checked: true }],
  // computed field
  get double() {
    return this.count * 2;
  },
  // method that mutates state
  increment() {
    this.count++;
  },
});

// Modify fields
state.increment();
state.list.push({ text: "Item 3" });

// Remove the computed property
delete state.double;
```

An effect or binding that reads a computed getter re-runs whenever a property the getter reads changes. The getter is computed once per update (a batch of re-runs, a `render()` call, or a `refresh` event) and its value is shared, so many rows can use one lookup:

```js
const board = signal({
  columns: [{ title: "To do", cards: [{ id: 1, text: "Test" }] }],
  get columnOf() {
    return new Map(
      this.columns.flatMap((column) =>
        column.cards.map((card) => [card.id, column]),
      ),
    );
  },
});

const Card = (card) => ({
  dataset: { id: card.id },
  textContent: () => `${board.columnOf.get(card.id)?.title}: ${card.text}`,
});
```

Because effects and bindings share the value:

- **Do not change an object that a getter returns**, as the others see the change. An array that the getter builds is safe: each reader gets its own copy, so `state.sorted.reverse()` affects no one else. The items are not copied, and neither is a signal list returned as is (`return this.items`).
- **Use a method for a value that must be new on every call**, such as `nextId()`, or that can be used only once, such as an iterator. Methods are never cached.
- **Do not change plain (non-signal) data in an effect, binding, or lifecycle handler** that a getter reads: the others may still get the old value in the same update. Changed elsewhere, it is read again in the next update or `refresh`.

DOM nodes, and arrays that contain them, are not shared: each reader gets new ones. Outside effects and bindings, such as in event handlers, and inside `untrack()`, a getter is computed on every read.

- Nested plain objects and arrays are reactive too. Class instances, `Map`, `Set`, `Date`, and objects with a null prototype are returned as is and are not reactive: replace them instead of mutating them. Do not pass a class instance to `signal()` itself.
- `signal()` does not copy the object you pass: changing the signal changes that object. Pass `structuredClone(data)` to keep the original as it is.
- Change the properties of a signal rather than reassigning the variable that holds it, as existing bindings keep using the old one.
- An object read from a signal is a proxy, not the original, so `state.items.includes(original)` is `false`. Compare a field such as `id`, or use an item read from the signal. Likewise, a method reads as a bound copy, not as the original function.
- Keep `Object.freeze()` data outside the signal: reading a nested object, array, or method of a frozen object throws a `TypeError`.
- Assign properties normally: `Object.defineProperty()` does not re-run effects.

### Rendering lists

```js
import { signal, render } from "neux";

const list = signal([
  { id: 1, text: "Item 1" },
  { id: 2, text: "Item 2" },
]);

render(
  {
    tagName: "ul",
    children: () => {
      // Track changes in the list array,
      // such as adding, replacing, or deleting items
      return list.map((item) => {
        return {
          tagName: "li",
          dataset: {
            // Use unique attribute to force rerendering when item is replaced
            id: () => item.id,
          },
          // Track changes to the specific field
          textContent: () => item.text,
        };
      });
    },
  },
  document.body,
);

// Add new item to the array and then re-render the list
list.push({ id: 3, text: "Item 3" });
// Replace an existing item with a new one; its unique `id`
// makes the new item render as a new element
list.splice(1, 1, { id: 4, text: "Item 4" });
// Change the text content of the `li` element. On its own, this keeps the
// element; here it lands in the same batch as the list changes above, so the
// re-rendered list builds a fresh `li` with the new text
list[0].text = "Item 1 was changed";
```

A `children` function re-runs when the list changes, but only the DOM nodes that differ are replaced. A new child that equals an existing one (same tag, attributes, and children) is dropped, and the existing one is kept **with its old functions and event handlers**. Therefore:

- **Give each child a unique attribute**, such as `dataset: { id: item.id }`. Without it, after removing the first of two identical rows with a "Delete" button, the remaining button may still act on the removed item. The same goes for a single child, such as a form that shows one record at a time.
- **Keep the item objects when you reload data.** A kept child still uses the item it was created with, so if a new object with the same `id` takes its place, the child goes on reading and changing the old one. Copy the new data into the existing items instead:

  ```js
  function setItems(items) {
    const old = new Map(state.items.map((item) => [item.id, item]));
    state.items = items.map((item) =>
      Object.assign(old.get(item.id) ?? {}, item),
    );
  }
  ```

- **Use functions for properties** such as `checked` or `value` (`checked: () => item.done`). They are not compared, so a plain value is ignored when the existing child is kept.
- **Do not search the data in the functions of every row**, such as `state.items.find(…)`: each row then depends on the whole list, and with 1,000 rows one change can take seconds. Pass the row what it needs instead, such as its item and the list it is in: `column.cards.map((card) => Card(card, column))`. Or let a [getter](#reactive-signals) build a `Map` once for all rows. Searching in event handlers is fine.
- Shadow roots and the `content` of a `template` are not compared either, so children that differ only there need a unique attribute too.

### Async functions

A reactive function may be asynchronous, for example to fetch data. Only its latest result is applied, and a rejected promise is reported through `reportError`:

```js
import { signal, render } from "neux";

const Header = (title) => {
  return {
    tagName: "h3",
    textContent: title,
  };
};

const Content = (body) => {
  return {
    tagName: "p",
    textContent: body,
  };
};

const Button = ({ text, disabled, onClick }) => {
  return {
    tagName: "button",
    disabled,
    textContent: text,
    on: {
      click: onClick,
    },
  };
};

const Navigation = (state) => {
  return {
    children: [
      Button({
        text: "< Prev",
        disabled: () => state.page === 1,
        onClick: () => state.prev(),
      }),
      Button({
        text: "Next >",
        disabled: () => state.page === 100,
        onClick: () => state.next(),
      }),
    ],
  };
};

const App = () => {
  const state = signal({
    page: 1,
    prev() {
      if (this.page > 1) this.page--;
    },
    next() {
      if (this.page < 100) this.page++;
    },
    async fetchPage() {
      const response = await fetch(
        `https://jsonplaceholder.typicode.com/posts/${this.page}`,
      );
      return await response.json();
    },
  });
  return {
    children: async () => {
      const data = await state.fetchPage();
      return [Header(data.title), Content(data.body), Navigation(state)];
    },
  };
};

render(App(), document.body);
```

Only signals read before the first `await` are tracked. A signal list that an async function returns as is does not track its items: copy it (`[...state.items]`) before the first `await`.

### Effects

Use `effect()` to react to changes outside the DOM, such as for logging or saving data:

```js
import { signal, effect } from "neux";

const state = signal({ count: 1 });

// Track changes to `count` and log the value
const dispose = effect(() => {
  console.log(`Count: ${state.count}`);
});

// Change the count value
state.count++;

// Stop tracking changes and clear all associated subscriptions
setTimeout(() => dispose(), 0);
```

The callback runs immediately, then again whenever a property it read changes. It runs at most once per tick (`setTimeout`), however many properties changed, and what it reads is tracked anew on every run.

An optional second callback receives the result, or the resolved value of a returned promise. What it reads is not tracked:

```js
effect(
  () => state.count,
  (count) => console.log(count),
);
```

An effect is not re-run by its own writes in the first callback, so `state.count++` there does not loop. Writes in the second callback do re-run it.

To ignore reactive reads inside an effect, use `untrack()`:

```js
import { signal, effect, untrack } from "neux";

const state = signal({ count: 1, label: "Count" });

// Track changes to `count` only
// Reading `label` inside untrack() won't subscribe the effect
effect(() => {
  const label = untrack(() => state.label);
  console.log(`${label}: ${state.count}`);
});

// Re-runs the effect
state.count++;
// Does not re-run the effect
state.label = "Total";
```

If the first callback throws on its first run, the error is thrown to the caller. If it throws later, the error is reported through `reportError` (or `console.error` where it is unavailable) and the effect stops. An error in the second callback or a rejected promise is only reported.

A re-run of an effect does not dispose the effects created inside it. Dispose them yourself, or the copies pile up:

```js
let inner;
effect(() => {
  inner?.();
  console.log(state.label);
  inner = effect(() => console.log(state.count));
});
```

## Internationalization

`i18n()` returns a function that translates keys and formats numbers and dates with [Intl.NumberFormat](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat) and [Intl.DateTimeFormat](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat):

```js
import { i18n } from "neux";

const t = i18n(
  {
    en: {
      say: {
        hello: "Hello %{name}!",
      },
      number: "number: %{val}",
      date: "date: %{val}",
    },
    ru: {
      say: {
        hello: "Привет %{name}!",
      },
      number: "число: %{val}",
      date: "дата: %{val}",
    },
  },
  {
    language: "en", // the browser language by default
    fallback: "en", // "en" by default
  },
);

const msg = t("say.hello", { name: "World" });
console.log(msg); // Hello World!

const numberMsg = t("number", {
  val: [
    12345,
    {
      style: "currency",
      currency: "USD",
    },
  ],
});
console.log(numberMsg); // number: $12,345.00

const dateMsg = t("date", {
  val: [
    new Date(2025, 0, 15),
    {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    },
  ],
});
console.log(dateMsg); // date: Wednesday, January 15, 2025

const msgRu = t("say.hello", { name: "Мир" }, "ru");
console.log(msgRu); // Привет Мир!

// Without a key, a number or date is formatted directly
console.log(t(0.25, { style: "percent" })); // 25%
```

To switch the language at runtime, keep it in a signal and pass it from a reactive function: `textContent: () => t("say.hello", { name }, state.lang)`.

- A language code matches the nearest locale, ignoring case and `_` or `-`: `ru-RU` uses `ru`. A key missing there is looked up only in the fallback, so keep a regional locale such as `en-GB` complete.
- A key found nowhere, or one that names a group such as `say`, is returned as is and reported once per locale through `reportError`.
- Numbers and dates follow the locale the text comes from. Only the language, script, and region of a code are used, so pass `numberingSystem: "latn"` as an option instead of `ar-u-nu-latn`.
- Language codes are read once. To load a language on demand, list it from the start (`de: {}`) and assign its translations to the same object later (`locales.de = …`).

## Custom Context

All signals share one global context by default. To isolate the state of a plugin or a web component, bind the functions to an object of your own:

```js
import { signal, render } from "neux";

// Custom context
const ctx = {};
const s = signal.bind(ctx);
const r = render.bind(ctx);
// Signal with custom context
const state = s({
  count: 1,
});
// Render with the same context
r(
  {
    textContent: () => state.count,
  },
  document.body,
);
// Change the reactive value
state.count++;
```

Effects and reactive properties track only signals of their own context, so bind `effect()` and `untrack()` to the same object when you use them. Inside a signal's method, call `effect()` as is: `effect.call(this, …)` would not track the signal.

## Simple Routing

Keep the current path in a signal to switch between views. This example uses the URL hash:

```js
import { signal, render } from "neux";

// Initialize routing state
const state = signal({
  path: location.hash.slice(1) || "Home",
});
// Route components
const Home = () => ({
  textContent: "Welcome to the Home Page!",
});
const About = () => ({
  textContent: "This is the About Page.",
});
const NotFound = () => ({
  textContent: "404 - Page Not Found",
});
const Button = (page) => {
  return {
    tagName: "a",
    href: `#${page}`,
    textContent: page,
  };
};
// Route views
const views = { Home, About };
// App layout with navigation and content
render(
  {
    children: [
      // Navigation links
      {
        tagName: "nav",
        style: { display: "flex", gap: "0.5rem" },
        children: [Button("Home"), Button("About"), Button("Blog")],
      },
      // Main content
      {
        tagName: "main",
        style: { padding: "1rem 0" },
        children: () => {
          const View = views[state.path];
          return View ? View() : NotFound();
        },
      },
    ],
  },
  document.body,
);
// Update state on hash change
window.addEventListener("hashchange", () => {
  state.path = location.hash.slice(1) || "Home";
});
```

## Building with Vite

To use Neux with the [Vite](https://vite.dev) bundler:

**1.** Create a new Vite project:

```sh
npm init vite@latest -- --template vanilla
```

**2.** Install the `neux` module:

```sh
npm install neux
```

**3.** Paste your application code into the `src/main.js` file:

```js
import { render } from "neux";

render(
  {
    textContent: "Hello World!",
  },
  "#app",
);
```

**4.** Run the project:

```sh
npm run dev
```

## Using with Tailwind CSS

Use [Tailwind CSS](https://tailwindcss.com) classes in `className`. To [set it up with Vite](https://tailwindcss.com/docs/installation/using-vite):

**1.** Install the required modules:

```sh
npm install --save-dev tailwindcss @tailwindcss/vite
```

**2.** Create the file `vite.config.js`:

```js
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [tailwindcss()],
});
```

**3.** Update the `src/style.css` file with:

```css
@import "tailwindcss";
```

**4.** Update the `src/main.js` file with the example:

```js
import "./style.css";
import { render } from "neux";

render(
  {
    tagName: "h1",
    className: ["text-3xl", "font-bold", "underline"],
    textContent: "Hello world!",
  },
  "#app",
);
```

## Using with daisyUI

[daisyUI](https://daisyui.com) is a component library for Tailwind CSS. After setting up Tailwind CSS as above:

**1.** Install the required module:

```sh
npm install --save-dev daisyui
```

**2.** Update the `src/style.css` file with:

```css
@import "tailwindcss";
@plugin "daisyui";
```

**3.** Update the `src/main.js` file with the example:

```js
import "./style.css";
import { signal, render } from "neux";

const state = signal({
  count: 0,
  inc() {
    this.count < 100 && this.count++;
  },
  dec() {
    this.count > 0 && this.count--;
  },
});

render(
  {
    className: ["container", "m-auto", "p-8", "flex", "gap-4"],
    children: [
      {
        tagName: "button",
        className: ["btn", "btn-primary"],
        textContent: "-1",
        on: {
          click: () => state.dec(),
        },
      },
      {
        tagName: "input",
        type: "number",
        className: ["input", "w-full"],
        attributes: { min: 0, max: 100 },
        value: () => state.count,
        on: {
          change: ({ target }) => {
            const value = parseInt(target.value) || 0;
            state.count = Math.min(100, Math.max(0, value));
            // An unchanged count does not re-run the binding, so reset the input
            target.value = state.count;
          },
        },
      },
      {
        tagName: "button",
        className: ["btn", "btn-primary"],
        textContent: "+1",
        on: {
          click: () => state.inc(),
        },
      },
    ],
  },
  "#app",
);
```

## Using with Web Components

Neux works with any [Web Components](https://developer.mozilla.org/docs/Web/API/Web_Components), such as those of [these libraries](https://open-wc.org/guides/community/component-libraries/). Here is an example with [WebAwesome](https://webawesome.com):

**1.** Install the required module:

```sh
npm install @awesome.me/webawesome
```

**2.** Update the `src/main.js` file with the example:

```js
// Web Awesome styles
import "@awesome.me/webawesome/dist/styles/webawesome.css";
// Import the components you want to use
import "@awesome.me/webawesome/dist/components/button/button.js";
import "@awesome.me/webawesome/dist/components/card/card.js";
import "@awesome.me/webawesome/dist/components/checkbox/checkbox.js";
import "@awesome.me/webawesome/dist/components/input/input.js";

import { render } from "neux";

const Input = ({ label, type, icon, required = true }) => {
  return {
    tagName: "wa-input",
    label,
    type,
    required,
    children: [
      {
        tagName: "wa-icon",
        slot: "start",
        name: icon,
      },
    ],
  };
};

const Checkbox = ({ text }) => {
  return {
    tagName: "wa-checkbox",
    textContent: text,
  };
};

const Button = ({ text, appearance, type }) => {
  return {
    tagName: "wa-button",
    appearance,
    textContent: text,
    type,
  };
};

const Card = (children) => {
  return {
    tagName: "wa-card",
    className: ["card-basic"],
    children,
  };
};

const Form = (children) => {
  return {
    tagName: "form",
    className: ["wa-stack"],
    children,
    on: {
      submit(e) {
        e.preventDefault();
        alert("All fields are valid!");
      },
    },
  };
};

const LoginForm = () => {
  return {
    className: [
      "wa-cloak",
      "wa-justify-content-center",
      "wa-align-items-center",
    ],
    style: {
      width: "100vw",
      height: "100vh",
    },
    children: [
      Card(
        Form([
          Input({ label: "Email", type: "email", icon: "envelope" }),
          Input({ label: "Password", type: "password", icon: "lock" }),
          Checkbox({ text: "Remember me" }),
          Button({ text: "Log In", appearance: "filled", type: "submit" }),
        ]),
      ),
    ],
  };
};

render(LoginForm(), "#app");
```

## Creating your own Web Component

You can also build a web component with Neux, without a [base library](https://open-wc.org/guides/community/base-libraries/):

```js
import { signal, render } from "neux";

// Create a custom web component
class Counter extends HTMLElement {
  // List of attributes to observe for changes
  static observedAttributes = ["value"];
  // The component constructor override
  constructor() {
    super();
    const ctx = {};
    this.attrs = signal.call(ctx, {});
    const shadowRoot = this.attachShadow({ mode: "open" });
    render.call(ctx, this.#config(), shadowRoot);
  }
  // Called when an observed attribute is changed
  attributeChangedCallback(name, oldv, newv) {
    this.attrs[name] = newv;
  }
  // Describe the object to render the component
  #config() {
    return [
      {
        tagName: "input",
        type: "number",
        value: () => this.attrs.value,
        attributes: {
          min: 0,
          max: 100,
        },
        on: {
          change: (e) => {
            this.attrs.value = e.target.value;
          },
        },
      },
      {
        children: [
          {
            tagName: "slot",
            name: "label",
          },
          {
            tagName: "span",
            textContent: () => this.attrs.value,
          },
        ],
      },
    ];
  }
}
// Define custom element
customElements.define("ne-counter", Counter);
```

The constructor runs before `render()` applies the properties, attributes, and children of the config, so do not rely on them there.

Use this custom element:

```js
render(
  {
    tagName: "ne-counter",
    attributes: {
      value: 5,
    },
    children: [
      {
        tagName: "span",
        slot: "label",
        textContent: "Count: ",
      },
    ],
  },
  document.body,
);
```

## Code Example

A simple to-do list:

```js
import { signal, render, i18n } from "neux";

const t = i18n({
  en: {
    title: "To Do",
    inputPlaceholder: "Enter your task...",
    markAll: "Mark all as complete",
    completed: "Completed %{completed} of %{total}",
  },
});

let nextId = 1;
const createTask = (text, checked = false) => ({ id: nextId++, text, checked });

const Header = () => {
  return {
    tagName: "h1",
    textContent: t("title"),
  };
};

const TaskInput = (list) => {
  return {
    tagName: "input",
    placeholder: t("inputPlaceholder"),
    autofocus: true,
    on: {
      keyup(e) {
        const text = e.target.value.trim();
        if (e.key === "Enter" && text) {
          list.push(createTask(text));
          e.target.value = "";
        }
      },
    },
  };
};

const MarkAll = (list) => {
  return {
    tagName: "label",
    children: [
      {
        tagName: "input",
        type: "checkbox",
        on: {
          change(e) {
            const checked = e.target.checked;
            list.forEach((item) => {
              item.checked = checked;
            });
          },
        },
      },
      t("markAll"),
    ],
  };
};

const TaskItem = (list, item) => {
  return {
    tagName: "li",
    style: { display: "flex", gap: "0.5rem" },
    dataset: {
      id: item.id,
    },
    children: [
      {
        tagName: "input",
        type: "checkbox",
        checked: () => item.checked,
        on: {
          change(e) {
            item.checked = e.target.checked;
          },
        },
      },
      {
        tagName: "label",
        style: {
          textDecoration: () => (item.checked ? "line-through" : "none"),
        },
        textContent: () => item.text,
      },
      {
        tagName: "button",
        textContent: "x",
        on: {
          click() {
            const index = list.indexOf(item);
            list.splice(index, 1);
          },
        },
      },
    ],
  };
};

const TaskList = (list) => {
  return {
    tagName: "ul",
    children: () => list.map((item) => TaskItem(list, item)),
  };
};

const Footer = (list) => {
  return {
    textContent: () => {
      const total = list.length;
      const completed = list.filter((item) => item.checked).length;
      return t("completed", { completed, total });
    },
  };
};

const App = () => {
  const list = signal([
    createTask("Item 1"),
    createTask("Item 2", true),
    createTask("Item 3"),
  ]);

  return {
    children: [
      Header(),
      TaskInput(list),
      MarkAll(list),
      TaskList(list),
      Footer(list),
    ],
  };
};

render(App(), document.body);
```

## License

[MIT](LICENSE) — Anton Skshidlevsky (aka meefik)
