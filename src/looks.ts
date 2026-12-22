// How a material is drawn in the quick render: a color, how metallic the surface is, how rough, and how clear.
// These are display choices made by eye for a typical machined or molded finish; none is a measured property.

import { MATERIAL_LIBRARY } from "./materials.ts";
import type { Finish } from "./model.ts";

export interface Look {
  color: number;
  metalness: number; // 0 for plastics, glass and ceramics; near 1 for metals
  roughness: number; // 0 mirror, 1 chalk
  opacity?: number; // below 1 for clear materials
  /** A machined metal: fine tool marks, and highlights that stretch across the marks. */
  marks?: boolean;
}

/** The surface finishes a part can be given, in the order of the menu. */
export const FINISHES: { id: Finish; label: string; note: string }[] = [
  { id: "machined", label: "Machined", note: "as cut: the plain look of the material" },
  { id: "polished", label: "Polished", note: "smooth and bright, with clear reflections" },
  { id: "matte", label: "Matte", note: "bead blasted: a metal stays a metal, with soft, broad highlights" },
  { id: "black", label: "Anodized", note: "an anodized coating, slightly satin: black unless a color is given" },
  { id: "painted", label: "Painted", note: "a coat of paint or powder: no metal shows, white unless a color is given" },
];

/** A part with no material: a neutral machined gray. */
export const PLAIN_LOOK: Look = { color: 0xc3cad3, metalness: 0.55, roughness: 0.42, marks: true };

const metal = (color: number, roughness = 0.38, metalness = 0.8): Look => ({ color, metalness, roughness });
const solid = (color: number, roughness = 0.55): Look => ({ color, metalness: 0, roughness });
const clear = (color: number, opacity = 0.38): Look => ({ color, metalness: 0, roughness: 0.06, opacity });

/** The look of each category of the material library. */
const BY_CATEGORY: Record<string, Look> = {
  "Aluminum": metal(0xc6cacf, 0.36),
  "Steel": metal(0x7f858c, 0.42),
  "Stainless steel": metal(0xb6babe, 0.26, 0.9),
  "Low-expansion alloys": metal(0x9c9d99, 0.38),
  "Titanium": metal(0x8f8c88, 0.45, 0.85),
  "Copper alloys": metal(0xc9a64f, 0.34),
  "Nickel and other metals": metal(0xa9a9a1, 0.35),
  "Glass and glass-ceramics": clear(0xdcecf1),
  "Ceramics": solid(0xf0ece2),
  "Plastics": solid(0xeeece6, 0.5),
  "3D printing": solid(0x5b6168, 0.7),
  "Composites and structural": solid(0x26282b, 0.38),
  "Elastomers": solid(0x1f2022, 0.85),
};

/** Looks that depart from the category, by a word of the material name. The first match holds. */
const BY_NAME: [RegExp, Look][] = [
  [/cast iron/i, metal(0x57595d, 0.7, 0.8)],
  [/\(cast\)/i, metal(0xb9bcc0, 0.6)],
  [/beryllium copper/i, metal(0xc98f58, 0.34)],
  [/copper/i, metal(0xc47a4e, 0.32)],
  [/brass/i, metal(0xc9a64f, 0.32)],
  [/bronze/i, metal(0xa97a45, 0.4)],
  [/beryllium/i, metal(0x8d9092, 0.5)],
  [/tungsten/i, metal(0x6e7074, 0.42)],
  [/molybdenum/i, metal(0x8a8d91, 0.4)],
  [/tantalum/i, metal(0x7b7f8a, 0.4)],
  [/^lead/i, metal(0x62666c, 0.6, 0.8)],
  [/^zinc$/i, metal(0xa9adb0, 0.5)],
  [/zerodur|clearceram/i, clear(0xe2c98a, 0.5)],
  [/^silicon$/i, metal(0x5a6068, 0.2, 0.8)],
  [/germanium/i, metal(0x74777b, 0.2, 0.8)],
  [/zinc selenide/i, clear(0xe0b040, 0.6)],
  [/silicon carbide/i, { color: 0x3a3d41, metalness: 0.3, roughness: 0.4 }],
  [/silicon nitride/i, solid(0x4a4744, 0.5)],
  [/aluminum nitride/i, solid(0xb9b3a4, 0.55)],
  [/zirconia/i, solid(0xf5f3ee, 0.3)],
  [/acrylic|polycarbonate/i, clear(0xe8eff2, 0.35)],
  [/clear/i, clear(0xe8eff2, 0.5)],
  [/nylon 6/i, solid(0xe9e3d0, 0.55)],
  [/peek/i, solid(0xb9a383, 0.5)],
  [/ultem/i, solid(0xc08a35, 0.4)],
  [/kapton/i, clear(0xc77f1e, 0.8)],
  [/pvc/i, solid(0x6f7479, 0.5)],
  [/g10|fr4/i, solid(0x9fae6a, 0.5)],
  [/petg|pc blend|tpu/i, solid(0x2c2e31, 0.7)],
  [/abs|asa|nylon 12/i, solid(0xe8e4d6, 0.8)],
  [/gfrp/i, solid(0x9aa09a, 0.6)],
  [/granite/i, solid(0x2b2d30, 0.3)],
  [/silicone/i, solid(0xd9d9d4, 0.8)],
];

