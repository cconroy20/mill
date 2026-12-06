// Material library: nominal room-temperature properties, grouped by category.
// Every entry names the source of its numbers. Only the density enters the mass;
// the modulus and the expansion coefficient are shown for reference.
// Elastomer densities marked unfilled are for the base polymer; compounded sheet is heavier.

export interface MaterialEntry {
  name: string;
  density: number; // g/cm^3
  modulus?: number; // Young's modulus, GPa
  cte?: number; // linear thermal expansion near 20 C, 1e-6 per K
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
      { name: "Aluminum 6061-T6", density: 2.7, modulus: 68.9, cte: 23.6, source: "Aluminum Association typical values as listed in the MatWeb datasheet Aluminum 6061-T6 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 7075-T6", density: 2.81, modulus: 71.7, cte: 23.6, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 7075-T6 (copy at quickparts.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 2024-T3", density: 2.78, modulus: 73.1, cte: 23.2, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 2024-T3 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 5052-H32", density: 2.68, modulus: 70.3, cte: 23.8, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 5052-H32 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 5083-H116", density: 2.66, modulus: 71, cte: 23.8, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 5083-H116 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 6063-T5", density: 2.7, modulus: 68.9, cte: 23.4, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 6063-T5 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum 6082-T6", density: 2.7, modulus: 70, cte: 24, source: "Smiths Metal, 6082 datasheet (smithmetal.com); typical, temper not stated" },
      { name: "Aluminum 2219-T87", density: 2.84, modulus: 73.1, cte: 22.3, source: "Aluminum Association typical values, MatWeb datasheet Aluminum 2219-T87 (copy at aerospacemetals.com); CTE is the 68-212 F mean" },
      { name: "Aluminum A356-T6 (cast)", density: 2.68, modulus: 72.4, cte: 21.5, source: "Xometry, A356 datasheet (xometry.asia); CTE is 20-100 C; distributor" },
    ],
  },
  {
    category: "Steel",
    materials: [
      { name: "Steel A36", density: 7.85, modulus: 200, source: "AZoM, ASTM A36 Mild/Low Carbon Steel (azom.com article 6117); typical; distributor" },
      { name: "Steel 1018", density: 7.87, modulus: 200, source: "MatWeb datasheet AISI 1018 Steel, cold drawn (copy at quickparts.com)" },
      { name: "Steel 1045", density: 7.87, modulus: 200, source: "AZoM, AISI 1045 Medium Carbon Steel (azom.com article 6130); typical; distributor" },
      { name: "Steel 12L14", density: 7.87, cte: 11.5, source: "Compraco, AISI 12L14 properties page (compraco.com.br); CTE at 20 C; distributor" },
      { name: "Steel 4140", density: 7.85, modulus: 205, cte: 12.2, source: "MatWeb datasheet AISI 4140 Steel, normalized (copy at quickparts.com); CTE is 0-100 C, modulus typical for steel" },
      { name: "Steel 4340", density: 7.85, modulus: 200, cte: 12.3, source: "MatWeb datasheet AISI 4340 Steel, normalized (copy at quickparts.com); CTE at 20 C" },
      { name: "Steel 1095 spring", density: 7.86, modulus: 207, source: "K-Mac Metals, 1095 Carbon Steel data (kmac-distribution.com); converted from lb/in3 and Msi; distributor" },
      { name: "Tool steel A2", density: 7.86, modulus: 207, source: "Hudson Tool Steel, A2 technical data (hudsontoolsteel.com); distributor" },
      { name: "Tool steel D2", density: 7.7, modulus: 193, source: "Smiths Metal, D2 product datasheet (smithmetal.com); values at 20 C; distributor" },
      { name: "Tool steel O1", density: 7.83, modulus: 214, cte: 10.8, source: "Carpenter Technology, O1 data sheet; converted from lb/in3, ksi and 100-500 F mean CTE" },
      { name: "Cast iron, gray (A48 Class 30)", density: 7.15, cte: 10.5, source: "Penticton Foundry, Gray Iron ASTM A48 Class 30 data sheet; CTE is 68-212 F mean" },
      { name: "Cast iron, ductile (65-45-12)", density: 7.06, modulus: 165, cte: 11.5, source: "Dura-Bar, 65-45-12 ductile iron product sheet; converted from lb/in3, 24e6 psi midpoint, 70-212 F CTE" },
    ],
  },
  {
    category: "Stainless steel",
    materials: [
      { name: "Stainless 304", density: 8.03, modulus: 200, cte: 16.6, source: "United Performance Metals, 304 Stainless Steel datasheet (upmet.com); CTE 20-100 C" },
      { name: "Stainless 316", density: 8.0, modulus: 193, cte: 16.0, source: "MatWeb datasheet AISI Type 316 annealed bar (copy at aerospacemetals.com); CTE 0-100 C" },
      { name: "Stainless 316L", density: 8.0, modulus: 193, source: "MatWeb datasheet AISI Type 316L annealed bar (copy at aerospacemetals.com)" },
      { name: "Stainless 303", density: 8.0, modulus: 193, cte: 17.2, source: "MatWeb datasheet AISI Type 303 annealed bar (copy at aerospacemetals.com); CTE 0-100 C" },
      { name: "Stainless 410", density: 7.8, modulus: 200, cte: 9.9, source: "MatWeb datasheet AISI Type 410 tempered 540 C (copy at aerospacemetals.com); CTE 0-100 C" },
      { name: "Stainless 416", density: 7.8, modulus: 200, cte: 9.9, source: "AZoM, Stainless Steel Grade 416 (azom.com article 971); CTE 0-100 C; distributor" },
      { name: "Stainless 420", density: 7.69, modulus: 200, cte: 10.3, source: "Carpenter Technology, Type 420 data sheet; converted from ksi and 32-212 F CTE" },
      { name: "Stainless 440C", density: 7.62, modulus: 200, cte: 10.1, source: "Carpenter Technology, 440C data sheet; converted from ksi and 32-212 F CTE" },
      { name: "Stainless 17-4 PH (H900)", density: 7.8, modulus: 196, cte: 10.8, source: "Carpenter Technology, Custom 630 (17-4) data sheet, condition H900; modulus from ATI 17-4 data sheet; CTE 21-93 C" },
      { name: "Stainless 15-5 PH (H900)", density: 7.8, modulus: 190, cte: 10.8, source: "Carpenter Technology, 15Cr-5Ni data sheet, condition H900; modulus converted from ksi; CTE 21-93 C" },
      { name: "Nitronic 60", density: 7.62, modulus: 180, cte: 15.8, source: "Austral Wright Metals, Nitronic 60 technical data (australwright.com.au); annealed; CTE 24-93 C; distributor" },
      { name: "A286", density: 7.92, modulus: 201, cte: 16.5, source: "Allegheny Ludlum, A-286 technical data blue sheet; solution treated; CTE 21-93 C" },
    ],
  },
  {
    category: "Low-expansion alloys",
    materials: [
      { name: "Invar 36", density: 8.05, modulus: 141, cte: 1.3, source: "High Temp Metals, Invar 36 data (hightempmetals.com); CTE is the typical 20-93 C mean; distributor" },
      { name: "Super Invar 32-5", density: 8.15, modulus: 145, cte: 0.63, source: "High Temp Metals, Super Invar data (hightempmetals.com); CTE -55 to 95 C; modulus converted from Msi; distributor" },
      { name: "Kovar", density: 8.36, modulus: 138, cte: 5.9, source: "High Temp Metals, Kovar data (hightempmetals.com); annealed; CTE 25-100 C; distributor" },
      { name: "Alloy 42", density: 8.12, modulus: 148, cte: 4.4, source: "NeoNickel, Alloy 42 page (neonickel.com); typical, CTE from a 4.0-4.7 range at 30-300 C; distributor" },
    ],
  },
  {
    category: "Titanium",
    materials: [
      { name: "Titanium Grade 2 (CP)", density: 4.51, modulus: 103, cte: 8.6, source: "Alleima, Ti Grade 2 datasheet; CTE from Rolled Alloys Ti Grade 2 data sheet, 68-212 F, converted" },
      { name: "Ti-6Al-4V (Grade 5)", density: 4.42, modulus: 114, cte: 9.5, source: "TIMET, TIMETAL 6-4 datasheet (density at 22 C; modulus midpoint of 107-122 GPa); CTE from Rolled Alloys 6AL4V data sheet, 70-200 F, converted" },
      { name: "Ti-6Al-4V ELI (Grade 23)", density: 4.47, source: "ATI, ATI 6-4 ELI technical data sheet" },
    ],
  },
  {
    category: "Copper alloys",
    materials: [
      { name: "Copper C110", density: 8.91, modulus: 117, cte: 16.9, source: "National Bronze, C11000 data sheet (CDA-derived); converted from lb/in3, ksi and 68-212 F CTE; distributor" },
      { name: "Brass 360", density: 8.5, modulus: 97, cte: 20.5, source: "NBM Metals, C36000 data sheet (CDA-derived); converted from ksi and 68-212 F CTE; distributor" },
      { name: "Brass 260 (cartridge)", density: 8.53, modulus: 110, cte: 19.2, source: "Wieland Concast, C26000 data sheet (properties provided by CDA); CTE 20-300 C" },
      { name: "Bronze 932 (bearing)", density: 8.91, modulus: 100, cte: 17.3, source: "Wieland Concast reference guide, C93200 page (properties provided by CDA); CTE 20-100 C" },
      { name: "Bronze 954 (aluminum)", density: 7.45, modulus: 107, cte: 15.5, source: "Wieland Concast reference guide, C95400 page (properties provided by CDA); CTE 20-300 C" },
      { name: "Bronze 510 (phosphor)", density: 8.86, modulus: 110, cte: 17.1, source: "Wieland Concast reference guide, C51000 page (properties provided by CDA); CTE 20-300 C" },
      { name: "Beryllium copper C172", density: 8.36, modulus: 131, cte: 17.5, source: "Materion, Alloy 25 (C17200) rod and bar data sheet; age-hardened; CTE range not stated" },
    ],
  },
  {
    category: "Nickel and other metals",
    materials: [
      { name: "Inconel 625", density: 8.44, modulus: 207.5, cte: 12.8, source: "Special Metals, INCONEL alloy 625 technical bulletin; annealed; CTE 21-93 C" },
      { name: "Inconel 718", density: 8.22, modulus: 200, cte: 13.2, source: "Special Metals, INCONEL alloy 718 bulletin; annealed and aged; converted from lb/in3, ksi and 70-200 F CTE" },
      { name: "Monel 400", density: 8.8, modulus: 179, cte: 14.2, source: "Special Metals, MONEL alloy 400 bulletin; modulus converted from ksi; CTE to 100 C" },
      { name: "Nickel 200", density: 8.89, modulus: 205, cte: 13.3, source: "Special Metals, Nickel 200 and 201 bulletin; modulus at 26 C; CTE 21-100 C" },
      { name: "Beryllium S-200F", density: 1.85, modulus: 290, cte: 11.3, source: "Materion, Beryllium Products data sheet DS-HPP-330, S200F; typical; CTE temperature not stated" },
      { name: "Tungsten", density: 19.25, modulus: 405, cte: 4.4, source: "Plansee, Tungsten material brochure HPM-070-TD-025; at 20 C" },
      { name: "Tungsten heavy alloy (90W)", density: 17.0, modulus: 340, source: "Plansee, W-MMC brochure 09-2021, DENSIMET D170 (90 W); nominal density, typical modulus" },
      { name: "Molybdenum", density: 10.22, cte: 5.2, source: "Plansee, Molybdenum material brochure HPM-070-TD-026; at 20 C" },
      { name: "Tantalum", density: 16.65, modulus: 186, cte: 6.4, source: "Plansee tantalum page (density, CTE at 20 C); modulus from Wieland Duro tantalum datasheet" },
      { name: "Lead", density: 11.34, modulus: 16, source: "Goodfellow, Lead page (goodfellow.com); density at 20 C; supplier" },
      { name: "Zinc", density: 7.14, modulus: 108, source: "Goodfellow, Zinc page (goodfellow.com); density at 20 C, polycrystal modulus; supplier" },
    ],
  },
  {
    category: "Glass and glass-ceramics",
    materials: [
      { name: "Fused silica (Corning 7980)", density: 2.201, modulus: 72.7, cte: 0.52, source: "Corning, HPFS 7980 standard grade data sheet; CTE 5-35 C" },
      { name: "ULE (Corning 7972)", density: 2.21, modulus: 67.6, cte: 0.0, source: "Corning, ULE Code 7972 product sheet; nominal CTE 0 +/- 0.03 over 5-35 C" },
      { name: "Zerodur", density: 2.53, modulus: 90.3, cte: 0.0, source: "Schott, Zerodur technical details (schott.com); nominal CTE 0 over 0-50 C" },
      { name: "Clearceram-Z HS", density: 2.55, modulus: 90, cte: 0.0, source: "Ohara, Clearceram-Z brochure; guaranteed CTE 0 over 0-50 C" },
      { name: "Borosilicate (Borofloat 33)", density: 2.23, modulus: 64, cte: 3.25, source: "Schott, Borofloat 33 optical data sheet; CTE 20-300 C" },
      { name: "N-BK7", density: 2.51, modulus: 82, cte: 7.1, source: "Schott, N-BK7 optical glass data sheet, 2014; CTE -30 to 70 C" },
      { name: "Soda-lime glass (float)", density: 2.5, modulus: 72, cte: 8.3, source: "Pilkington, ATS-129 properties of soda lime silica float glass; CTE 75-575 F mean" },
      { name: "Sapphire", density: 3.97, modulus: 335, cte: 5.6, source: "Crystran, Sapphire handbook page (crystran.co.uk); CTE parallel to c axis" },
      { name: "Calcium fluoride (CaF2)", density: 3.18, modulus: 75.8, cte: 18.85, source: "Crystran, Calcium Fluoride handbook page (crystran.co.uk)" },
      { name: "Magnesium fluoride (MgF2)", density: 3.18, modulus: 138, cte: 13.7, source: "Crystran, Magnesium Fluoride handbook page (crystran.co.uk); CTE parallel to c axis" },
      { name: "Silicon", density: 2.33, modulus: 131, cte: 2.6, source: "Crystran, Silicon handbook page (crystran.co.uk); CTE at 20 C" },
      { name: "Germanium", density: 5.33, modulus: 102.7, cte: 6.1, source: "Crystran, Germanium handbook page (crystran.co.uk); CTE at 298 K" },
      { name: "Zinc selenide (ZnSe)", density: 5.27, modulus: 67.2, cte: 7.1, source: "Crystran, Zinc Selenide handbook page (crystran.co.uk); CTE at 273 K" },
    ],
  },
  {
    category: "Ceramics",
    materials: [
      { name: "Alumina 99.5% (CoorsTek AD-995)", density: 3.9, modulus: 370, source: "CoorsTek, Ceramic Properties Standard chart; expansion given only as a 25-1000 C mean and not listed here" },
      { name: "Silicon carbide, sintered (Hexoloy SA)", density: 3.1, modulus: 430, cte: 4.02, source: "Saint-Gobain, Hexoloy SA technical data, form B-1045; CTE room temperature to 700 C" },
      { name: "Silicon carbide, CVD (PureSiC)", density: 3.21, modulus: 462, source: "CoorsTek, Ceramic Properties Standard chart, PureSiC HR; expansion given only as a 25-1000 C mean and not listed here" },
      { name: "Silicon nitride (Kyocera SN240)", density: 3.3, modulus: 300, cte: 3.3, source: "Kyocera Fineceramics Europe, SN240 data sheet; CTE 40-800 C" },
      { name: "Macor", density: 2.52, modulus: 66.9, cte: 9.3, source: "Corning, Macor machinable glass-ceramic data sheet; CTE 25-300 C" },
      { name: "Aluminum nitride (AN-170)", density: 3.3, modulus: 320, cte: 4.6, source: "Maruwa, AlN substrate property table (maruwa-g.com); CTE 40-400 C" },
      { name: "Zirconia (Y-TZP)", density: 6.02, modulus: 210, source: "CoorsTek, Ceramic Properties Standard chart, yttria-stabilized zirconia; expansion given only as a 25-1000 C mean and not listed here" },
    ],
  },
  {
    category: "Plastics",
    materials: [
      { name: "Acetal homopolymer (Delrin 150)", density: 1.42, modulus: 3.1, cte: 122, source: "Plastics International, Delrin 150 data sheet (D792, D639, D696); distributor" },
      { name: "Acetal copolymer", density: 1.41, modulus: 2.76, cte: 97, source: "Professional Plastics, Typical Properties of Acetals; distributor" },
      { name: "Acrylic (PMMA)", density: 1.19, modulus: 2.85, cte: 74, source: "Professional Plastics, plastics property tables, PMMA; typical, midpoints of ranges; distributor" },
      { name: "Polycarbonate", density: 1.2, modulus: 2.35, cte: 68, source: "Professional Plastics, plastics property tables, PC; typical, midpoints of ranges; distributor" },
      { name: "Nylon 6/6", density: 1.14, modulus: 2.83, cte: 72, source: "Nytef Plastics, UNIPA extruded nylon 6/6 data sheet; distributor" },
      { name: "PTFE", density: 2.2, modulus: 0.55, cte: 130, source: "Professional Plastics, plastics property tables, PTFE; typical, midpoints of ranges; distributor" },
      { name: "PEEK (Victrex 450G)", density: 1.3, modulus: 4.0, cte: 55, source: "Victrex, PEEK 450G data sheet; crystalline density, CTE average below Tg" },
      { name: "Ultem 1000 (PEI)", density: 1.27, modulus: 3.58, cte: 56, source: "SABIC, ULTEM resin 1000 Americas technical data sheet; CTE along flow, -20 to 150 C" },
      { name: "HDPE", density: 0.95, source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "UHMW-PE", density: 0.94, source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "Polypropylene", density: 0.9, source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "PVC (rigid)", density: 1.4, source: "Professional Plastics, Physical Properties of Plastics; typical; distributor" },
      { name: "PET", density: 1.35, source: "Professional Plastics, Physical Properties of Plastics; midpoint of 1.3-1.4; distributor" },
      { name: "Kapton HN", density: 1.42, modulus: 2.5, cte: 20, source: "DuPont, Kapton HN polyimide film data sheet (copy at epectec.com); CTE -14 to 38 C" },
      { name: "G10/FR4", density: 1.85, source: "Accurate Plastics, Acculam Epoxyglas G10/FR4 data sheet; distributor" },
    ],
  },
  {
    category: "3D printing",
    materials: [
      { name: "PLA (Prusament)", density: 1.24, modulus: 2.3, source: "Prusa Polymers, Prusament PLA technical data sheet v1.1; filament density, printed-specimen modulus" },
      { name: "PETG (Prusament)", density: 1.27, modulus: 1.5, source: "Prusa Polymers, Prusament PETG technical data sheet v1.1; filament density, printed-specimen modulus" },
      { name: "PC Blend (Prusament)", density: 1.22, modulus: 1.9, source: "Prusa Polymers, Prusament PC Blend technical data sheet v1.1; printed-specimen modulus" },
      { name: "ABS (Stratasys ABS-M30)", density: 1.05, modulus: 2.4, cte: 61, source: "Stratasys, ABS-M30 FDM data sheet; specific gravity, printed XZ modulus, CTE 40-140 C" },
      { name: "ASA (Stratasys)", density: 1.08, modulus: 2.14, cte: 69, source: "Stratasys, ASA FDM data sheet; specific gravity, printed XZ modulus, CTE -50 to 90 C" },
      { name: "Nylon 12 (SLS PA2200)", density: 0.93, modulus: 1.7, source: "EOS, PA 2200 material data sheet; density of laser-sintered part" },
      { name: "TPU (NinjaFlex 85A)", density: 1.19, modulus: 0.012, source: "NinjaTek, NinjaFlex technical specs (ninjatek.com); column read by position" },
      { name: "SLA resin (Formlabs Clear V5)", density: 1.21, modulus: 2.58, cte: 114, source: "Formlabs, Clear Resin V5 technical data sheet; CTE -30 to 140 C" },
    ],
  },
  {
    category: "Composites and structural",
    materials: [
      { name: "CFRP unidirectional (IM7/8552)", density: 1.57, modulus: 164, source: "Hexcel, HexPly 8552 product data sheet; 0-degree tensile modulus, 57.7% fiber volume, nominal laminate density" },
      { name: "CFRP quasi-isotropic (IM7/8552)", density: 1.57, source: "Hexcel, HexPly 8552 product data sheet; density of the IM7/8552 system (any layup); no quasi-isotropic modulus in the sheet" },
      { name: "GFRP pultruded (Strongwell EXTREN)", density: 1.83, modulus: 17.2, cte: 12.6, source: "Strongwell, EXTREN design manual section 3; typical, midpoint of density range; lengthwise modulus and CTE" },
      { name: "Granite, black (Rock of Ages)", density: 3.09, modulus: 72.4, cte: 5.73, source: "Rock of Ages, Precision Products technical guide, American Black granite, 2012" },
    ],
  },
  {
    category: "Elastomers",
    materials: [
      { name: "Viton (FKM) 70A sheet", density: 1.92, source: "Swift Supplies, Viton rubber sheet black 70 Duro data sheet; compounded sheet; distributor" },
      { name: "Buna-N (nitrile), unfilled", density: 1.0, source: "TSE Industries, Rubber Material Properties - Nitrile; base elastomer, typical; distributor" },
      { name: "Silicone rubber, unfilled", density: 0.95, source: "TSE Industries, physical properties of elastomer compounds; base elastomer, typical; distributor" },
      { name: "EPDM, unfilled", density: 0.86, source: "TSE Industries, Rubber Material Properties - EPDM; base elastomer, typical; distributor" },
      { name: "Neoprene, unfilled", density: 1.23, source: "TSE Industries, Rubber Material Properties - Neoprene; base elastomer, typical; distributor" },
    ],
  },
];

export const ALL_MATERIALS: MaterialEntry[] = MATERIAL_LIBRARY.flatMap((c) => c.materials);
