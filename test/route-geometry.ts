export interface RoutePath { id: string; d: string; kind: string; to?: string; scope?: string }
export interface Segment { id: string; x1: number; y1: number; x2: number; y2: number }

// Read the actual SVG paths, including every straight run of each branch.
export function segments(paths: RoutePath[]): Segment[] {
  return paths.flatMap(path => {
    const tokens = path.d.match(/[MHV]|-?\d+(?:\.\d+)?/g) ?? [];
    const result: Segment[] = [];
    let x = 0, y = 0;
    for (let i = 0; i < tokens.length;) {
      const command = tokens[i++];
      if (command === "M") { x = Number(tokens[i++]); y = Number(tokens[i++]); continue; }
      if (command !== "H" && command !== "V") throw new Error(`Unsupported route geometry ${path.d}`);
      const next = Number(tokens[i++]);
      const x2 = command === "H" ? next : x, y2 = command === "V" ? next : y;
      if (x !== x2 || y !== y2) result.push({ id: path.id, x1: x, y1: y, x2, y2 });
      x = x2; y = y2;
    }
    return result;
  });
}

export function overlaps(lines: Segment[]) {
  const found: { a: Segment; b: Segment }[] = [];
  for (const [i, a] of lines.entries()) for (const b of lines.slice(i + 1)) {
    const vertical = a.x1 === a.x2 && b.x1 === b.x2 && a.x1 === b.x1;
    const horizontal = a.y1 === a.y2 && b.y1 === b.y2 && a.y1 === b.y1;
    const interval = (a1: number, a2: number, b1: number, b2: number) => Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2)) > 0.01;
    if ((vertical && interval(a.y1, a.y2, b.y1, b.y2)) || (horizontal && interval(a.x1, a.x2, b.x1, b.x2))) found.push({ a, b });
  }
  return found;
}
