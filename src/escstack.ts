// One Esc for the whole program: each panel, tool or mode that Esc can close is a layer, and Esc closes the layer
// opened last. A layer names a test of whether it is open and a way to close it (or to step back one level within it,
// as the Measure tool drops its picks before it closes). The order of opening comes from watching the tests: after
// each click, key and command, a layer found open for the first time is stamped as the newest. Modules need not
// report their panels opening, so a panel opened by any route (button, key, menu, the palette, Claude) takes its place.

export interface EscLayer {
  id: string;
  open: () => boolean;
  close: () => void;
  /**
   * Layers this one opens beneath: a selection made while one of them is open (a shape just placed by the Shapes
   * panel) is dropped after the panel closes, not before.
   */
  under?: string[];
}

const layers: EscLayer[] = [];
const stamps = new Map<string, number>();
let seq = 0;

/** Adds a layer; a layer added again under the same id replaces the old one. */
export function escLayer(layer: EscLayer): void {
  const i = layers.findIndex((l) => l.id === layer.id);
  if (i >= 0) layers[i] = layer;
  else layers.push(layer);
}

/** Stamps the layers that have opened since the last look and forgets the closed ones. */
export function escSync(): void {
  for (const l of layers) {
    let on = false;
    try {
      on = l.open();
    } catch {
      on = false;
    }
    if (!on) stamps.delete(l.id);
    else if (!stamps.has(l.id)) {
      const above = (l.under ?? []).map((id) => stamps.get(id)).filter((n): n is number => n !== undefined);
      stamps.set(l.id, above.length ? Math.min(...above) - 1 / (2 + seq++) : ++seq);
    }
  }
}

/** The open layers, the newest first. */
export function escOrder(): string[] {
  escSync();
  return [...stamps].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Closes the newest open layer, or steps it back. False if no layer is open. */
export function escape(): boolean {
  const top = escOrder()[0];
  if (!top) return false;
  layers.find((l) => l.id === top)!.close();
  escSync();
  return true;
}

/** Watches for layers opening: after each click and key, and twice a second for openings by other routes. */
export function watchEsc(): void {
  const later = () => setTimeout(escSync, 0);
  for (const t of ["pointerup", "click", "keydown", "change"]) window.addEventListener(t, later, true);
  setInterval(escSync, 500);
}
