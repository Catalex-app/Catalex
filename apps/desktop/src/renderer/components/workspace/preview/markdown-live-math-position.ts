/** Map a visual fraction of the formula to the nearest TeX token boundary. */
export function markdownMathClickOffset(
  source: string,
  x: number,
  y: number,
  rows: { index: number; count: number } | undefined = undefined,
  display = false,
) {
  const opening = /^[ \t]*(\$+)/.exec(source);
  const newline = source.indexOf("\n");
  const from = display
    ? newline < 0
      ? source.length
      : newline + 1
    : (opening?.[0].length ?? 0);
  const closing = display
    ? /(?<=\n) {0,3}(\$+)[ \t]*$/.exec(source)
    : /\$+\s*$/.exec(source);
  const to =
    closing &&
    closing.index >= from &&
    (!display || closing[1].length >= (opening?.[1].length ?? 2))
      ? closing.index
      : source.length;
  const body = source.slice(from, to);
  const lines = [...body.matchAll(/\S[^\n]*\S|\S/g)];
  const visibleLines = lines.filter(
    ([line]) => !/^\\(?:begin|end)\{[^}]+\}(?:\s*\{[^}]*\})*$/.test(line),
  );
  const candidates = visibleLines.length ? visibleLines : lines;
  const line =
    candidates[
      rows?.count === candidates.length
        ? rows.index
        : Math.min(Math.floor(y * candidates.length), candidates.length - 1)
    ];
  if (!line) return from;

  const target = x * line[0].length;
  let closest = 0;
  for (const token of line[0].matchAll(/\\(?:[a-zA-Z]+|[^\n])|\S/gu)) {
    for (const boundary of [token.index, token.index + token[0].length]) {
      if (Math.abs(boundary - target) < Math.abs(closest - target))
        closest = boundary;
    }
  }
  return from + line.index + closest;
}
