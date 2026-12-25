/**
 * Declarative DOM rendering with reactive bindings.
 *
 * Parses tag selectors, creates elements (including SVG/MathML), and diffs
 * reactive children directly against the real DOM, with no virtual DOM.
 * Property accesses inside callbacks are tracked by signal effects, so updates
 * flow automatically on change.
 *
 * @module render
 */

import {
  getOrCreate,
  hasOwn,
  inPass,
  PASS,
  report,
  RUN,
  unwrap,
} from "./helpers.js";
import { effect } from "./signal.js";

/** XML namespace URIs for auto-detection and explicit assignment. */
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
const MATH_NS = "http://www.w3.org/1998/Math/MathML";

/** Namespaces auto-detected from the tag name. */
const NS_BY_TAG: Record<string, string> = { svg: SVG_NS, math: MATH_NS };

/** Attributes whose name is not the lowercased name of the property that reflects them. */
const ATTR_BY_PROP: Record<string, string> = {
  acceptCharset: "accept-charset",
  defaultValue: "value",
  htmlFor: "for",
  httpEquiv: "http-equiv",
  relList: "rel",
};

/** Returns the sort order of a config key; keys of the same order stay as listed. */
function orderOf(key: string): number {
  return key === "multiple"
    ? -1
    : +(key === "value" || key === "selectedIndex");
}

/**
 * A function called with an element as `this`: an `HTMLElement`, unless the
 * function declares another type, such as `this: HTMLInputElement`,
 * `this: SVGElement`, or `this: MathMLElement`.
 *
 * @category Render
 *
 * @typeParam A The parameters.
 * @typeParam R The returned value.
 */
export type ElementFunction<A extends unknown[] = [], R = void> =
  // The first type is the default for a function that declares none. The second
  // accepts any declared one, and lets a component call the handler of another.
  ((this: HTMLElement, ...args: A) => R) | ((this: any, ...args: A) => R);

/**
 * A value that is either the desired type directly, or a function that returns it.
 *
 * When a function is provided, it will be called inside a reactive
 * {@link effect} so that its return value updates automatically when
 * tracked properties change. The function may be async: only the latest
 * resolved value is applied.
 *
 * @category Render
 *
 * @typeParam T The type of the value.
 */
export type ReactiveProperty<T> = T | ElementFunction<[], T | Promise<T>>;

/**
 * A single class name entry. `null`, `undefined`, and booleans are skipped;
 * strings and numbers are used as is (`0` is a value, and an empty string adds
 * no class). Entries are split on whitespace.
 *
 * @category Render
 */
export type ClassName = string | number | boolean | null | undefined;

/**
 * A child node config value that can be passed to render or used as children.
 * `null`, `undefined`, and booleans are skipped; strings and numbers are used
 * as is (`0` is a value, and an empty string renders an empty text node).
 *
 * @category Render
 */
export type NodeConfig =
  Node | string | number | boolean | null | undefined | ElementConfig;

/**
 * A list of child node configs. Nested lists are flattened in order, so a
 * component may return a list inside a list.
 *
 * @category Render
 */
export type NodeConfigList = (NodeConfig | NodeConfigList)[];

/**
 * Configuration object passed to {@link render} or used as a child config.
 *
 * Known keys (`tagName`, `className`, `classList`, `attributes`, `dataset`, `style`, `children`,
 * `shadowRootMode`, `adoptedStyleSheets`, `namespaceURI`, `on`, `use`) are handled
 * by the renderer. All other keys are treated as element properties and bound reactively; a function nested inside an object value is assigned as is, not bound.
 * A property that is `null` or `undefined` from the start, or on the first run of its function, is not written (`className` and `children` then keep what the element already has), `value` and `selectedIndex` are applied after the other keys, and `multiple` before them.
 *
 * @category Render
 */
