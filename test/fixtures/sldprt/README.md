# SolidWorks parts for the tests

The three `.SLDPRT` files come unchanged from the NIST MBE PMI Validation and Conformance Testing project of the National Institute of Standards and Technology: the SolidWorks MBD 2018 versions in [NIST-FTC-CTC-PMI-CAD-models.zip](https://www.nist.gov/system/files/documents/noindex/2024/05/07/NIST-FTC-CTC-PMI-CAD-models.zip), described on [the project page](https://www.nist.gov/ctl/smart-connected-systems-division/smart-connected-manufacturing-systems-group/mbe-pmi-0). Works of the U.S. Government are in the public domain in the United States (17 U.S.C. 105).

- `nist_ftc_11_asme1_rb_sw1802.SLDPRT`: six faces, all planes and cylinders.
- `nist_ctc_05_asme1_rd_sw1802.SLDPRT`: 156 faces, with rolling-ball blends and with curves where two curved faces meet. The reader fits both with splines.
- `nist_ctc_01_asme1_rd_sw1802.SLDPRT`: 14 features (extrudes, cuts, Hole Wizard holes, fillets and a chamfer), read as Mill features by `test/sldfeat.test.ts`.
- `nist_ftc_09_asme1_rd_sw1802.SLDPRT`: holes, slots, angled chamfers and linear patterns, one of them a pattern of a cut that Mill reads as a Pattern feature.
- `nist_ftc_08_asme1_rc_sw1802.SLDPRT`: a fillet that runs along the faces of an earlier fillet (the edges then join two names that each hold a "|").
- `nist_ctc_02_asme1_rc_sw1802.SLDPRT`: a drafted extrude hollowed by a Shell feature (opened at the top, 40 mm walls), read as a Mill shell by `test/sldfeat.test.ts`.
- `nist_ctc_03_asme1_rc_sw1802.SLDPRT`: a Move Face feature that lifts two pocket floors by 5.08 mm while the sloped walls stay in their planes, read as two Push/Pull features by `test/sldfeat.test.ts`.
- `nist_ftc_07_asme1_rd_sw1802.SLDPRT`: a boss extruded with a 1 degree draft angle, read as an extrude followed by a Mill draft of its side faces; a first thin-wall cut (lines thickened into bands) is read too; the file stops at a second thin cut whose profile lies on a slanted face.
- `nist_ftc_06_asme1_rd_sw1802.SLDPRT`: a rib (an open profile thickened about its plane and grown up to the part), read as an extrude of the region the profile sweeps, then bosses up to a surface and two revolves about an axis off the plane origin (a revolve axis offset), one of them a ball; the file is read up to a fillet whose edges are not read yet.
- `nist_ftc_10_asme1_rb_sw1802.SLDPRT`: a Body-Move/Copy that shifts the base body 62.5 mm along x, read as a Mill move by `test/sldfeat.test.ts`; the file is read up to a counterbore whose bore left no face of its own, which Mill does not read yet.

`cps2018_pin_dowel_1mm.sldprt` comes unchanged from the F651 drone model of the CPS2018 Challenge team from Halmstad ([`Nvidia_Jetson/PIN-DOWEL-1MM_1_1.sldprt`](https://github.com/CPS2018/F651-Drone-CAD/blob/HEAD/Nvidia_Jetson/PIN-DOWEL-1MM_1_1.sldprt)), under the BSD 2-Clause License in `LICENSE-CPS2018`. The part is a dowel pin made of one imported body and no other features, read by `test/sldfeat.test.ts` as one import feature of the stored geometry.
