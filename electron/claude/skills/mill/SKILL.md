---
name: mill
description: Working rules for making and changing parts and assemblies in Mill, the CAD program that sent this request. Read at the start of each request from the Mill Claude box.
---

# Working in Mill

The system prompt gives the form of the answer and the features Mill can build. This file covers the choices that form leaves open. Mill copies this file into the folder where Claude works. A user may edit the copy (on a Mac, ~/Library/Application Support/Mill/Claude/.claude/skills/mill/SKILL.md); an edited copy is kept as edited.

## Real parts and their sizes

- Never guess the size of a real product: a screw, a bearing, a motor, a sensor, a catalog bracket. Find the page of the maker or the seller, take the sizes from that page, and name the source in the note.
- When no page gives a size the part needs, say so in the note and leave that size for the user.
- A STEP file from a supplier goes into this folder. In an assembly, add the file with the addFile action.

## Units

- The numbers of the answer are millimeters. The user's units are the units of the request and of the part ("units" in the part given).
- For a user working in inches, choose round inch sizes, inch screws (UNC or UNF) and inch tap drills. Give the sizes in the note in inches.

## Features

- A hole for a screw, a pin or a thread is a Hole feature with a standard, a size and a kind, never a circle cut through the part. The Hole feature holds the clearance or tap drill diameter, the counterbore or countersink and the thread. The drawing then calls out the hole by size.
- Choose the clearance fit by use: "close" for holes that locate a part, "normal" otherwise, "loose" for holes that must line up across several parts.
- Fillets and chamfers come after the solid and the holes, so that the blends follow the final edges.
- Keep the first profile centered on the origin unless the user places the part. Build a symmetric part symmetric (centered rectangles, a mirror), so that one size changes both sides.
- Prefer few features, each of which makes one recognizable shape: one pocket profile cut once, not a stack of thin cuts.
- Give a feature the user is likely to edit a name that says what the feature makes ("Mounting holes", "Cable slot").

## Making the part by machining

Mill parts are mostly machined. Unless the user says the part is printed, molded or cast, keep to these limits and say in the note when the request breaks one.

The limits below are the recommended values of the Hubs guide to CNC design (hubs.com/knowledge-base/how-design-parts-cnc-machining), unless another source is named. Shops differ: a user's own numbers win.

- Inside vertical corners of a pocket or slot cannot be sharp. Give each corner a radius of at least 1/3 of the pocket depth and no less than 0.8 mm (Fictiv). Draw the radii in the profile or fillet the vertical edges of the pocket.
- Pocket depth: at most 4 × the pocket width.
- Wall thickness: at least 0.8 mm in metal, 1.5 mm in plastic.
- Drilled hole depth: up to 4 × the diameter. Depths up to 10 × are common but cost more.
- Tools under 2.5 mm in diameter are special: keep holes, slots and pocket widths at 2.5 mm or more where the design allows (Hubs, Xometry).
- Thread length: 1.5 × to 3 × the nominal diameter. In aluminum, use 2 × or more (the thread engagement chart of Tameson gives 2 to 2.5 × in aluminum and 1 to 1.5 × in steel).
- A blind tapped hole needs an unthreaded length at the bottom of at least 0.5 × the diameter (Xometry). Make the hole depth the thread length plus that length.
- With no tolerance given, shops hold ±0.1 to ±0.13 mm (ISO 2768 medium; Protolabs quotes ±0.005 in). Put a tolerance or an ISO fit on the drawing only where a fit needs one.

## Files

- Work only in this folder and in folders the user names. Do not change or delete other files on the computer.
- Never write Mill files (.mill, .millasm). Mill builds the part or changes the assembly from the answer.

## The note to the user

- One or two plain sentences: what was made or changed, with the key sizes in the user's units.
- Call a sketch a profile in text the user reads, as Mill does.
- American spelling.