export type ElementConfig = {
  /** Tag name. */
  tagName?: string;
  /** CSS class name(s) applied to the element. `null`, `undefined`, and booleans are skipped; strings and numbers are used as is; entries are split on whitespace. */
  className?: ReactiveProperty<ClassName | ClassName[]>;
  /** Alias of `className`; the two share one class list, so set only one of them. */
  classList?: ReactiveProperty<ClassName | ClassName[]>;
  /** Map of HTML attributes to set on the element. Values are converted to strings (`false` becomes `"false"`); `null` or `undefined` removes the attribute. Set boolean attributes such as `disabled` as element properties instead. */
  attributes?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Map of `data-*` attributes to set on the element. Keys are camelCase, as in `element.dataset` (`userId` sets `data-user-id`); a kebab-case key such as `user-id` throws a `SyntaxError`. `null` or `undefined` removes the entry. */
  dataset?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Map of inline CSS styles to apply. Keys are style property names in camelCase (`backgroundColor`) or kebab-case (`background-color`); `null` or `undefined` clears the property. A value with `!important` is ignored, as in `element.style`; use a class or `attributes.style` instead. */
  style?: ReactiveProperty<
    Record<string, ReactiveProperty<unknown>> & ThisType<HTMLElement>
  >;
  /** Child nodes or config objects rendered inside the element. `null`, `undefined`, and booleans are skipped; strings and numbers render as text nodes (`0` is a value). An existing `Node` is inserted as is, unless an equal child is already there: that child is kept instead, and the supplied node is left untouched. A `DocumentFragment` contributes its child nodes, which empties it, so a function must not return the same one again. The children of a `template` go into its `content`, which a `children` diff does not compare, like shadow content. A function may return a signal list as is (`() => state.items`): adding or removing items re-runs it, but a field of a config in the list needs a function of its own. */
  children?: ReactiveProperty<NodeConfig | NodeConfigList>;
  /** Shadow DOM mode for attaching a shadow root to the element. A `children` diff compares only the light DOM, so elements that differ only in shadow content are interchangeable; give them a distinguishing attribute. */
  shadowRootMode?: "open" | "closed";
  /** Style sheets adopted by the shadow root. */
  adoptedStyleSheets?: CSSStyleSheet[];
  /** Explicit namespace URI; when omitted, auto-detected for SVG and MathML, or inherited from the parent element or the {@link render} target. */
  namespaceURI?: string;
  /** Map of event names to handler functions. Includes native DOM events and
   * lifecycle events: `mounted`, `removed`, `updated`. */
  on?: Partial<ElementLifecycle> &
    Record<string, ElementFunction<[event: any]>>;
  /** A tag string, optionally with id and class selectors
   * (e.g., `"div#id1.cls1.cls2"`), HTML markup, or an existing element;
   * takes precedence over `tagName`. A string with a `<` or inner whitespace is
   * markup. In a selector, `.` and `#` always start a new class or id, so set a
   * class that contains one (`p-1.5`) with `className`. Markup yields its first element; markup
   * with no element (such as plain text or a comment) yields an empty `div`,
   * ignoring `tagName`. Markup is parsed as HTML, so an SVG child such as
   * `"<circle/>"` needs `tagName` instead, or an `<svg>` around it in the markup.
   * Render a given element only once:
   * rendering it again attaches its event listeners and bindings a second time. */
  use?: string | Element;
} & Record<string, ReactiveProperty<unknown>> &
  ThisType<HTMLElement>;

/**
 * Lifecycle event handlers for elements, triggered by {@link render}.
 *
 * @category Events
 */
export interface ElementLifecycle {
  /** Fired top-down (this element before its children), the same order as `removed`, when the element is appended to a parent — on both the initial mount and a re-mount. A re-mount also applies the static properties again, so `value: ""` clears what the user typed; bind such a property to a signal instead. Static `children` are kept, not built again. A function that the handler returns is called without arguments when the element is removed, after its `removed` handler; an async handler cannot return one. */
  mounted: ElementFunction<[event: CustomEvent]>;
  /** Fired top-down before cleanup when a `children` update removes the element from a parent; DOM removals such as `el.remove()` do not fire it, nor does removing an element that was inserted with DOM APIs into an already mounted parent (such as into a wrapper built with `document.createElement()` after the wrapper was inserted), which never received `mounted`. Always paired with `mounted`: nodes discarded by a reactive re-render are never inserted, so they are disposed internally without firing it, except on children that already received `mounted` in a `render()` call without a target. */
  removed: ElementFunction<[event: CustomEvent]>;
  /** Fired on the bound element after its property value changes; not fired when a re-run resolves to the same value, for the first applied value, or for a change from a cleared (`null` or `undefined`) binding. For `className`, the values are the applied class names; for `children`, the child nodes in the DOM. */
  updated: ElementFunction<
    [
      event: CustomEvent<{
        /** The name of the changed property. */
        property: string;
        /** The property value before the change. */
        oldValue: unknown;
        /** The property value after the change. */
        newValue: unknown;
      }>,
    ]
  >;
}

