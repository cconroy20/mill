// Material library: nominal room-temperature properties, grouped by category.
// Every entry names the source of its numbers. Only the density enters the mass;
// the modulus, the expansion coefficient and the magnetism are shown for reference.
// The modulus, Poisson's ratio, the expansion coefficient and the thermal conductivity are the
// first values of the fields of an analysis (feui.ts). The conductivity is left out where the
// sources found disagree widely or give no single value (a range, a value along fibers).
// Elastomer densities marked unfilled are for the base polymer; compounded sheet is heavier.
// The magnetism of carbon steel, cast iron, aluminum, titanium, copper alloys without iron, the
// pure metals and the nonmetals follows from the family and carries no source. For the stainless
// steels, the low-expansion and nickel alloys, aluminum bronze, the heavy alloy and granite, the
// source names the datasheet for the magnetism (a permeability, a Curie temperature or a statement).

/** The pull of a hand magnet at room temperature: "yes" for a ferromagnetic material, "slightly" for a weak pull, "no" for none. */
export type Magnetism = "yes" | "slightly" | "no";

/** The magnetism in words, for a label. */
export const MAGNETISM_LABEL: Record<Magnetism, string> = { yes: "Magnetic", slightly: "Slightly magnetic", no: "Nonmagnetic" };

/** Which materials the material menus list: all, the magnetic ones (slightly magnetic included) or the nonmagnetic ones. */
export type MagnetFilter = "all" | "magnetic" | "nonmagnetic";

/** True if a material is listed under a filter of the material menus. */
export function passesMagnetFilter(m: MaterialEntry, f: MagnetFilter): boolean {
  return f === "all" || (f === "nonmagnetic") === (m.magnetic === "no");
}

export interface MaterialEntry {
  name: string;
  density: number; // g/cm^3
  modulus?: number; // Young's modulus, GPa
  modulusNote?: string; // the direction the modulus holds for, where the material is not isotropic
  poisson?: number; // Poisson's ratio, where the source gives one; otherwise the analysis takes a value for the category
  cte?: number; // linear thermal expansion near 20 C, 1e-6 per K
  conductivity?: number; // thermal conductivity near 20 C, W/(m K)
  thermalSource?: string; // where the conductivity, and an expansion coefficient added with it, come from
  magnetic: Magnetism;
  magneticNote?: string; // a condition on the magnetism, shown after the label ("when annealed, slightly magnetic after cold work")
  menu?: string; // a shorter name for the material menus, where the name is too wide for them; the name stays the key
  source: string; // where the numbers come from (short citation or URL)
}

export interface MaterialCategory {
  category: string;
  materials: MaterialEntry[];
}

