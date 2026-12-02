import { newId } from "./ids";
import type { Document, Layer, LayerRole } from "./types";

export const emptyDocument = (id: string): Document => ({ id, version: 0, sprite: null });

/** A layer object with sensible defaults (for layer.add commands). */
export function makeLayer(name: string, role: LayerRole = "other", over: Partial<Layer> = {}): Layer {
  const kind = over.kind ?? (role === "reference" ? "reference" : "raster");
  return {
    id: newId("lyr"),
    name,
    role,
    kind,
    visible: true,
    locked: false,
    alphaLock: false,
    opacity: role === "reference" || role === "sketch" ? 0.5 : 1,
    blend: "normal",
    clipToBelow: false,
    exportable: !(role === "reference" || role === "sketch"),
    ...over,
  };
}
