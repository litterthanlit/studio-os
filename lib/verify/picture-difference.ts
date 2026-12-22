export type Pixels = Pick<ImageData, "width" | "height" | "data">;
export type Area = { x: number; y: number; width: number; height: number };
export type Difference = { sentence: string; areas: Area[] };

/** Small enough to separate neighbouring controls, large enough to join the letters of a word. */
const CELL = 16;
/** Up to this much change in a colour channel is hard to see. */
const FAINT = 12;
/** More marks than this no longer help anyone look. */
const MAX_AREAS = 6;

const COUNTS = ["One", "Two", "Three", "Four", "Five", "Six"];
const PLACES = [
  ["in the top left", "at the top", "in the top right"],
  ["on the left", "in the middle", "on the right"],
  ["in the bottom left", "at the bottom", "in the bottom right"],
];

function place(area: Area, width: number, height: number): string {
  const third = (position: number, size: number) => Math.min(2, Math.floor((position / size) * 3));
  return PLACES[third(area.y + area.height / 2, height)]![third(area.x + area.width / 2, width)]!;
}

/** Joins changed cells that touch, or that have one unchanged cell between them. */
function groupCells(cells: Uint8Array, columns: number, rows: number, width: number, height: number): Area[] {
  const areas: Area[] = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start]) continue;
    cells[start] = 0;
    const queue = [start];
    let [left, top, right, bottom] = [columns, rows, 0, 0];
    for (let cell = queue.pop(); cell !== undefined; cell = queue.pop()) {
      const column = cell % columns;
      const row = Math.floor(cell / columns);
      [left, top] = [Math.min(left, column), Math.min(top, row)];
      [right, bottom] = [Math.max(right, column), Math.max(bottom, row)];
      for (let y = Math.max(0, row - 2); y <= Math.min(rows - 1, row + 2); y++) {
        for (let x = Math.max(0, column - 2); x <= Math.min(columns - 1, column + 2); x++) {
          const near = y * columns + x;
          if (!cells[near]) continue;
          cells[near] = 0;
          queue.push(near);
        }
      }
    }
    const x = left * CELL;
    const y = top * CELL;
    areas.push({ x, y, width: Math.min(width, (right + 1) * CELL) - x, height: Math.min(height, (bottom + 1) * CELL) - y });
  }
  return areas;
}

/**
 * Says in one sentence how the built screen differs from the approved one, and where to look.
 * It never decides anything. Only an identical picture is called a match.
 */
export function describeDifference(target: Pixels, built: Pixels): Difference | null {
  const { width, height } = target;
  if (built.width !== width || built.height !== height) return null;
  const columns = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const faint = new Uint8Array(columns * rows);
  const clear = new Uint8Array(columns * rows);
  const [a, b] = [target.data, built.data];
  let changed = 0;
  let visible = 0;
  for (let i = 0; i < a.length; i += 4) {
    const most = Math.max(
      Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!), Math.abs(a[i + 3]! - b[i + 3]!),
    );
    if (!most) continue;
    changed++;
    const pixel = i / 4;
    const cell = Math.floor(Math.floor(pixel / width) / CELL) * columns + Math.floor((pixel % width) / CELL);
    faint[cell] = 1;
    if (most > FAINT) {
      visible++;
      clear[cell] = 1;
    }
  }
  if (!changed) return { sentence: "It matches your pick exactly.", areas: [] };

  const areas = groupCells(visible ? clear : faint, columns, rows, width, height);
  const covered = areas.reduce((sum, area) => sum + area.width * area.height, 0) / (width * height);
  const spread = areas.length > MAX_AREAS || covered > 0.5;
  if (!visible) {
    return {
      sentence: spread || areas.length > 1
        ? "Some colors are very slightly different."
        : `One area has a very slightly different color, ${place(areas[0]!, width, height)}.`,
      areas: spread ? [] : areas,
    };
  }
  if (spread) {
    const share = visible / (width * height);
    return {
      sentence: share >= 0.3 ? "Much of the screen looks different."
        : share >= 0.03 ? "Many areas look different."
          : "There are small differences across the screen.",
      areas: [],
    };
  }
  return {
    sentence: areas.length === 1
      ? `One area looks different, ${place(areas[0]!, width, height)}.`
      : `${COUNTS[areas.length - 1]} areas look different.`,
    areas,
  };
}