export const MATERIAL_LIBRARY: MaterialCategory[] = [
  {
    category: "Aluminum",
    materials: [
      { name: "Aluminum 6061-T6", density: 2.7, modulus: 68.9, cte: 23.6, conductivity: 167, magnetic: "no", source: "Aluminum Association typical values as listed in the MatWeb datasheet Aluminum 6061-T6 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-6061-T6-6061-T651.pdf; AA typical at 77 F" },
      { name: "Aluminum 7075-T6", density: 2.81, modulus: 71.7, cte: 23.6, conductivity: 130, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 7075-T6 (copy at quickparts.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, quickparts.com/wp-content/uploads/2024/05/Aluminum-7075.pdf; AA typical at 77 F" },
      { name: "Aluminum 2024-T3", density: 2.78, modulus: 73.1, cte: 23.2, conductivity: 121, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 2024-T3 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-2024-T3.pdf; AA typical at 77 F" },
      { name: "Aluminum 5052-H32", density: 2.68, modulus: 70.3, cte: 23.8, conductivity: 138, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 5052-H32 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-5052-H32.pdf; AA typical at 77 F" },
      { name: "Aluminum 5083-H116", density: 2.66, modulus: 71, cte: 23.8, conductivity: 117, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 5083-H116 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-5083-H116-5083-H321.pdf; 812 BTU-in/hr-ft2-F" },
      { name: "Aluminum 6063-T5", density: 2.7, modulus: 68.9, cte: 23.4, conductivity: 209, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 6063-T5 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-6063-T5.pdf; AA typical at 77 F" },
      { name: "Aluminum 6082-T6", density: 2.7, modulus: 70, cte: 24, conductivity: 180, magnetic: "no", source: "Smiths Metal, 6082 datasheet (smithmetal.com); typical, temper not stated", thermalSource: "Smiths Metal 6082 datasheet, smithmetal.com/pdf/aluminium/6xxx/6082.pdf; Temper and temperature not stated" },
      { name: "Aluminum 2219-T87", density: 2.84, modulus: 73.1, cte: 22.3, conductivity: 121, magnetic: "no", source: "Aluminum Association typical values, MatWeb datasheet Aluminum 2219-T87 (copy at aerospacemetals.com); CTE is the 68-212 F mean", thermalSource: "MatWeb datasheet copy, aerospacemetals.com/wp-content/uploads/2023/06/Aluminum-2219-T87.pdf; AA typical at 77 F" },
      { name: "Aluminum A356-T6 (cast)", density: 2.68, modulus: 72.4, cte: 21.5, conductivity: 152, magnetic: "no", source: "Xometry, A356 datasheet (xometry.asia); CTE is 20-100 C; distributor", thermalSource: "Xometry A356 datasheet, xometry.asia/wp-content/uploads/2025/07/1774070994-A356-Datasheet.pdf; Sheet gives a range 149-155 W/(m.K) for T6 temper" },
    ],
  },
  {
    category: "Steel",
    materials: [
      { name: "Steel A36", density: 7.85, modulus: 200, magnetic: "yes", source: "AZoM, ASTM A36 Mild/Low Carbon Steel (azom.com article 6117); typical; distributor" },
      { name: "Steel 1018", density: 7.87, modulus: 200, cte: 12.0, conductivity: 51.9, magnetic: "yes", source: "MatWeb datasheet AISI 1018 Steel, cold drawn (copy at quickparts.com)", thermalSource: "Abrams Industries 1018/A36 sheet (files.abrams-industries.com/steel/en_us/1018-A36.pdf); conductivity also in MatWeb copy quickparts.com/wp-content/uploads/2024/05/Steel-1018.pdf and AZoM ArticleID=9138; Conductivity 51.9 at 68 F (50.8 at 212 F)" },
      { name: "Steel 1045", density: 7.87, modulus: 200, cte: 12.5, conductivity: 44.9, magnetic: "yes", source: "AZoM, AISI 1045 Medium Carbon Steel (azom.com article 6130); typical; distributor", thermalSource: "Abrams Industries 1045 page, us.abrams-industries.com/steel/tool-steel/1045; Conductivity 44.9 W/m.K (346 BTU/h-ft-F) at 68 F" },
      { name: "Steel 12L14", density: 7.87, cte: 11.5, magnetic: "yes", source: "Compraco, AISI 12L14 properties page (compraco.com.br); CTE at 20 C; distributor" },
      { name: "Steel 4140", density: 7.85, modulus: 205, cte: 12.2, magnetic: "yes", source: "MatWeb datasheet AISI 4140 Steel, normalized (copy at quickparts.com); CTE is 0-100 C, modulus typical for steel" },
      { name: "Steel 4340", density: 7.85, modulus: 200, cte: 12.3, conductivity: 44.5, magnetic: "yes", source: "MatWeb datasheet AISI 4340 Steel, normalized (copy at quickparts.com); CTE at 20 C", thermalSource: "MatWeb datasheet copy, quickparts.com/wp-content/uploads/2024/05/Steel-4340.pdf; 44.5 W/m-K (309 BTU-in/hr-ft2-F) labeled 'Typical steel'" },
      { name: "Steel 1095 spring", density: 7.86, modulus: 207, magnetic: "yes", source: "K-Mac Metals, 1095 Carbon Steel data (kmac-distribution.com); converted from lb/in3 and Msi; distributor" },
      { name: "Tool steel A2", density: 7.86, modulus: 207, magnetic: "yes", source: "Hudson Tool Steel, A2 technical data (hudsontoolsteel.com); distributor" },
      { name: "Tool steel D2", density: 7.7, modulus: 193, cte: 11.0, conductivity: 17.1, magnetic: "yes", source: "Smiths Metal, D2 product datasheet (smithmetal.com); values at 20 C; distributor", thermalSource: "Smiths Metal D2 datasheet, smithmetal.com/pdf/tool-steel/d2.pdf; Conductivity 40.9e-3 cal/(cm.s.C) at 20 C converted x 418.4 = 17.1 W/m.K (rises to 21.1 at 200 C, 23.1 at 400 C)" },
      { name: "Tool steel O1", density: 7.83, modulus: 214, cte: 10.8, magnetic: "yes", source: "Carpenter Technology, O1 data sheet; converted from lb/in3, ksi and 100-500 F mean CTE" },
      { name: "Cast iron, gray (A48 Class 30)", menu: "Gray iron (A48 Class 30)", density: 7.15, cte: 10.5, magnetic: "yes", source: "Penticton Foundry, Gray Iron ASTM A48 Class 30 data sheet; CTE is 68-212 F mean" },
      { name: "Cast iron, ductile (65-45-12)", menu: "Ductile iron (65-45-12)", density: 7.06, modulus: 165, cte: 11.5, magnetic: "yes", source: "Dura-Bar, 65-45-12 ductile iron product sheet; converted from lb/in3, 24e6 psi midpoint, 70-212 F CTE" },
    ],
  },
  {
    category: "Stainless steel",
    materials: [
      { name: "Stainless 304", density: 8.03, modulus: 200, cte: 16.6, conductivity: 16.3, magnetic: "no", magneticNote: "when annealed, slightly magnetic after cold work", source: "United Performance Metals, 304 Stainless Steel datasheet (upmet.com); CTE 20-100 C; magnetism from ATI, 302/304/304L/305 technical data sheet: permeability 1.005 annealed, 1.163 after 30% cold work", thermalSource: "United Performance Metals 304 datasheet PDF, https://www.upmet.com/sites/default/files/datasheets/304-304l.pdf; 16.3 W/m-K at 100 C (21.4 at 500 C)" },
      { name: "Stainless 316", density: 8.0, modulus: 193, cte: 16.0, conductivity: 16.3, magnetic: "no", magneticNote: "when annealed, slightly magnetic after cold work", source: "MatWeb datasheet AISI Type 316 annealed bar (copy at aerospacemetals.com); CTE 0-100 C; magnetism from Allegheny Ludlum, Types 316/316L/317/317L data sheet: permeability below 1.02 annealed, higher after cold work", thermalSource: "MatWeb copy at aerospacemetals.com, https://www.aerospacemetals.com/wp-content/uploads/2023/07/AISI-Type-316-Stainless-Steel-annealed-bar.pdf; at 100 C" },
      { name: "Stainless 316L", density: 8.0, modulus: 193, cte: 16.5, conductivity: 14, magnetic: "no", magneticNote: "when annealed, slightly magnetic after cold work", source: "MatWeb datasheet AISI Type 316L annealed bar (copy at aerospacemetals.com); magnetism from Allegheny Ludlum, Types 316/316L/317/317L data sheet: permeability below 1.02 annealed, higher after cold work", thermalSource: "Alleima Sanmac 316/316L bar, https://www.alleima.com/technical-center/material-datasheets/bar-and-hollow-bar/bar/sanmac-316316l/; conductivity at 20 C (15 at 100 C)" },
      { name: "Stainless 303", density: 8.0, modulus: 193, cte: 17.2, conductivity: 16.2, magnetic: "no", magneticNote: "when annealed, slightly magnetic after cold work", source: "MatWeb datasheet AISI Type 303 annealed bar (copy at aerospacemetals.com); CTE 0-100 C; magnetism from Swiss Steel, 303 UGIMA data sheet: nonmagnetic annealed, permeability rises with cold work", thermalSource: "MatWeb copy at aerospacemetals.com, https://www.aerospacemetals.com/wp-content/uploads/2023/07/AISI-Type-303-Stainless-Steel-annealed-bar-tested-at-RT.pdf; at 100 C (21.5 at 500 C)" },
      { name: "Stainless 410", density: 7.8, modulus: 200, cte: 9.9, conductivity: 24.9, magnetic: "yes", source: "MatWeb datasheet AISI Type 410 tempered 540 C (copy at aerospacemetals.com); CTE 0-100 C; magnetism from North American Stainless, Type 410 data sheet", thermalSource: "AZoM Grade 410 (UNS S41000), https://www.azom.com/article.aspx?ArticleID=970; at 100 C, annealed ASTM A276 bar (28.7 at 500 C)" },
      { name: "Stainless 416", density: 7.8, modulus: 200, cte: 9.9, conductivity: 24.9, magnetic: "yes", source: "AZoM, Stainless Steel Grade 416 (azom.com article 971); CTE 0-100 C; distributor; magnetism from North American Stainless, Type 416 data sheet", thermalSource: "AZoM Grade 416, https://www.azom.com/article.aspx?ArticleID=971; at 100 C, annealed" },
      { name: "Stainless 420", density: 7.69, modulus: 200, cte: 10.3, conductivity: 25.0, magnetic: "yes", source: "Carpenter Technology, Type 420 data sheet; converted from ksi and 32-212 F CTE; magnetism from Combined Metals of Chicago, 420 data sheet", thermalSource: "Carpenter CarTech 420 data sheet, https://carpentertechnology.com/hubfs/7407324/Material%20Saftey%20Data%20Sheets/420.pdf; 173.0 BTU-in/hr/ft2/F at 212 F (100 C) converted at 0.144228 = 24.95" },
      { name: "Stainless 440C", density: 7.62, modulus: 200, cte: 10.1, conductivity: 24.2, magnetic: "yes", source: "Carpenter Technology, 440C data sheet; converted from ksi and 32-212 F CTE; magnetism from Carpenter Technology, 440C alloy card", thermalSource: "Carpenter 440C data sheet, https://carpentertechnology.com/hubfs/7407324/Material%20Saftey%20Data%20Sheets/440C.pdf; 168.0 BTU-in/hr/ft2/F at 212 F (100 C) converted at 0.144228 = 24.23" },
      { name: "Stainless 17-4 PH (H900)", density: 7.8, modulus: 196, cte: 10.8, conductivity: 17.8, magnetic: "yes", source: "Carpenter Technology, Custom 630 (17-4) data sheet, condition H900; modulus from ATI 17-4 data sheet; CTE 21-93 C; magnetism from ATI, 17-4 technical data sheet", thermalSource: "ATI 17-4 technical data sheet v2, https://www.atimaterials.com/Products/Documents/datasheets/stainless-specialty-steel/precipitationhardening/ati_17-4_tds_en_v2.pdf; 21-100 C" },
      { name: "Stainless 15-5 PH (H900)", density: 7.8, modulus: 190, cte: 10.8, conductivity: 17.9, magnetic: "yes", source: "Carpenter Technology, 15Cr-5Ni data sheet, condition H900; modulus converted from ksi; CTE 21-93 C; magnetism from Carpenter Technology, Magnetic Properties of Stainless Steels (martensitic and most PH grades ferromagnetic)", thermalSource: "Carpenter 15Cr-5Ni data sheet, https://carpentertechnology.com/hubfs/20231212--CT_15Cr-5Ni_Datasheet_F.pdf; H900 at 300 F (149 C): 124.0 BTU-in/hr/ft2/F converted = 17.88 (19.5 at 260 C)" },
      { name: "Nitronic 60", density: 7.62, modulus: 180, cte: 15.8, magnetic: "no", magneticNote: "even after cold work", source: "Austral Wright Metals, Nitronic 60 technical data (australwright.com.au); annealed; CTE 24-93 C; distributor; magnetism from High Performance Alloys, Nitronic 60 data bulletin: permeability 1.003 annealed, 1.010 after 75% cold drawing; distributor" },
      { name: "A286", density: 7.92, modulus: 201, cte: 16.5, conductivity: 15.1, magnetic: "no", source: "Allegheny Ludlum, A-286 technical data blue sheet; solution treated; CTE 21-93 C; magnetism from United Performance Metals, A286 data sheet: permeability 1.007-1.010", thermalSource: "Allegheny Ludlum Altemp A286 blue sheet copy, https://aerospacemetals.com/wp-content/uploads/2023/07/Allegheny-Ludlum-Altemp®-A286-Iron-Base-Superalloy-UNS-S66286.pdf; at 150 C only (105 BTU-in/hr-ft2-F)" },
    ],
  },
  {
    category: "Low-expansion alloys",
    materials: [
      { name: "Invar 36", density: 8.05, modulus: 141, cte: 1.3, conductivity: 10.5, magnetic: "yes", source: "High Temp Metals, Invar 36 data (hightempmetals.com); CTE is the typical 20-93 C mean; distributor; Curie temperature 279 C", thermalSource: "High Temp Metals Invar 36, https://hightempmetals.com/techdata/hitempInvar36data.php; 72.6 BTU-in/ft2/hr/F" },
      { name: "Super Invar 32-5", density: 8.15, modulus: 145, cte: 0.63, conductivity: 10.0, magnetic: "yes", source: "High Temp Metals, Super Invar data (hightempmetals.com); CTE -55 to 95 C; modulus converted from Msi; distributor; magnetic", thermalSource: "Alfa Chemistry Super Invar 32-5, https://alloys.alfa-chemistry.com/super-invar-32-5.html; 0.10 W/cm-C at 20 C" },
      { name: "Kovar", density: 8.36, modulus: 138, cte: 5.9, conductivity: 17.3, magnetic: "yes", source: "High Temp Metals, Kovar data (hightempmetals.com); annealed; CTE 25-100 C; distributor; Curie temperature 435 C", thermalSource: "High Temp Metals Kovar, https://hightempmetals.com/techdata/hitempKovardata.php; 120 BTU-in/ft2/hr/F (17.3 W/m-K as printed), annealed" },
      { name: "Alloy 42", density: 8.12, modulus: 148, cte: 4.4, conductivity: 10.5, magnetic: "yes", source: "NeoNickel, Alloy 42 page (neonickel.com); typical, CTE from a 4.0-4.7 range at 30-300 C; distributor; Curie temperature 380 C", thermalSource: "Ulbrich Alloy 42 wire datasheet, https://www.ulbrich.com/uploads/data-sheets/Alloy-42-Wire-Nitronic-42-Wire-UNS-N94100-Wire.pdf; 72.8 BTU-in/hr-ft2-F at 20 C" },
    ],
  },
  {
    category: "Titanium",
    materials: [
      { name: "Titanium Grade 2 (CP)", density: 4.51, modulus: 103, cte: 8.6, conductivity: 22, magnetic: "no", source: "Alleima, Ti Grade 2 datasheet; CTE from Rolled Alloys Ti Grade 2 data sheet, 68-212 F, converted", thermalSource: "Alleima Ti Grade 2 datasheet, https://alleima.com/contentassets/a495aa0b17a443d395a07671faa5fc30/datasheet-alleima-ti-grade-2-en-v2024-01-11-1032-version-1.pdf/download; stated as 22 W/m-C (12.7 BTU) at room temperature, citing TIMET 21.8 and BPVC 22-19.9 (RT-200 C)" },
      { name: "Ti-6Al-4V (Grade 5)", density: 4.42, modulus: 114, cte: 9.5, conductivity: 6.6, magnetic: "no", source: "TIMET, TIMETAL 6-4 datasheet (density at 22 C; modulus midpoint of 107-122 GPa); CTE from Rolled Alloys 6AL4V data sheet, 70-200 F, converted", thermalSource: "TIMET TIMETAL 6-4 datasheet, https://www.timet.com/documents/datasheets/alpha-and-beta-alloys/timetal-6-4.pdf; 3.8 Btu/hr-ft-F = 6.6 W/m-K at 20 C" },
      { name: "Ti-6Al-4V ELI (Grade 23)", density: 4.47, cte: 9.0, conductivity: 6.6, magnetic: "no", source: "ATI, ATI 6-4 ELI technical data sheet", thermalSource: "UPMET Ti-6Al-4V ELI datasheet, https://www.upmet.com/sites/default/files/datasheets/ti-6al-4v-eli.pdf; 6.6 W/m-K at 20 C" },
    ],
  },
  {
    category: "Copper alloys",
    materials: [
      { name: "Copper C110", density: 8.91, modulus: 117, cte: 16.9, conductivity: 391, magnetic: "no", source: "National Bronze, C11000 data sheet (CDA-derived); converted from lb/in3, ksi and 68-212 F CTE; distributor", thermalSource: "National Bronze C11000 data sheet, https://www.nationalbronze.com/pdfs/C11000.pdf; 226 Btu*ft/(h*ft2*F) at 68 F x 1.730735 = 391 W/(m*K) (equivalent to 2712 BTU-in/(h ft2 F) x 0.144228)" },
      { name: "Brass 360", density: 8.5, modulus: 97, cte: 20.5, conductivity: 116, magnetic: "no", source: "NBM Metals, C36000 data sheet (CDA-derived); converted from ksi and 68-212 F CTE; distributor", thermalSource: "NBM Metals C36000 data sheet, https://cdn.shopify.com/s/files/1/0704/4335/files/NBM-Metals-C36000.pdf; 67 Btu/(sq ft*ft*hr*F) at 68 F x 1.730735 = 116 W/(m*K)" },
      { name: "Brass 260 (cartridge)", density: 8.53, modulus: 110, cte: 19.2, conductivity: 121.2, magnetic: "no", source: "Wieland Concast, C26000 data sheet (properties provided by CDA); CTE 20-300 C", thermalSource: "Wieland Concast Reference Guide (5th ed. 2025), https://www.concast.com/files/reference-guide-download.pdf, C26000 page (CDA properties); 70 Btu/(sq ft*ft*hr*F) at 68 F = 121.2 W/m at 20 C as printed" },
      { name: "Bronze 932 (bearing)", density: 8.91, modulus: 100, cte: 17.3, conductivity: 58.2, magnetic: "no", source: "Wieland Concast reference guide, C93200 page (properties provided by CDA); CTE 20-100 C", thermalSource: "Wieland Concast Reference Guide (5th ed. 2025), https://www.concast.com/files/reference-guide-download.pdf, C93200 page; also https://concast.com/c93200.php; 33.6 Btu/(sq ft*ft*hr*F) at 68 F = 58.2 W/m at 20 C as printed" },
      { name: "Bronze 954 (aluminum)", density: 7.45, modulus: 107, cte: 15.5, conductivity: 58.7, magnetic: "slightly", source: "Wieland Concast reference guide, C95400 page (properties provided by CDA); CTE 20-300 C; permeability 1.2-1.27", thermalSource: "Wieland Concast Reference Guide (5th ed. 2025), https://www.concast.com/files/reference-guide-download.pdf, C95400 page (CDA properties); 33.9 Btu/(sq ft*ft*hr*F) at 68 F = 58.7 W/m at 20 C as printed" },
      { name: "Bronze 510 (phosphor)", density: 8.86, modulus: 110, cte: 17.1, conductivity: 69.2, magnetic: "no", source: "Wieland Concast reference guide, C51000 page (properties provided by CDA); CTE 20-300 C", thermalSource: "Wieland Concast Reference Guide (5th ed. 2025), https://www.concast.com/files/reference-guide-download.pdf, C51000 page (CDA properties); 40 Btu/(sq ft*ft*hr*F) at 68 F = 69.2 W/m at 20 C as printed" },
      { name: "Beryllium copper C172", density: 8.36, modulus: 131, cte: 17.5, conductivity: 105, magnetic: "no", source: "Materion, Alloy 25 (C17200) rod and bar data sheet; age-hardened; CTE range not stated; permeability below 1.0006", thermalSource: "Materion Alloy 25 (C17200) rod and bar data sheet (copy hosted by voestalpine), https://voestalpine.com/specialtymetals/nam/app/uploads/sites/255/2024/07/Alloy-25-C17200-Rod-and-Bar-Data-Sheet.pdf; 105 W/(m*K) at 25 C (60 BTU/ft hr F), precipitation age hardened condition" },
    ],
  },
  {
    category: "Nickel and other metals",
    materials: [
      { name: "Inconel 625", density: 8.44, modulus: 207.5, cte: 12.8, conductivity: 9.8, magnetic: "no", source: "Special Metals, INCONEL alloy 625 technical bulletin; annealed; CTE 21-93 C; permeability 1.0006", thermalSource: "Special Metals INCONEL alloy 625 bulletin Table 3, https://www.specialmetals.com/documents/technical-bulletins/inconel/inconel-alloy-625.pdf; 9.8 W/(m*C) at 21 C (68 Btu*in/ft2*h*F at 70 F)" },
      { name: "Inconel 718", density: 8.22, modulus: 200, cte: 13.2, conductivity: 11.4, magnetic: "no", source: "Special Metals, INCONEL alloy 718 bulletin; annealed and aged; converted from lb/in3, ksi and 70-200 F CTE; permeability 1.0011 annealed and aged", thermalSource: "Special Metals INCONEL alloy 718 bulletin (SMC-045) Table 5, https://www.specialmetals.com/documents/technical-bulletins/inconel/inconel-alloy-718.pdf; 79 BTU*in/ft2*h*F at 70 F (annealed + aged" },
      { name: "Monel 400", density: 8.8, modulus: 179, cte: 14.2, conductivity: 22.0, magnetic: "slightly", magneticNote: "in some heats; Curie temperature 21–49 °C", source: "Special Metals, MONEL alloy 400 bulletin; modulus converted from ksi; CTE to 100 C; Curie temperature 21-49 C, some heats magnetic at room temperature", thermalSource: "Special Metals MONEL alloy 400 bulletin (SMC-053) Table 3, https://www.specialmetals.com/documents/technical-bulletins/monel-alloy-400.pdf; 22.0 W/(m*C) at 21 C (151 Btu-in/h/ft2/F at 70 F)" },
      { name: "Nickel 200", density: 8.89, modulus: 205, cte: 13.3, conductivity: 70.2, magnetic: "yes", source: "Special Metals, Nickel 200 and 201 bulletin; modulus at 26 C; CTE 21-100 C; Curie temperature 360 C", thermalSource: "Special Metals Nickel 200 and 201 bulletin Table 3, https://www.specialmetals.com/documents/technical-bulletins/nickel-200.pdf; 487 Btu*in/ft2*h*F at 70 F (annealed) x 0.144228 = 70.2 W/(m*K)" },
      { name: "Beryllium S-200F", density: 1.85, modulus: 290, cte: 11.3, conductivity: 216, magnetic: "no", source: "Materion, Beryllium Products data sheet DS-HPP-330, S200F; typical; CTE temperature not stated", thermalSource: "Materion Beryllium Products data sheet DS-HPP-330, https://hkvxni.files.cmp.optimizely.com/download/c3141b9ea04211ee9a7b2a5d2cb825d4; 125 Btu/(hr*ft*F) = 216 W/(m*K) as printed" },
      { name: "Tungsten", density: 19.25, modulus: 405, cte: 4.4, conductivity: 164, magnetic: "no", source: "Plansee, Tungsten material brochure HPM-070-TD-025; at 20 C", thermalSource: "Plansee tungsten page, https://www.plansee.com/en/werkstoffe/wolfram.html; At 20 C" },
      { name: "Tungsten heavy alloy (90W)", density: 17.0, modulus: 340, magnetic: "slightly", source: "Plansee, W-MMC brochure 09-2021, DENSIMET D170 (90 W); nominal density, typical modulus; weakly ferromagnetic" },
      { name: "Molybdenum", density: 10.22, cte: 5.2, conductivity: 142, magnetic: "no", source: "Plansee, Molybdenum material brochure HPM-070-TD-026; at 20 C", thermalSource: "Plansee molybdenum page, https://www.plansee.com/en/werkstoffe/molybdaen.html; At 20 C" },
      { name: "Tantalum", density: 16.65, modulus: 186, cte: 6.4, conductivity: 57.5, magnetic: "no", source: "Plansee tantalum page (density, CTE at 20 C); modulus from Wieland Duro tantalum datasheet", thermalSource: "Plansee tantalum page, https://www.plansee.com/en/werkstoffe/tantal.html; At 20 C" },
      { name: "Lead", density: 11.34, modulus: 16, cte: 29, conductivity: 35.3, magnetic: "no", source: "Goodfellow, Lead page (goodfellow.com); density at 20 C; supplier", thermalSource: "Goodfellow lead foil page, https://www.goodfellow.com/uk/lead-foil-1000164867; Both values stated for 0-100 C, not 20 C" },
      { name: "Zinc", density: 7.14, modulus: 108, cte: 31, conductivity: 116, magnetic: "no", source: "Goodfellow, Zinc page (goodfellow.com); density at 20 C, polycrystal modulus; supplier", thermalSource: "Goodfellow zinc disc page, https://www.goodfellow.com/uk/zinc-disc-group; Both values stated for 0-100 C, not 20 C" },
    ],
  },
  {
    category: "Glass and glass-ceramics",
    materials: [
      { name: "Fused silica (Corning 7980)", density: 2.201, modulus: 72.7, cte: 0.52, conductivity: 1.3, magnetic: "no", source: "Corning, HPFS 7980 standard grade data sheet; CTE 5-35 C", thermalSource: "Corning 7980 data sheet via UQG Optics, https://www.uqgoptics.com/wp-content/uploads/2019/03/Corning-7980.pdf; All values @ 25 C" },
      { name: "ULE (Corning 7972)", density: 2.21, modulus: 67.6, cte: 0.0, conductivity: 1.31, magnetic: "no", source: "Corning, ULE Code 7972 product sheet; nominal CTE 0 +/- 0.03 over 5-35 C", thermalSource: "Corning ULE 7972 sheet (2006), https://lightmachinery.com/media/1556/ule-2006.pdf; Values @ 25 C unless stated" },
      { name: "Zerodur", density: 2.53, modulus: 90.3, cte: 0.0, conductivity: 1.46, magnetic: "no", source: "Schott, Zerodur technical details (schott.com); nominal CTE 0 over 0-50 C", thermalSource: "Schott Zerodur technical details, https://www.schott.com/en-cz/products/zerodur-p1000269/technical-details; At 20 C, standard Zerodur" },
      { name: "Clearceram-Z HS", density: 2.55, modulus: 90, cte: 0.0, conductivity: 1.52, magnetic: "no", source: "Ohara, Clearceram-Z brochure; guaranteed CTE 0 over 0-50 C", thermalSource: "Ohara Clearceram-Z brochure, https://oharacorp.com/wp-content/uploads/2022/11/clearerem.pdf; Section 1-3 table gives 1.52" },
      { name: "Borosilicate (Borofloat 33)", density: 2.23, modulus: 64, cte: 3.25, conductivity: 1.2, magnetic: "no", source: "Schott, Borofloat 33 optical data sheet; CTE 20-300 C", thermalSource: "Schott Borofloat technical data (Edmund copy) https://www.edmundoptics.com/ViewDocument/schott-borofloat-technical-data-sheet-english.pdf ; also https://www.schott.com/en-us/products/borofloat/technical-details; Stated at 90 C, not room temperature" },
      { name: "N-BK7", density: 2.51, modulus: 82, cte: 7.1, conductivity: 1.114, magnetic: "no", source: "Schott, N-BK7 optical glass data sheet, 2014; CTE -30 to 70 C", thermalSource: "Crystran N-BK7 page (reprints Schott data), https://www.crystran.com/optical-materials/optical-glass-n-bk7; No temperature stated on page" },
      { name: "Soda-lime glass (float)", density: 2.5, modulus: 72, cte: 8.3, conductivity: 0.937, magnetic: "no", source: "Pilkington, ATS-129 properties of soda lime silica float glass; CTE 75-575 F mean", thermalSource: "Pilkington ATS-129, https://www.pilkington.com/-/media/pilkington/site-content/usa/window-manufacturers/technical-bulletins/ats-129---properties-of-soda-lime-silica-float-glass.pdf; Bulletin gives 6.5 Btu.in/hr.F.ft2 (0.937 W/m.K printed) at 75 F" },
      { name: "Sapphire", density: 3.97, modulus: 335, cte: 5.6, conductivity: 27.21, magnetic: "no", source: "Crystran, Sapphire handbook page (crystran.co.uk); CTE parallel to c axis", thermalSource: "https://www.crystran.com/optical-materials/sapphire-al2o3; At 300 K" },
      { name: "Calcium fluoride (CaF2)", density: 3.18, modulus: 75.8, cte: 18.85, conductivity: 9.71, magnetic: "no", source: "Crystran, Calcium Fluoride handbook page (crystran.co.uk)", thermalSource: "https://www.crystran.com/optical-materials/calcium-fluoride-caf2; No temperature stated on page" },
      { name: "Magnesium fluoride (MgF2)", density: 3.18, modulus: 138, cte: 13.7, conductivity: 21, magnetic: "no", source: "Crystran, Magnesium Fluoride handbook page (crystran.co.uk); CTE parallel to c axis", thermalSource: "https://www.crystran.com/optical-materials/magnesium-fluoride-mgf2; At 300 K" },
      { name: "Silicon", density: 2.33, modulus: 131, cte: 2.6, conductivity: 163, magnetic: "no", source: "Crystran, Silicon handbook page (crystran.co.uk); CTE at 20 C", thermalSource: "https://www.crystran.com/optical-materials/silicon-si; Stated at 273 K" },
      { name: "Germanium", density: 5.33, modulus: 102.7, cte: 6.1, conductivity: 58.62, magnetic: "no", source: "Crystran, Germanium handbook page (crystran.co.uk); CTE at 298 K", thermalSource: "https://www.crystran.com/optical-materials/germanium-ge; Stated at 293 K" },
      { name: "Zinc selenide (ZnSe)", density: 5.27, modulus: 67.2, cte: 7.1, conductivity: 18, magnetic: "no", source: "Crystran, Zinc Selenide handbook page (crystran.co.uk); CTE at 273 K", thermalSource: "https://www.crystran.com/optical-materials/zinc-selenide-znse; Stated at 298 K" },
    ],
  },
  {
    category: "Ceramics",
    materials: [
      { name: "Alumina 99.5% (CoorsTek AD-995)", menu: "Alumina 99.5% (AD-995)", density: 3.9, modulus: 370, conductivity: 30.0, magnetic: "no", source: "CoorsTek, Ceramic Properties Standard chart; expansion given only as a 25-1000 C mean and not listed here", thermalSource: "CoorsTek Ceramic Properties Standard chart 8510-1042 (UChicago copy), https://psec.uchicago.edu/ceramics/CoorsTek%208510-1042_Ceramic_Material_Properties.pdf; At 20 C (ASTM C408)" },
      { name: "Silicon carbide, sintered (Hexoloy SA)", menu: "SiC, sintered (Hexoloy SA)", density: 3.1, modulus: 430, cte: 4.02, conductivity: 125.6, magnetic: "no", source: "Saint-Gobain, Hexoloy SA technical data, form B-1045; CTE room temperature to 700 C", thermalSource: "Saint-Gobain Hexoloy SA tile data sheet, https://www.ceramicsrefractories.saint-gobain.com/fr/files/3526/view; At RT (125.6" },
      { name: "Silicon carbide, CVD (PureSiC)", menu: "SiC, CVD (PureSiC)", density: 3.21, modulus: 462, conductivity: 115, magnetic: "no", source: "CoorsTek, Ceramic Properties Standard chart, PureSiC HR; expansion given only as a 25-1000 C mean and not listed here", thermalSource: "CoorsTek Ceramic Properties Standard chart 8510-1042 (UChicago copy), https://psec.uchicago.edu/ceramics/CoorsTek%208510-1042_Ceramic_Material_Properties.pdf; PureSiC HR at 20 C (LR also 115)" },
      { name: "Silicon nitride (Kyocera SN240)", menu: "Silicon nitride (SN240)", density: 3.3, modulus: 300, cte: 3.3, conductivity: 27, magnetic: "no", source: "Kyocera Fineceramics Europe, SN240 data sheet; CTE 40-800 C", thermalSource: "Kyocera Fineceramics Europe SN240 data sheet, https://www.kyocera-fineceramics.de/fileadmin/user_upload/Download/werkstoffdatenblaetter/siliziumnitrid/Kyocera_Fineceramics_Europe_SN240.pdf; JIS R 1611 (laser flash)" },
      { name: "Macor", density: 2.52, modulus: 66.9, cte: 9.3, conductivity: 1.46, magnetic: "no", source: "Corning, Macor machinable glass-ceramic data sheet; CTE 25-300 C", thermalSource: "Corning Macor data sheet (UChicago copy), https://psec.uchicago.edu/ceramics/MACOR%20Data%20Sheet.pdf; At 25 C" },
      { name: "Aluminum nitride (AN-170)", density: 3.3, modulus: 320, cte: 4.6, conductivity: 180, magnetic: "no", source: "Maruwa, AlN substrate property table (maruwa-g.com); CTE 40-400 C", thermalSource: "Maruwa AlN substrates, https://www.maruwa-g.com/e/products/ceramic/000314.html; At 25 C (120 at 300 C)" },
      { name: "Zirconia (Y-TZP)", density: 6.02, modulus: 210, conductivity: 2.2, magnetic: "no", source: "CoorsTek, Ceramic Properties Standard chart, yttria-stabilized zirconia; expansion given only as a 25-1000 C mean and not listed here", thermalSource: "CoorsTek Ceramic Properties Standard chart 8510-1042 (UChicago copy), https://psec.uchicago.edu/ceramics/CoorsTek%208510-1042_Ceramic_Material_Properties.pdf; YTZP at 20 C" },
    ],
  },
  {
    category: "Plastics",
    materials: [
      { name: "Acetal homopolymer (Delrin 150)", menu: "Acetal (Delrin 150)", density: 1.42, modulus: 3.1, cte: 122, conductivity: 0.23, magnetic: "no", source: "Plastics International, Delrin 150 data sheet (D792, D639, D696); distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table row POMH: 0.22-0.24 W/m-K @23C" },
      { name: "Acetal copolymer", density: 1.41, modulus: 2.76, cte: 97, conductivity: 0.265, magnetic: "no", source: "Professional Plastics, Typical Properties of Acetals; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table row POMC: 0.23-0.3 @23C" },
      { name: "Acrylic (PMMA)", density: 1.19, modulus: 2.85, cte: 74, conductivity: 0.18, magnetic: "no", source: "Professional Plastics, plastics property tables, PMMA; typical, midpoints of ranges; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table: 0.17-0.19 @23C" },
      { name: "Polycarbonate", density: 1.2, modulus: 2.35, cte: 68, conductivity: 0.205, magnetic: "no", source: "Professional Plastics, plastics property tables, PC; typical, midpoints of ranges; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table: 0.19-0.22 @23C" },
      { name: "Nylon 6/6", density: 1.14, modulus: 2.83, cte: 72, conductivity: 0.25, magnetic: "no", source: "Nytef Plastics, UNIPA extruded nylon 6/6 data sheet; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table row PA 6,6: 0.25 @23C (unfilled, conditioning not stated)" },
      { name: "PTFE", density: 2.2, modulus: 0.55, cte: 130, conductivity: 0.25, magnetic: "no", source: "Professional Plastics, plastics property tables, PTFE; typical, midpoints of ranges; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table: 0.25 @23C" },
      { name: "PEEK (Victrex 450G)", density: 1.3, modulus: 4.0, cte: 55, conductivity: 0.25, magnetic: "no", source: "Victrex, PEEK 450G data sheet; crystalline density, CTE average below Tg", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table row PEEK: 0.25 @23C (generic PEEK, not Victrex 450G specifically)" },
      { name: "Ultem 1000 (PEI)", density: 1.27, modulus: 3.58, cte: 56, conductivity: 0.22, magnetic: "no", source: "SABIC, ULTEM resin 1000 Americas technical data sheet; CTE along flow, -20 to 150 C", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table row PEI: 0.22 @23C (generic PEI, not Ultem 1000 specifically)" },
      { name: "HDPE", density: 0.95, cte: 150, conductivity: 0.485, magnetic: "no", source: "Professional Plastics, Physical Properties of Plastics; typical; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table: 0.45-0.52 @23C" },
      { name: "UHMW-PE", density: 0.94, cte: 165, conductivity: 0.465, magnetic: "no", source: "Professional Plastics, Physical Properties of Plastics; typical; distributor", thermalSource: "Professional Plastics, Thermal Properties of Plastic Materials, https://www.professionalplastics.com/professionalplastics/content/downloads/ThermalPropertiesofPlasticMaterials.pdf; Table: 0.42-0.51 @23C" },
      { name: "Polypropylene", density: 0.9, magnetic: "no", source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "PVC (rigid)", density: 1.4, magnetic: "no", source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "PET", density: 1.35, magnetic: "no", source: "Professional Plastics, Physical Properties of Plastics; midpoint of 1.3-1.4; distributor" },
      { name: "Kapton HN", density: 1.42, modulus: 2.5, cte: 20, conductivity: 0.12, magnetic: "no", source: "DuPont, Kapton HN polyimide film data sheet (copy at epectec.com); CTE -14 to 38 C", thermalSource: "DuPont Kapton HN data sheet (copy), https://www.epectec.com/downloads/DuPont-Kapton-HN-Polyimide-Film.pdf; 0.12 W/m-K at 296 K, ASTM F-433" },
      { name: "G10/FR4", density: 1.85, modulus: 14, modulusNote: "through the thickness; approximately 28 GPa in the plane", poisson: 0.333, cte: 10, conductivity: 0.32, magnetic: "no", source: "Density: Accurate Plastics, Acculam Epoxyglas G10/FR4 data sheet; distributor. Modulus: Ledbetter, Directional variation of Young's modulus and internal friction in two fiberglass-cloth-epoxy composites, NBSIR 80-1627 (1980) p. 379, Table 2, https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nbsir80-1627.pdf; G-10CR at 295 K by dynamic resonance, normal to the cloth (through the thickness), for pads and spacers loaded through the thickness; the same table gives 29.4 GPa along the warp and 26.3 GPa along the fill, so a plate bent or stretched in its plane is about twice as stiff. Poisson's ratio: the through-thickness value the same paper assumes for the epoxy matrix, not a measurement", thermalSource: "Conductivity: Wikipedia FR-4 table (Azar & Graebner 1996: 0.29; Sarvar et al. 1990: 0.343), https://en.wikipedia.org/wiki/FR-4. CTE: Accurate Plastics Sheet Comparative Data Chart, 1.0e-5 cm/cm-C for G10/FR4 (copy in McMaster 8667K43 sheet), https://indico.cern.ch/event/568427/contributions/2336556/attachments/1366767/2070787/8667K43_Properties_4.pdf; Conductivity is midpoint of two through-plane values that differ by 17 percent" },
    ],
  },
  {
    category: "3D printing",
    materials: [
      { name: "PLA (Prusament)", density: 1.24, modulus: 2.3, magnetic: "no", source: "Prusa Polymers, Prusament PLA technical data sheet v1.1; filament density, printed-specimen modulus" },
      { name: "PETG (Prusament)", density: 1.27, modulus: 1.5, magnetic: "no", source: "Prusa Polymers, Prusament PETG technical data sheet v1.1; filament density, printed-specimen modulus" },
      { name: "PC Blend (Prusament)", density: 1.22, modulus: 1.9, magnetic: "no", source: "Prusa Polymers, Prusament PC Blend technical data sheet v1.1; printed-specimen modulus" },
      { name: "ABS (Stratasys ABS-M30)", density: 1.05, modulus: 2.4, cte: 61, magnetic: "no", source: "Stratasys, ABS-M30 FDM data sheet; specific gravity, printed XZ modulus, CTE 40-140 C" },
      { name: "ASA (Stratasys)", density: 1.08, modulus: 2.14, cte: 69, magnetic: "no", source: "Stratasys, ASA FDM data sheet; specific gravity, printed XZ modulus, CTE -50 to 90 C" },
      { name: "Nylon 12 (SLS PA2200)", density: 0.93, modulus: 1.7, cte: 109, conductivity: 0.144, magnetic: "no", source: "EOS, PA 2200 material data sheet; density of laser-sintered part", thermalSource: "EOS PA 2200 product information 03/10 (via Sculpteo copy) https://www.sculpteo.com/media/imagecontent/PA2200_Product_information_03-10_en.pdf; Conductivity DIN 52616: 0.144 W/(m K) vertical to sintered layers, 0.127 parallel to layers (13% apart" },
      { name: "TPU (NinjaFlex 85A)", density: 1.19, modulus: 0.012, magnetic: "no", source: "NinjaTek, NinjaFlex technical specs (ninjatek.com); column read by position" },
      { name: "SLA resin (Formlabs Clear V5)", menu: "SLA resin (Clear V5)", density: 1.21, modulus: 2.58, cte: 114, conductivity: 0.54, magnetic: "no", source: "Formlabs, Clear Resin V5 technical data sheet; CTE -30 to 140 C", thermalSource: "Formlabs Clear Resin V5 TDS https://formlabs-media.formlabs.com/filer_public/dd/7f/dd7f3de9-55ae-4c82-ac52-408a4b5df64d/clear_resin_v5_tds___formlabs.pdf; ASTM E1530-25" },
    ],
  },
  {
    category: "Composites and structural",
    materials: [
      { name: "CFRP unidirectional (IM7/8552)", menu: "CFRP unidirectional", density: 1.57, modulus: 164, magnetic: "no", source: "Hexcel, HexPly 8552 product data sheet; 0-degree tensile modulus, 57.7% fiber volume, nominal laminate density" },
      { name: "CFRP quasi-isotropic (IM7/8552)", menu: "CFRP quasi-isotropic", density: 1.57, magnetic: "no", source: "Hexcel, HexPly 8552 product data sheet; density of the IM7/8552 system (any layup); no quasi-isotropic modulus in the sheet" },
      { name: "GFRP pultruded (Strongwell EXTREN)", menu: "GFRP pultruded (EXTREN)", density: 1.83, modulus: 17.2, cte: 12.6, conductivity: 0.577, magnetic: "no", source: "Strongwell, EXTREN design manual section 3; typical, midpoint of density range; lengthwise modulus and CTE", thermalSource: "Strongwell EXTREN design manual section 3 (Rev 0520) https://www.strongwell.com/wp-content/uploads/2020/05/Section03-0520.pdf; Table gives 4 BTU-in/(ft2 hr F) (ASTM C177) in both columns" },
      { name: "Granite, black (Rock of Ages)", density: 3.09, modulus: 72.4, cte: 5.73, magnetic: "no", source: "Rock of Ages, Precision Products technical guide, American Black granite, 2012; magnetism from Mitutoyo, black granite surface plates series 517 (catalog US-1003), sold for use with magnetic parts" },
    ],
  },
  {
    category: "Elastomers",
    materials: [
      { name: "Viton (FKM) 70A sheet", density: 1.92, magnetic: "no", source: "Swift Supplies, Viton rubber sheet black 70 Duro data sheet; compounded sheet; distributor" },
      { name: "Buna-N (nitrile), unfilled", density: 1.0, conductivity: 0.24, magnetic: "no", source: "TSE Industries, Rubber Material Properties - Nitrile; base elastomer, typical; distributor", thermalSource: "Lasance, Electronics Cooling, Nov 2001, https://www.electronics-cooling.com/2001/11/the-thermal-conductivity-of-rubbers-elastomers/ (25 C); Label 'Nitrile rubber (NBR)'" },
      { name: "Silicone rubber, unfilled", density: 0.95, conductivity: 0.14, magnetic: "no", source: "TSE Industries, physical properties of elastomer compounds; base elastomer, typical; distributor", thermalSource: "Lasance, Electronics Cooling, Nov 2001, https://www.electronics-cooling.com/2001/11/the-thermal-conductivity-of-rubbers-elastomers/ (25 C); Label 'Silicone rubber'" },
      { name: "EPDM, unfilled", density: 0.86, magnetic: "no", source: "TSE Industries, Rubber Material Properties - EPDM; base elastomer, typical; distributor" },
      { name: "Neoprene, unfilled", density: 1.23, conductivity: 0.19, magnetic: "no", source: "TSE Industries, Rubber Material Properties - Neoprene; base elastomer, typical; distributor", thermalSource: "Lasance, Electronics Cooling, Nov 2001, https://www.electronics-cooling.com/2001/11/the-thermal-conductivity-of-rubbers-elastomers/ (25 C); Label 'Neoprene rubber (Polychloroprene)'" },
    ],
  },
];

export const ALL_MATERIALS: MaterialEntry[] = MATERIAL_LIBRARY.flatMap((c) => c.materials);