/** Families a material outside the library is matched to by name (a custom "Aluminum 6101" is drawn as aluminum). */
const FAMILY: [RegExp, string][] = [
  [/alumin/i, "Aluminum"],
  [/stainless/i, "Stainless steel"],
  [/steel|iron/i, "Steel"],
  [/invar|kovar/i, "Low-expansion alloys"],
  [/titanium|ti-6/i, "Titanium"],
  [/nickel|inconel|monel/i, "Nickel and other metals"],
  [/glass|silica/i, "Glass and glass-ceramics"],
  [/ceramic|alumina/i, "Ceramics"],
  [/rubber|viton|buna|epdm|neoprene/i, "Elastomers"],
  [/cfrp|carbon fiber/i, "Composites and structural"],
  [/plastic|acetal|delrin|ptfe|hdpe|uhmw|polypropylene|pet\b/i, "Plastics"],
];

const CATEGORY_OF = new Map<string, string>();
for (const c of MATERIAL_LIBRARY) for (const m of c.materials) CATEGORY_OF.set(m.name, c.category);

/** A color made darker: each of red, green and blue times k. */
const shade = (color: number, k: number): number => (Math.round(((color >> 16) & 255) * k) << 16) | (Math.round(((color >> 8) & 255) * k) << 8) | Math.round((color & 255) * k);

/** A look with a surface finish applied. */
export function finished(look: Look, finish: Finish | undefined): Look {
  const isMetal = look.metalness > 0.5;
  switch (finish) {
    case "polished":
      return { ...look, roughness: Math.max(0.04, look.roughness * 0.25), metalness: isMetal ? Math.min(1, look.metalness + 0.15) : look.metalness };
    case "matte":
      // A bead-blasted metal is still a metal: fully metallic, a little darker, with the reflections blurred into broad soft
      // highlights. A matte plastic or ceramic only loses its gloss.
      return isMetal ? { ...look, color: shade(look.color, 0.76), metalness: 1, roughness: Math.max(look.roughness, 0.6) } : { ...look, roughness: Math.max(look.roughness, 0.85) };
    case "black":
      return { color: 0x1d1e21, metalness: isMetal ? 0.3 : 0, roughness: 0.55 };
    case "painted":
      return { color: 0xeeeeea, metalness: 0, roughness: 0.45 };
    default:
      // As machined: a metal shows the marks of the cutter.
      return isMetal ? { ...look, marks: true } : look;
  }
}

/** What a part is, for the colors and looks of an instrument: made here, bought hardware, or another bought part. */
export type PartKind = "made" | "hardware" | "purchased";

/**
 * The colors of the working view by kind (the Colors menu, By kind): aluminum for the parts made here, stainless for
 * hardware, black anodized for the parts bought. A few close shades of each, so that neighbors still part.
 */
export const KIND_COLORS: Record<PartKind, string[]> = {
  made: ["#c8ccd1", "#b8bdc3", "#d3d6da"],
  hardware: ["#aba79f", "#9d998f"],
  purchased: ["#4b4f55", "#3e4247", "#5b5f65"],
};

/** The Clay look: every part one warm light gray, matte, to show form (the working view and the Render view). */
export const CLAY_COLOR = "#cfccc6";
export const CLAY_LOOK: Look = { color: 0x8a8680, metalness: 0, roughness: 0.7 }; // darker in the render, where the studio light is bright

/**
 * The look in the Render view of a part with no material and no finish: a guess by kind, as an instrument is
 * made. Parts made here are bead-blasted aluminum, hardware is stainless, bought parts are black anodized.
 */
export function guessedLook(kind: PartKind): Look {
  if (kind === "hardware") return lookOf("Stainless 304", "matte");
  if (kind === "purchased") return lookOf("Aluminum 6061-T6", "black");
  return lookOf("Aluminum 6061-T6", "matte");
}

/**
 * The look of a material, by name, with an optional finish and an optional color ("#rrggbb") that takes the place of
 * the color of the material or the finish. A part with no material, or with one that matches nothing, is drawn plain.
 */
export function lookOf(material: string | undefined | null, finish?: Finish, color?: string): Look {
  const look = finished(baseLook(material), finish);
  const c = color && /^#[0-9a-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : null;
  return c === null ? look : { ...look, color: c };
}

function baseLook(material: string | undefined | null): Look {
  if (!material) return PLAIN_LOOK;
  for (const [re, look] of BY_NAME) if (re.test(material)) return look;
  const category = CATEGORY_OF.get(material) ?? FAMILY.find(([re]) => re.test(material))?.[1];
  return (category && BY_CATEGORY[category]) || PLAIN_LOOK;
}
