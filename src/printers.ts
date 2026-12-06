// 3D printers and the limits a printed part should respect. Every number names its source.

export interface Printer {
  id: string;
  name: string;
  /** The size of the build volume along X, Y and Z, in mm. */
  bed: [number, number, number];
  note?: string;
}

/**
 * Bambu Lab printers. Build volumes are the printable_area and printable_height of the machine profiles that
 * ship with Bambu Studio (github.com/bambulab/BambuStudio, resources/profiles/BBL/machine, profile version
 * 02.09.00.89, read December 2026). The H2D prints the full width only with both nozzles in turn: each nozzle
 * alone reaches 325 mm of the 350 mm (extruder_printable_area of the same profile).
 */
export const PRINTERS: Printer[] = [
  { id: "p1s", name: "Bambu Lab P1S", bed: [256, 256, 250] },
  { id: "p1p", name: "Bambu Lab P1P", bed: [256, 256, 250] },
  { id: "x1c", name: "Bambu Lab X1 Carbon", bed: [256, 256, 250] },
  { id: "x1e", name: "Bambu Lab X1E", bed: [256, 256, 250] },
  { id: "p2s", name: "Bambu Lab P2S", bed: [256, 256, 256] },
  { id: "a1", name: "Bambu Lab A1", bed: [256, 256, 256] },
  { id: "a1mini", name: "Bambu Lab A1 mini", bed: [180, 180, 180] },
  { id: "h2s", name: "Bambu Lab H2S", bed: [340, 320, 340] },
  { id: "h2d", name: "Bambu Lab H2D", bed: [350, 320, 325], note: "One nozzle alone reaches 325 mm of the 350 mm width" },
  { id: "h2c", name: "Bambu Lab H2C", bed: [330, 320, 325] },
];

/**
 * Defaults of the checks.
 *   supportAngle  Bambu Studio adds support under a surface that leans less than this from the horizontal
 *                 (support_threshold_angle = 30 in resources/profiles/BBL/process/fdm_process_common.json).
 *   lineWidth     The width of one printed line with the 0.4 mm nozzle (outer_wall_line_width = 0.42, same file).
 *   minWall, minHole   The thinnest wall and the smallest hole that print reliably by fused deposition:
 *                 0.8 mm and 2 mm (Protolabs, "Design Rules for 3D Printing", row "Fused deposition modeling",
 *                 protolabs.com/media/viknghfd/pl_3dp_design_rules_en.pdf).
 *   holeClearance Added to the diameter of each hole made with the Hole tool. Zero leaves the holes as designed;
 *                 Bambu Studio has its own "X-Y hole compensation", which is also zero unless set
 *                 (xy_hole_compensation = 0 in fdm_process_common.json).
 */
export const PRINT_DEFAULTS = { supportAngle: 30, lineWidth: 0.42, minWall: 0.8, minHole: 2, holeClearance: 0 };
