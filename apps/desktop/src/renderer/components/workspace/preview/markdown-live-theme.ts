import { EditorView } from "@codemirror/view";
import {
  contextMenuContentClassName,
  contextMenuItemClassName,
} from "@/components/ui/context-menu";
import css from "./markdown-live-editor.css?inline";

const typography = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "color",
  "text-align",
  "text-transform",
];
const headingProperties = [
  ...typography,
  "padding-top",
  "padding-bottom",
  "padding-left",
  "padding-right",
  "border-bottom",
  "border-top",
  "background-color",
  "border-radius",
];

function measureMathPreviewSurface(app: Document) {
  const window = app.defaultView;
  if (!window) return "";
  const surface = app.createElement("div");
  surface.className = contextMenuContentClassName;
  surface.dataset.slot = "context-menu-content";
  surface.inert = true;
  surface.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;animation:none;transition:none";
  const item = app.createElement("div");
  item.className = contextMenuItemClassName;
  item.dataset.slot = "context-menu-item";
  item.dataset.variant = "default";
  surface.append(item);
  app.body.append(surface);

  // Resolve the app's theme and texture before crossing the iframe boundary.
  const menuStyle = window.getComputedStyle(surface);
  const itemStyle = window.getComputedStyle(item);
  const declarations = [
    "background-color",
    "background-image",
    "background-size",
    "backdrop-filter",
    "border",
    "border-radius",
    "box-shadow",
    "color",
  ].map((property) => `${property}:${menuStyle.getPropertyValue(property)}`);
  for (const side of ["top", "right", "bottom", "left"]) {
    const property = `padding-${side}`;
    const padding =
      parseFloat(menuStyle.getPropertyValue(property)) +
      parseFloat(itemStyle.getPropertyValue(property));
    declarations.push(`${property}:${padding}px`);
  }
  surface.remove();
  return `#write .markdown-live-editor .md-live-math-preview{${declarations.join(";")}}`;
}

export function applyMarkdownLiveTheme(frame: Document) {
  const root = frame.getElementById("write");
  const window = frame.defaultView;
  if (!root || !window) return;
  let style = frame.querySelector<HTMLStyleElement>(
    "#catalex-markdown-live-style",
  );
  if (!style) {
    style = frame.createElement("style");
    style.id = "catalex-markdown-live-style";
    frame.head.append(style);
  }
  const rules: string[] = [css];
  const sample = frame.createElement("template");
  // Direct children match Typora rules such as #write > h1.
  sample.innerHTML = `<p>Paragraph</p><h1>Heading</h1><h2>Heading</h2>
    <h3>Heading</h3><h4>Heading</h4><h5>Heading</h5><h6>Heading</h6>
    <blockquote><p>Quote</p></blockquote><pre><code>Code</code></pre>
    <ul><li>List</li><li>List</li></ul><hr>`;
  const elements = Array.from(sample.content.children) as HTMLElement[];
  for (const element of elements) {
    element.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none";
  }
  root.append(...elements);
  const measure = (selector: string) => {
    for (const element of elements) {
      const match = element.matches(selector)
        ? element
        : element.querySelector(selector);
      if (match) return window.getComputedStyle(match);
    }
    throw new Error(`Markdown theme sample does not contain ${selector}`);
  };
  const rule = (
    selector: string,
    properties: string[],
    style: CSSStyleDeclaration,
  ) => {
    const declarations = properties.map(
      (name) => `${name}:${style.getPropertyValue(name)}`,
    );
    rules.push(`.markdown-live-editor ${selector}{${declarations.join(";")}}`);
  };
  const app = window.frameElement?.ownerDocument;
  if (app) rules.push(measureMathPreviewSurface(app));
  const p = measure("p");
  rule(".cm-scroller", typography, p);
  const code = measure("pre code");
  const sourceSize = Math.min(
    16,
    Math.max(12, parseFloat(code.fontSize) || 14),
  );
  const canvas = window.getComputedStyle(frame.body).backgroundColor;
  rules.push(
    `.markdown-live-editor{--md-live-math-canvas:${canvas};--md-live-source-font:${code.fontFamily};--md-live-source-size:${sourceSize}px;--md-live-source-line-height:${sourceSize * 1.5}px;--md-live-edit-theme-color:${p.color};--md-live-source-color:color-mix(in srgb,${p.color} 76%,transparent)}`,
  );
  // Explicit blank source lines supply the vertical separation of most blocks.
  const gap = Math.max(8, parseFloat(p.marginBottom) || 16);
  rules.push(`.markdown-live-editor{--md-live-gap:${gap}px}`);
  for (let level = 1; level <= 6; level++) {
    const heading = measure(`h${level}`);
    rule(`.cm-line.md-live-h${level}`, headingProperties, heading);
    rules.push(
      `.markdown-live-editor .md-live-h${level}{--md-live-heading-gap:${Math.max(0, (parseFloat(heading.marginTop) || 0) - gap)}px}`,
    );
  }
  const quote = measure("blockquote");
  rule(
    ":is(.cm-line, .md-live-block-widget).md-live-quote",
    [
      ...typography,
      "border-left",
      "border-right",
      "margin-left",
      "margin-right",
      "padding-left",
      "padding-right",
      "background-color",
      "border-radius",
    ],
    quote,
  );
  rules.push(
    `.markdown-live-editor .md-live-quote{
      --md-live-quote-start:${quote.paddingLeft};
      --md-live-quote-end:${quote.paddingRight};
      --md-live-quote-background:${quote.backgroundColor};
      --md-live-quote-border-left:${quote.borderLeft};
      --md-live-quote-border-right:${quote.borderRight};
    }`,
  );
  const pre = measure("pre");
  rule(
    ".cm-line.md-live-code",
    [...typography, "padding-left", "padding-right"],
    pre,
  );
  rule(".cm-line.md-live-code", ["font-family", "font-size"], code);
  const codeBackground =
    pre.backgroundColor === "rgba(0, 0, 0, 0)"
      ? `color-mix(in srgb, ${p.color} 7%, transparent)`
      : pre.backgroundColor;
  rules.push(
    `.markdown-live-editor .cm-line.md-live-code{background-color:var(--md-live-edit-tint,${codeBackground});color:var(--md-live-edit-source,${code.color})}`,
  );
  rule(".md-live-code-start", ["padding-top"], pre);
  rule(".md-live-code-end", ["padding-bottom"], pre);
  const list = measure("ul");
  const item = measure("li + li");
  rules.push(
    `.markdown-live-editor{--md-live-list-indent:${list.paddingLeft};--md-live-item-gap:${item.marginTop}}`,
  );
  for (const element of elements) element.remove();
  const measuredCss = rules.join("\n");
  if (style.textContent !== measuredCss) style.textContent = measuredCss;
  const editor = root.querySelector<HTMLElement>(
    ".markdown-live-editor .cm-editor",
  );
  if (editor) EditorView.findFromDOM(editor)?.requestMeasure();
}
