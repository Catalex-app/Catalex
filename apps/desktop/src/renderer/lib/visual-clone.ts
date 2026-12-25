let cloneIdSequence = 0;

/**
 * Strip live DOM identities from a cloned visual snapshot while re-scoping
 * internal `<svg>` definition IDs (`<mask>`, `<filter>`, `<clipPath>`,
 * gradients, etc.) so `url(#...)` and `href="#..."` references keep rendering
 * during exit animations without colliding with live elements.
 */
export function scrubVisualCloneIds(
  root: Element,
  extraAttributes: readonly string[] = [],
) {
  const svgInternalNodes = new Set<Element>();
  const svgs = root.matches("svg")
    ? [root, ...root.querySelectorAll("svg")]
    : Array.from(root.querySelectorAll("svg"));

  for (const svg of svgs) {
    const idMap = new Map<string, string>();
    const prefix = `visual-clone-${++cloneIdSequence}-`;

    for (const node of svg.querySelectorAll("[id]")) {
      if (svgInternalNodes.has(node)) continue;
      const oldId = node.getAttribute("id");
      if (!oldId) continue;
      const newId = `${prefix}${oldId}`;
      idMap.set(oldId, newId);
      node.setAttribute("id", newId);
      svgInternalNodes.add(node);
    }

    if (idMap.size === 0) continue;

    for (const node of [svg, ...svg.querySelectorAll("*")]) {
      for (const attr of Array.from(node.attributes)) {
        const value = attr.value;
        if (!value.includes("#")) continue;
        if (
          (attr.name === "href" || attr.name === "xlink:href") &&
          value.startsWith("#")
        ) {
          const mapped = idMap.get(value.slice(1));
          if (mapped) node.setAttribute(attr.name, `#${mapped}`);
          continue;
        }
        const replaced = value.replace(
          /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/gi,
          (match, quote: string, id: string) => {
            const mapped = idMap.get(id);
            return mapped ? `url(${quote}#${mapped}${quote})` : match;
          },
        );
        if (replaced !== value) node.setAttribute(attr.name, replaced);
      }
    }
  }

  for (const node of [root, ...root.querySelectorAll("*")]) {
    if (!svgInternalNodes.has(node)) node.removeAttribute("id");
    for (const attr of extraAttributes) node.removeAttribute(attr);
  }
}
