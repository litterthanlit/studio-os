import { valuesAt } from "@/packages/instrument/src/control";
import { writeColor } from "@/packages/instrument/src/color";
import type { AdaptiveBuild } from "@/lib/cloud/adaptive/types";

// Display the same interpolation, gamut mapping and limits the app uses.
// The slider still sends its original normalized value for replay and undo.
export function adaptiveReadouts({ sheet, cells }: Pick<AdaptiveBuild, "sheet" | "cells">) {
  const sources = new Map(cells.map(cell => [cell.id, cell]));
  return (id: string, value: number) => {
    const control = sheet.controls.find(c => c.id === id);
    if (control?.parts.length === 1) {
      const part = control.parts[0];
      const mapped = valuesAt(control, value, sources, sheet.limits);
      if ("color" in part) {
        const color = typeof part.color === "string" ? mapped.get(part.color)
          : writeColor(part.color.map(key => Number(mapped.get(key))) as [number, number, number], "#000000");
        const hex = typeof color === "number" ? "#" + color.toString(16).padStart(6, "0") : color;
        if (hex) return { text: hex, swatch: hex };
      } else {
        const source = sources.get(part.cell);
        const current = mapped.get(part.cell);
        if (source && typeof current === "number") {
          if (source.unit) return { text: current + source.unit };
          if (Number(source.value) > 0 && current >= 0) {
            const ratio = Number((current / Number(source.value)).toPrecision(3));
            return { text: ratio + "×", description: ratio + " times the original value" };
          }
        }
      }
    }
    // A group of values may have no shared physical unit.
    const delta = Number((value * 100).toFixed(1));
    return { text: delta === 0 ? "Original" : (delta > 0 ? "+" : "") + delta + "%", description: delta + "% of control travel from original" };
  };
}