/** Checks whether a value is a plain object, including one with a null prototype. */
function isPlainObject(value: unknown): value is Record<string, any> {
  return (
    typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

/**
 * Dispatches a custom event on the target element.
 */
function dispatchEvent(
  target: EventTarget,
  event: keyof ElementLifecycle,
  detail?: unknown,
): void {
  target.dispatchEvent(new window.CustomEvent(event, { detail }));
}

/** How far a node is in its lifecycle; inlined by the build. */
const enum Phase {
  /** The node is not inserted, or received `removed`. */
  None,
  /** The node was inserted by a build in progress, which requests `mounted`. */
  Armed,
  /** A `mounted` cascade has yet to reach the node. */
  Pending,
  /** The node received `mounted`, and has yet to receive `removed`. */
  Mounted,
}

/** Neux state kept on a node, under the private {@link STATE} key. */
interface NodeState {
  /**
   * Releases the reactive bindings of an element built by `createNodes`, on
   * removal or when the node is discarded without being inserted; a later
   * mount rebuilds them.
   */
  dispose?: () => void;
  /** Rebuilds the bindings of a re-mounted element; runs before its `mounted` event. */
  remount?: () => void;
  /** The shadow root that Neux rendered into (`shadowRoot` hides a closed one), or the content of a `template`. */
  shadow?: DocumentFragment;
  /**
   * How far the node is in its lifecycle; unset while it is not inserted. Keeps
   * `mounted`/`removed` strictly paired: without it, rebuilding a re-mounted
   * element re-fires `mounted` for a child the re-patch already inserted, and
   * the re-patch diff re-fires `removed` for a child already detached with its
   * parent.
   */
  phase?: Phase;
}

/** Key of the {@link NodeState} on a node; it is collected with the node. */
const STATE: unique symbol = Symbol();

/** A node that may carry Neux state. */
type StatefulNode = Node & { [STATE]?: NodeState };

/** Returns the state of a node, creating it on first use. */
function stateOf(node: StatefulNode): NodeState {
  return node[STATE] ?? (node[STATE] = {});
}

/** Moves a node to `phase`, unless it is mounted already. */
function advance(node: Node, phase: Phase): void {
  const state = stateOf(node);
  if (state.phase !== Phase.Mounted) state.phase = phase;
}

/**
 * Returns the node that holds the children of a parent: the content of a
 * `template`, or the parent itself. The DOM has no link from the content back
 * to its template, so it gets a `host`, as a shadow root has.
 */
function holderOf<T>(parent: T): T | DocumentFragment {
  if (!(parent instanceof window.HTMLTemplateElement)) return parent;
  stateOf(parent).shadow = parent.content;
  return Object.assign(parent.content, { host: parent });
}

/**
 * Nesting depth of the synchronous builds in progress: {@link render} calls,
 * `children` updates, and re-mount rebuilds. A `mounted` request is only *armed*; the
 * whole build flushes top-down once the outermost build finishes, so the event
 * order matches the documented contract (parent before children) instead of
 * the build order (children before parent).
 */
let depth = 0;
/** Nodes armed since the last {@link flushMounts}. */
let armed: Node[] = [];

/** Requests `mounted` for a node inserted by the build in progress. */
function arm(node: Node): void {
  advance(node, Phase.Armed);
  armed.push(node);
}

/**
 * Lists the child nodes of a node in tree order: those of its shadow root
 * (attached by Neux or by the element itself), then its light DOM children.
 */
function childNodesOf(node: Node): Node[] {
  const root =
    (node as StatefulNode)[STATE]?.shadow ?? (node as Element).shadowRoot;
  return [...(root?.childNodes ?? []), ...node.childNodes];
}

/**
 * Releases the bindings of a node taken out of the DOM and, in tree order,
 * those of its child nodes. A mounted node fires `removed` first. The cascade
 * passes through nodes that Neux did not build, such as a supplied wrapper
 * element, so the Neux elements inside them are released too. An element that
 * was built but never inserted by Neux is left alone, unless `discard` is set.
 *
 * A node still waiting for its `mounted`, like a fresh one that the diff did
 * not keep, is discarded with all its child nodes: none of them receives
 * `mounted` any more, and only those that already did fire `removed`.
 */
function release(node: StatefulNode, discard?: boolean): void {
  const state = node[STATE];
  const phase = state?.phase;
  if (!discard && !phase && state?.dispose) return;
  if (phase) state.phase = Phase.None;
  if (phase === Phase.Mounted) dispatchEvent(node, "removed");
  else if (phase) discard = true;
  state?.dispose?.();
  for (const child of childNodesOf(node)) release(child, discard);
}

/** Runs `fn` as a build: `mounted` requests armed inside it fire once the outermost build ends. */
function build<T>(context: object | void, fn: () => T): T {
  depth++;
  try {
    return inPass(fn);
  } finally {
    // An effect getter may call `render()`. The setter of a throwaway effect keeps
    // it from subscribing to what the handlers read, or missing what they write.
    if (!--depth) effect.call(context, () => {}, flushMounts)();
  }
}

/**
 * Fires `mounted` on a pending node and then, in tree order, on each of its
 * child nodes (shadow-root children included) — a top-down cascade. Text nodes
 * are reached too, so none stays armed after a re-mount rebuilds its children.
 * Reused or already-mounted descendants are skipped, and a `mounted` handler
 * that mutates the child list is respected because the children are
 * snapshotted after the node's own event is dispatched (so children a handler
 * rebuilds are still reached, in order).
 */
function fireMount(node: Node): void {
  const state = stateOf(node);
  if (state.phase !== Phase.Pending) return;
  state.phase = Phase.Mounted;
  // The rebuild may create fresh children. Their `mounted` is only armed: the
  // cascade below reaches them after this element's own handlers have run.
  depth++;
  try {
    state.remount?.();
  } catch (e) {
    // The node is already inserted, and the nodes after it still need mounting.
    report(e);
  }
  depth--;
  dispatchEvent(node, "mounted");
  const children = childNodesOf(node);
  // The node's own handler may have removed it; its children are never mounted then.
  const isLive = state.phase === Phase.Mounted;
  for (const child of children) {
    if (isLive) advance(child, Phase.Pending);
    else release(child, true);
  }
  children.forEach(fireMount);
}

/**
 * Fires the armed `mounted` requests once the outermost build ends, top-down,
 * in document order. Nodes the diff dropped were already disarmed by
 * {@link release}, preserving the `mounted`/`removed` pairing.
 */
function flushMounts(): void {
  const phaseOf = (node: StatefulNode) => node[STATE]?.phase;
  // Armed order is children first, as a node is built before its parent. A
  // node below another armed, unmounted node is reached by that ancestor's
  // cascade, so only the roots fire, in build order (document order).
  const nodes = armed.filter((node) => phaseOf(node) === Phase.Armed);
  const roots = nodes.filter((node) => {
    let p: Node | null = node;
    // Only a fragment leads to its host; `<a>` and `<area>` have a string `host`.
    while (
      (p = p.parentNode ?? (p.nodeType === 11 ? (p as ShadowRoot).host : null))
    ) {
      if (phaseOf(p) === Phase.Mounted) break;
      if (phaseOf(p) === Phase.Armed) return false;
    }
    return true;
  });
  armed = [];
  for (const node of nodes) advance(node, Phase.Pending);
  roots.forEach(fireMount);
  // A node that a handler took out with DOM APIs was not reached.
  for (const node of nodes) advance(node, Phase.None);
  // A re-mount arms the nodes it rebuilds, which the cascade reached, and those
  // that its bindings rendered elsewhere, which it did not.
  if (armed.length) flushMounts();
}

/**
 * Replaces the classes of an element. `null`, `undefined`, and booleans are
 * skipped; entries are split on whitespace. Returns the applied class names
 * without duplicates.
 */
function updateClassList(el: Element, classList: ClassName[]): string[] {
  const names = new Set(
    classList.flatMap((c) =>
      c == null || typeof c === "boolean" ? [] : String(c).split(/\s+/),
    ),
  );
  names.delete("");
  const list = [...names];
  // An empty `class` would make the diff replace the element, as a fresh one has none.
  if (list.length) el.setAttribute("class", list.join(" "));
  else el.removeAttribute("class");
  return list;
}

/**
 * Returns `prev` when it holds the same items as `next`, so an unchanged list
 * (the child nodes, or the class names) fires no `updated`.
 */
function keepSame(prev: any, next: unknown[]): unknown[] {
  return prev?.length === next.length &&
    next.every((item, i) => item === prev[i])
    ? prev
    : next;
}

/**
 * Copies a config or map. The proxy of a signal binds the functions it returns
 * to itself, but their `this` is the element, so they are taken from its
 * object. Other values are still read through the proxy, so nested objects stay
 * reactive.
 */
function unbind(map: Record<string, any>): Record<string, any> {
  const copy = { ...map };
  for (const key in copy) {
    if (typeof copy[key] === "function") copy[key] = unwrap(map)[key];
  }
  return copy;
}

/**
 * Copies the list or map that a binding of `root` returned. Called in the
 * tracked getter, so a signal returned as is (`children: () => state.items`)
 * subscribes the binding to its items; the setter's reads are not tracked. A
 * child config is not copied: its fields are bound with functions of their own.
 */
function readCollection(root: string, value: unknown): unknown {
  const isChildren = root === "children";
  if (Array.isArray(value)) return value.flat(isChildren ? Infinity : 0);
  return !isChildren && isPlainObject(value) ? unbind(value) : value;
}

/**
 * Creates an element from a tag string with optional id and class selectors,
 * parses one from HTML markup, or returns a given element as is. Registered
 * custom elements are constructed directly.
 */
function createElement(use: unknown, ns?: string | null): Element {
  const { document, customElements } = window;
  if (use instanceof window.Element) return use;

  // Surrounding whitespace is not part of a tag or markup.
  let source = typeof use === "string" ? use.trim() : "";
  if (/[<\s]/.test(source)) {
    // A template accepts any element, such as `<tr>`.
    const template = document.createElement("template");
    template.innerHTML = source;
    const el = document.importNode(template.content, true).firstElementChild;
    if (el) {
      el.remove();
      return el;
    }
    source = "";
  }

  const tagName = /^[^.#]+/.exec(source)?.[0] ?? "div";
  const CustomElement = customElements?.get(tagName);
  // Resolve namespace: explicit > auto-detect from tag. XHTML is default.
  const resolvedNs =
    (ns !== XHTML_NS && ns) || NS_BY_TAG[tagName.toLowerCase()];
  const el = CustomElement
    ? new CustomElement()
    : resolvedNs
      ? document.createElementNS(resolvedNs, tagName)
      : document.createElement(tagName);
  for (const [, mark, name] of source.matchAll(/([.#])([^.#]+)/g)) {
    if (mark === "#") el.id = name;
    else el.classList.add(name);
  }
  return el;
}

/** Returns the namespace that children of an element inherit. */
function childNamespace(el: Element): string | null {
  // Children of `foreignObject` are HTML again.
  return el.localName === "foreignObject" ? XHTML_NS : el.namespaceURI;
}

/** What is known about a config key, or a key of its map, once it was applied. */
interface Applied {
  /** Disposer of the binding of the key, if it has one. */
  stop?: () => void;
  /** The value that `updated` reports as the old one. */
  value?: unknown;
  /** Keys applied by a map (`attributes`, `style`, `dataset`), so keys it drops are cleared. */
  keys?: string[];
  /** Value of a property from before the first write, restored once when it is cleared. */
  original?: unknown;
  /** Whether the write added the attribute, which is removed again on clear. */
  reflected?: boolean;
}

/**
 * Creates the DOM nodes of a configuration value; an array yields those of its
 * items, and a value that renders nothing yields none. Each element built with
 * bindings is pushed to `created`, so the caller can release the ones it
 * discards; a supplied `Node` is not, as it may be live elsewhere.
 */
function createNodes(
  context: object | void,
  config: unknown,
  ns: string | null,
  created: Node[],
): Node[] {
  const { document, Node } = window;

  if (Array.isArray(config))
    return config.flatMap((item) => createNodes(context, item, ns, created));
  // A fragment empties into its parent, so its children are diffed and mounted.
  if (config instanceof Node)
    return config.nodeType === 11 ? [...config.childNodes] : [config];
  if (typeof config === "string" || typeof config === "number")
    return [document.createTextNode(String(config))];
  if (!isPlainObject(config)) return [];

  const {
    use,
    tagName = "div",
    namespaceURI = ns,
    shadowRootMode,
    adoptedStyleSheets,
    on,
    ...rest
  } = unbind(config);

  const el = createElement(use || tagName, namespaceURI);
  ns = childNamespace(el);

  // The keys applied so far by property path (e.g. `"style.color"`), parents first.
  const applied = new Map<string, Applied>();

  const state = stateOf(el);
  created.push(el);

  // The node that holds the `children`.
  let target: Node = holderOf(el);
  if (shadowRootMode) {
    const root = el.attachShadow({ mode: shadowRootMode });
    target = state.shadow = root;
    if (adoptedStyleSheets) root.adoptedStyleSheets = adoptedStyleSheets;
  }

  if (on) {
    const handlers = unbind(on);
    for (const ev in handlers) {
      if (typeof handlers[ev] !== "function") continue;
      const handler = handlers[ev].bind(el);
      el.addEventListener(
        ev,
        ev === "mounted"
          ? (e) => {
              const stop = handler(e);
              if (typeof stop !== "function") return;
              // The handler may have removed the element itself, so `removed` already fired.
              if (state.phase !== Phase.Mounted) stop();
              else el.addEventListener("removed", () => stop(), { once: true });
            }
          : handler,
      );
    }
  }

  // Runs after the user's `removed` listeners, or silently for a node that is
  // discarded without being inserted.
  state.dispose = () => {
    for (const { stop } of applied.values()) stop?.();
    // The node may be inserted again later (e.g. a reused instance toggled in
    // and out of a child list), and would be inert without its bindings. They
    // are rebuilt before the user's `mounted` listeners run, so those see the
    // current state.
    state.remount = () => {
      // Static children are kept as they are now: building them again would repeat
      // the listeners of a `use` element, find a fragment already emptied, and
      // drop what was rendered into the element since.
      if (rest.children != null && typeof rest.children !== "function")
        rest.children = [...target.childNodes];
      patchNode(rest);
    };
  };

  // Re-runs the live bindings, optionally only those with the given property
  // paths. Re-running keeps their creation order, which replacing them would
  // break once signals trigger updates. A removed element holds no live
  // bindings, so it ignores the event.
  el.addEventListener("refresh", (e) => {
    // A bubbling event of a descendant is not a request to this element.
    if (e.target !== el) return;
    const keys = (e as CustomEvent).detail;
    // Listed first, as a map that re-runs replaces the bindings of its keys.
    const stops = [...applied].map(([key, { stop }]) => [key, stop] as const);
    // The plain data that getters read may have changed within this pass.
    PASS.id++;
    for (const [key, stop] of stops) {
      if (!keys || [keys].flat().includes(key)) (stop as any)?.[RUN]();
    }
  });

  const patchNode = (
    params: Record<string, unknown>,
    path: string[] = [],
  ): void => {
    const keys = Object.keys(params);
    // An element's `value` and `selectedIndex` go last: a `select` needs its
    // options first, and an input its `type` and limits, or the value is lost or
    // clamped. `multiple` goes first, or the options keep only one selection.
    if (!path.length) keys.sort((a, b) => orderOf(a) - orderOf(b));

    for (const key of keys) {
      const subpath = [...path, key];
      const pathKey = subpath.join(".");
      const [root, prop] = subpath;
      const getter = params[key];
      const isChildren = root === "children";
      const isClass = root === "className" || root === "classList";
      const isMap =
        root === "attributes" || root === "style" || root === "dataset";
      const last = getOrCreate(applied, pathKey, (): Applied => ({}));

      const setter = (value: any) => {
        const { style, dataset } = el as HTMLElement;
        let newValue: unknown;
        // Nothing is applied yet, so there is nothing to clear: the element
        // keeps the classes and child nodes it already has.
        if (value == null && !("value" in last) && (isChildren || isClass))
          return;
        if (isChildren) {
          // Fresh descendants arm their `mounted`; the build fires them top-down
          // at the outermost boundary instead of during creation (before their parent).
          build(context, () => {
            const created: Node[] = [];
            const added: Node[] = [];
            const removed: Node[] = [];
            try {
              const nodes = createNodes(context, value, ns, created);
              // The DOM may reject a node after others were placed, so from here
              // on there is something to clear.
              last.value ??= undefined;
              syncDOM(target, nodes, added, removed);
            } finally {
              // The DOM may reject a node midway (one that contains the target),
              // after others were removed or inserted.
              for (const node of removed) release(node);
              for (const node of added) {
                if (node.parentNode === target) arm(node);
              }
              // syncDOM may keep an old node and drop a fresh one (structural
              // match), and a binding that throws aborts the build. A node that
              // never entered the DOM must not fire `removed`; release its
              // bindings silently. Supplied nodes may be live elsewhere and are
              // left alone.
              for (const node of created) {
                if (node.parentNode !== target) release(node, true);
              }
            }
          });
          newValue = keepSame(last.value, [...target.childNodes]);
        } else if (isClass) {
          newValue = keepSame(last.value, updateClassList(el, [value].flat()));
        } else if (isMap) {
          if (!prop) {
            // Keys dropped since the last run are cleared, so a non-object value
            // clears only what the map itself applied.
            const map = isPlainObject(value) ? unbind(value) : {};
            for (const k of last.keys ?? []) {
              if (!hasOwn(map, k)) patchNode({ [k]: undefined }, subpath);
            }
            last.keys = Object.keys(map);
            patchNode(map, subpath);
          } else if (root === "attributes" || (style && dataset)) {
            const str = value == null ? undefined : String(value);
            newValue = str;
            if (root === "attributes") {
              if (str === undefined) el.removeAttribute(prop);
              else el.setAttribute(prop, str);
            } else if (root === "dataset") {
              if (str === undefined) delete dataset[prop];
              else dataset[prop] = str;
            } else if (prop.includes("-")) {
              // Kebab-case and custom properties (`--myColor`, case-sensitive)
              // go through the CSS API; an empty value removes the property.
              style.setProperty(prop, str ?? "");
            } else {
              (style as any)[prop] = str ?? "";
            }
          }
          // Clearing the last style property, by key or by map, drops `style=""`.
          if (root === "style" && !style?.length) el.removeAttribute("style");
        } else {
          const props = el as any;
          const attr = ATTR_BY_PROP[key] ?? key.toLowerCase();
          const isWritten = "original" in last;
          if (value != null) {
            const hadAttr = isWritten || el.hasAttribute(attr);
            if (!isWritten) last.original = props[key];
            props[key] = newValue = value;
            // Checked after the write: an attribute that appears later is not ours.
            if (!hadAttr) last.reflected = el.hasAttribute(attr);
          } else if (isWritten) {
            // Own properties are deleted; accessors (e.g. `textContent`, or a
            // custom element's whose getter returned `undefined`) are reset.
            const { original, reflected } = last;
            delete last.original;
            delete last.reflected;
            // Removing the added attribute resets a native property. Writing the
            // original instead can throw (`maxLength` rejects its own default, -1)
            // or leave `title=""`, and the diff would then replace the element, as
            // a fresh one has no such attribute.
            if (reflected) el.removeAttribute(attr);
            if (!reflected || !Object.is(props[key], original)) {
              if (original === undefined && hasOwn(props, key))
                delete props[key];
              else props[key] = original;
              // A custom element may reflect the original too.
              if (reflected) el.removeAttribute(attr);
            }
          }
        }

        const oldValue = last.value;
        if (oldValue !== undefined && !Object.is(newValue, oldValue)) {
          dispatchEvent(el, "updated", {
            property: pathKey,
            oldValue,
            newValue,
          });
        }
        last.value = newValue;
      };

      last.stop?.();
      if (typeof getter === "function") {
        last.stop = effect.call(
          context,
          () => {
            const value = getter.call(el);
            return isChildren || isClass || isMap
              ? readCollection(root, value)
              : value;
          },
          setter,
        );
      } else if (path.length || getter != null) {
        // A nullish config key is not written, while a nullish map entry clears its key.
        setter(getter);
      }
    }
  };

  patchNode(rest);

  return [el];
}

/**
 * Checks whether two nodes are structurally equal, unless only the new one was
 * built by `createNodes`: the old one lacks its listeners and bindings.
 */
function isEqual(oldNode: StatefulNode, newNode: StatefulNode): boolean {
  return (
    oldNode === newNode ||
    ((!newNode[STATE]?.dispose || !!oldNode[STATE]?.dispose) &&
      oldNode.isEqualNode(newNode))
  );
}

/**
 * Returns a key that equal nodes share (the sorted parts of their markup, or
 * their type and text), so old candidates are found by lookup instead of by
 * comparing every pair. Sorting ignores the attribute order, which differs when
 * a binding adds an attribute late, and the content of a `template` is left
 * out, as `isEqualNode` ignores it. Unequal nodes may share a key, so candidates
 * are still compared.
 */
function keyOf(node: Node): string {
  // Only elements have `outerHTML`; markup never starts like a text key.
  return (
    (node as Element).outerHTML
      ?.replace(/<template[^]*<\/template>/, "")
      .split(/[\s>]/)
      .sort()
      .join(" ") ?? `${node.nodeType}:${node.nodeValue}`
  );
}

/**
 * Makes `newList` the children of `parent`. Each desired node that is already a
 * child is reused, and another one is replaced by an equal child that
 * the new list does not itself contain. Equal-looking siblings are
 * interchangeable, so a node that must stay distinct needs a distinguishing
 * attribute; `isEqualNode` ignores shadow roots, so shadow content does not
 * tell nodes apart.
 *
 * Collects the inserted nodes in `added` and the removed ones in `removed`,
 * which stay valid when the DOM rejects a node.
 */
function syncDOM(
  parent: Node & { moveBefore?: (node: Node, ref: Node | null) => void },
  newList: Node[],
  added: Node[],
  removed: Node[],
): void {
  const oldList: Node[] = [...parent.childNodes];
  const reused = new Set(newList);
  const isSame = (oldNode: Node, newNode: Node) =>
    oldNode === newNode ||
    (!reused.has(oldNode) &&
      newNode.parentNode !== parent &&
      isEqual(oldNode, newNode));

  // Nodes that match at either end keep their place, so one that is dropped or
  // added between them does not shift equal siblings, and most updates need no
  // lookup.
  let start = 0;
  let oldEnd = oldList.length;
  let newEnd = newList.length;
  while (
    start < oldEnd &&
    start < newEnd &&
    isSame(oldList[start], newList[start])
  )
    start++;
  while (
    start < oldEnd &&
    start < newEnd &&
    isSame(oldList[oldEnd - 1], newList[newEnd - 1])
  ) {
    oldEnd--;
    newEnd--;
  }

  const unused = new Set(oldList.slice(start, oldEnd));
  // Old nodes that the new list reuses are indexed by identity, the others by
  // key, in list order. Keys are serialized markup, so none are computed when
  // one side is empty, as on a first render or a clear.
  const index = new Map<Node | string, Node[]>();
  if (start < newEnd) {
    for (const node of unused)
      getOrCreate(index, reused.has(node) ? node : keyOf(node), () => []).push(
        node,
      );
  }
  const next = newList.map((newNode, i) => {
    if (i < start) return oldList[i];
    if (i >= newEnd) return oldList[i - newEnd + oldEnd];
    const candidates =
      (index.get(newNode) ?? (index.size && index.get(keyOf(newNode)))) || [];
    const at = candidates.findIndex((node) => isEqual(node, newNode));
    const node = at < 0 ? newNode : candidates.splice(at, 1)[0];
    if (!unused.delete(node)) added.push(node);
    return node;
  });

  for (const node of unused) removed.push(parent.removeChild(node));

  // Placed after the removals, so a kept node is not moved around one that goes.
  let prev: Node | undefined;
  for (const node of next) {
    const ref = prev ? prev.nextSibling : parent.firstChild;
    if (node !== ref) {
      // A move keeps the node's focus, animations, and the like where the browser
      // has `moveBefore`, which can reject a node that comes from elsewhere.
      if (parent.moveBefore && node.parentNode === parent)
        parent.moveBefore(node, ref);
      else parent.insertBefore(node, ref);
    }
    prev = node;
  }
}

/**
 * Creates DOM nodes from an array of configurations.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config An array of node configurations; nested arrays are flattened in order.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the results into. A `template` receives them in its `content`. Without a target, or when the selector matches nothing, nothing is appended and the roots do not receive `mounted`; their children do.
 * @returns The created DOM nodes, in order.
 */
export function render<T extends Node[] = Node[]>(
  this: object | void,
  config: NodeConfigList,
  target?: Element | DocumentFragment | string,
): T;

/**
 * Renders nothing for a `boolean`, `null`, or `undefined` configuration.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A `boolean`, `null`, or `undefined` value.
 * @param target Ignored.
 * @returns Always `null`.
 */
export function render(
  this: object | void,
  config: boolean | null | undefined,
  target?: Element | DocumentFragment | string,
): null;

/**
 * Creates a DOM node from a configuration value.
 *
 * Handles the following config types:
 * - `Node` — returned as is.
 * - `string` or `number` — becomes a text node.
 * - `Array` — becomes an array of rendered nodes (see the array overload).
 * - `boolean`, `null`, `undefined` — render nothing and return `null`.
 * - `object` — a plain object (or one with a null prototype) is parsed as an {@link ElementConfig} with reactive bindings via effects.
 * - anything else, such as a class instance, `Date`, function, or symbol — render nothing and return `null`; a `children` list skips it.
 *
 * Lifecycle events are dispatched by the render layer (see {@link ElementLifecycle}):
 * - `mounted` — fires top-down (this element before its children), the same order as `removed`, when the element is appended to a parent, on both the initial mount and a re-mount.
 * - `removed` — fires top-down when a `children` update removes the element from a parent. Always paired with `mounted`; nodes never inserted (e.g., replaced by an equal node during re-render) are destroyed silently, except for children that already received `mounted` in a `render()` call without a target.
 * - `updated` — fires when a specific property is updated to a different value; not for its first applied value, nor for a change from a cleared (`null` or `undefined`) binding. For `className`, the old and new values are arrays of the applied class names; for `children`, arrays of the child nodes in the DOM.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A node configuration — string, number, Node, or object.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the result into. A `template` receives it in its `content`. Without a target, or when the selector matches nothing, nothing is appended and the root does not receive `mounted`; its children do.
 * @returns The created DOM `Node`, appended to the target when one is given. At runtime a `boolean`, `null`, `undefined`, or unsupported config yields `null`; the type is `null` only when that is known statically (see the previous overload).
 *
 * @example
 * ```ts
 * const state = signal({ count: 0 });
 * const el = render({
 *   tagName: "button",
 *   className: () => state.count > 0 ? "active" : "",
 *   textContent: () => `Counter: ${state.count}`,
 *   on: { click: () => state.count++ },
 * }, document.body);
 * // el is `<button>Counter: 0</button>`
 * ```
 */
export function render<T extends Node = Node>(
  this: object | void,
  config: NodeConfig,
  target?: Element | DocumentFragment | string,
): T;

/**
 * Accepts any configuration. TypeScript sees only this overload through
 * `render.call(ctx, …)` and `render.bind(ctx)`, so the result is not typed there.
 *
 * @category Render
 *
 * @this {object} Reactive context for signal tracking; defaults to the global context when omitted.
 * @param config A node configuration, or an array of them.
 * @param target A parent element, `DocumentFragment`, or CSS selector string to append the result into.
 * @returns The created node, an array of nodes for an array, or `null` when nothing is rendered.
 */
export function render(
  this: object | void,
  config: NodeConfig | NodeConfigList,
  target?: Element | DocumentFragment | string,
): any;

export function render(
  this: object | void,
  config: NodeConfig | NodeConfigList,
  target?: Element | DocumentFragment | string,
): Node | Node[] | null {
  return build(this, () => {
    const { document, DocumentFragment, Element, ShadowRoot } = window;
    const parent = holderOf(
      typeof target === "string" ? document.querySelector(target) : target,
    );
    const ns = parent instanceof Element ? childNamespace(parent) : null;
    const created: Node[] = [];
    const appended: Node[] = [];
    try {
      const nodes = createNodes(this, config, ns, created);
      if (parent) {
        // A closed root is hidden from its host, so the lifecycle cascade needs it recorded.
        if (parent instanceof ShadowRoot) stateOf(parent.host).shadow = parent;
        for (const node of nodes) {
          const isNew = node.parentNode !== parent;
          parent.appendChild(node);
          if (isNew) appended.push(node);
        }
        // Arm the root(s); the build fires the whole tree top-down.
        nodes.forEach(arm);
      }
      if (Array.isArray(config)) return nodes;
      return config instanceof DocumentFragment ? config : (nodes[0] ?? null);
    } catch (e) {
      // The caller gets no nodes to remove, so the bindings built before a
      // throwing binding or a target that rejects a node must not stay live.
      for (const node of created) release(node, true);
      for (const node of appended) parent!.removeChild(node);
      throw e;
    }
  });
}
