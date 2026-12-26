// The commands of the menus of the desktop app, run in the window.
import { HARDWARE_SET } from "./asmui.ts";
import { TWOD_NAME } from "./twod.ts";
import { startTour } from "./tours/index.ts";
import { openSldasm, openSldprt, openStepPath } from "./opening.ts";
import { exportFile } from "./exports.ts";
import { IDENTIFY_HOLES_KEY, identifyHoles } from "./holetools.ts";
import { MIDDLE_ROLLS_KEY } from "./viewer.ts";
import { toolDraft, toolMove } from "./featuretools.ts";
import { newTwoD, openMakePartMenu, twodInView } from "./twodpanel.ts";
import { toolCombine, toolDeleteBodies, toolSplitBody } from "./bodiespanel.ts";
import { setMagnetFilter } from "./materialmenu.ts";
import { openPalette } from "./palette.ts";
import { toggleSettings } from "./settings.ts";
import { activeTab, asm, closeTab, native, features, finishSketch, loadDefaultPart, newAssembly, openExample, newDocument, openDxfAsTwoD, openText, redo, renderPartInfo, reopenLastSession, saveAllAndClose, saveDocument, setUnits, state, switchTab, tabs, toast, toggleHelp, toggleParams, toggleQuickRender, toggleShadow, undo, viewer } from "./app.ts";

/** Commands sent by the menus of the desktop app. */
export function runCommand(command: string, arg: any): void {
  const typing = ["INPUT", "TEXTAREA"].includes((document.activeElement as HTMLElement | null)?.tagName ?? "");
  switch (command) {
    case "new":
      newDocument();
      break;
    case "close-tab":
      void closeTab();
      break;
    case "save-and-close":
      void saveAllAndClose();
      break;
    case "next-tab":
    case "previous-tab": {
      const k = tabs.findIndex((t) => t.id === activeTab);
      if (tabs.length > 1) void switchTab(tabs[(k + (command === "next-tab" ? 1 : tabs.length - 1)) % tabs.length].id);
      break;
    }
    case "new-assembly":
      void newAssembly();
      break;
    case "new-twod":
      newTwoD();
      break;
    case "twod-make-part":
      if (twodInView()) openMakePartMenu();
      else toast(`Make Part works on a ${TWOD_NAME}. Start one with File > New ${TWOD_NAME}`, 4200);
      break;
    case "parts-list-materials":
      // A parts list gives materials to the parts of an assembly.
      if (asm.active) asm.pickPartsList();
      else toast("Open an assembly first: the parts list gives materials to the parts of the assembly", 4200);
      break;
    case "open-document":
      // A SolidWorks part comes as its bytes; a large STEP file comes by path alone: the kernel reads the file from disk.
      if (arg.twod) openDxfAsTwoD(arg.name, arg.text);
      else if (arg.bytes && /\.sldasm$/i.test(arg.name)) void openSldasm(arg.name, new Uint8Array(arg.bytes), { path: arg.path });
      else if (arg.bytes) void openSldprt(arg.name, new Uint8Array(arg.bytes));
      else if (arg.text === null && arg.path) openStepPath(arg.name, arg.path, arg.size ?? 0);
      else openText(arg.name, arg.text, arg.path);
      break;
    case "save":
      void saveDocument();
      break;
    case "save-as":
      void saveDocument(true);
      break;
    case "save-shared":
      if (asm.open) void asm.saveShared();
      else toast("A copy for sharing is made of an assembly. A part file holds the whole part already", 5000);
      break;
    case "export":
      void exportFile(arg);
      break;
    case "check":
      if (asm.active) void asm.checkOverlaps();
      break;
    case "clearance":
      if (asm.active) void asm.checkClearance();
      break;
    case "holes":
      if (asm.active) asm.checkHoleAlignment();
      break;
    case "match-holes":
      if (asm.active) void asm.matchHolesFor();
      break;
    case "draft":
      if (!asm.active) toolDraft();
      break;
    case "move":
      if (!asm.active) toolMove();
      break;
    case "combine":
      if (!asm.active) toolCombine();
      break;
    case "deletebodies":
      if (!asm.active) toolDeleteBodies();
      break;
    case "splitbody":
      if (!asm.active) toolSplitBody();
      break;
    case "com":
      if (asm.active) asm.toggleCom();
      break;
    case "palette":
      openPalette(true);
      break;
    case "settings":
      toggleSettings(true);
      break;
    case "help":
      toggleHelp(true);
      break;
    case "tutorial":
      startTour();
      break;
    case "parttour":
      startTour("part");
      break;
    case "undo":
      if (typing) document.execCommand("undo");
      else undo();
      break;
    case "redo":
      if (typing) document.execCommand("redo");
      else redo();
      break;
    case "last-session":
      void reopenLastSession();
      break;
    case "open-example":
      void openExample(String(arg));
      break;
    case "default-part":
      if (state.mode.kind === "sketch") finishSketch(false);
      if (asm.open ? !asm.edited || !asm.asm!.instances.length || confirm("Open the default part? The assembly has changes that are not saved.") : !features().length || confirm("Open the default part? The current part is kept only if the part was saved.")) void loadDefaultPart();
      break;
    case "units":
      setUnits(arg === "in" ? "in" : "mm");
      break;
    case "magnet-filter":
      setMagnetFilter(String(arg));
      if (asm.open) asm.render();
      else renderPartInfo();
      break;
    case "identify-holes-import":
      localStorage.setItem(IDENTIFY_HOLES_KEY, arg ? "1" : "0");
      native?.setIdentifyHoles?.(!!arg); // the check mark of the menu, for a change made in the window
      break;
    case "middle-rolls":
      viewer.middleRolls = !!arg;
      localStorage.setItem(MIDDLE_ROLLS_KEY, arg ? "1" : "0");
      native?.setMiddleRolls?.(!!arg);
      break;
    case "identify-holes":
      if (!asm.active) void identifyHoles();
      break;
    case "view":
      if (arg === "params") toggleParams();
      else if (arg === "render") toggleQuickRender();
      else if (arg === "shadow") toggleShadow();
      else if (arg === "hardware") {
        // In an assembly: hide all hardware, or show all hardware again.
        if (!asm.active) toast("Hardware is shown and hidden in an assembly");
        else {
          const pieces = asm.membersOf(HARDWARE_SET);
          if (!pieces.length) toast("No part of this assembly is marked as hardware. Find Purchased, in the Parts List panel, looks for hardware");
          else asm.setGroupHidden(HARDWARE_SET, !pieces.every((i) => i.hidden));
        }
      }
      else if (arg === "fit") viewer.fit();
      else viewer.view(arg);
      break;
  }
}
