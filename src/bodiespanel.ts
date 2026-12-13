// Bodies: the list of the bodies of the part, the body choices of a feature, and Combine, Split Body and Delete
// Bodies.
import type { Feature } from "./model.ts";
import { newId, nextName } from "./model.ts";
import { h, ICONS } from "./util.ts";
import { checkField } from "./fields.ts";
import { $, addFeature, asm, edit, features, state, toast, viewer } from "./app.ts";

/** The ids of the bodies a feature starts from. */
export function bodiesBefore(featureId: string): string[] {
  return state.result?.bodiesBefore?.[featureId] ?? [];
}

/** The name of a body: the one it was given, or Body 1, Body 2, ... in the order the bodies first appear. */
export function bodyName(id: string): string {
  const given = state.doc.bodyNames?.[id];
  if (given) return given;
  const seen: string[] = [];
  const see = (ids: string[]) => ids.forEach((b) => seen.includes(b) || seen.push(b));
  for (const f of features()) see(state.result?.bodiesBefore?.[f.id] ?? []);
  see((state.result?.bodies ?? []).map((b) => b.id));
  return `Body ${Math.max(0, seen.indexOf(id)) + 1}`;
}

/** A list of bodies to tick; at least `min` stay ticked. */
export function bodyChecks(label: string, pool: string[], get: () => string[], set: (ids: string[]) => void, min: number): HTMLElement {
  const box = h("div", { class: "field stack" }, h("label", {}, label));
  const list = h("div", { class: "bodychecks" });
  for (const id of pool) {
    list.append(
      checkField(bodyName(id), () => get().includes(id), (on) => {
        const next = pool.filter((b) => (b === id ? on : get().includes(b)));
        if (next.length >= min) set(next);
      }),
    );
  }
  box.append(list);
  return box;
}

/** On an add, New body; on a cut or a hole, which bodies it works on (with more than one body). */
export function bodyFields(el: HTMLElement, f: Feature): void {
  if (f.type !== "extrude" && f.type !== "revolve" && f.type !== "rib" && f.type !== "sweep" && f.type !== "loft" && f.type !== "sheet" && f.type !== "import" && f.type !== "hole") return;
  const pool = bodiesBefore(f.id);
  const cut = f.type === "hole" || (f.type !== "sheet" && f.type !== "import" && f.type !== "rib" && f.op === "cut");
  if (cut) {
    if (pool.length < 2) return;
    el.append(bodyChecks("Bodies", pool, () => f.bodies ?? pool, (ids) => edit(() => (f.bodies = ids.length === pool.length ? undefined : ids)), 1));
    return;
  }
  // The first solid of a part has no body to stand apart from.
  const k = features().indexOf(f);
  const solidBefore = features().slice(0, k).some((g) => ["extrude", "revolve", "rib", "sweep", "loft", "sheet", "import"].includes(g.type) && (g as { op?: string }).op !== "cut");
  if (!solidBefore) return;
  const box = checkField("New body", () => !!f.newBody, (v) => edit(() => (f.newBody = v || undefined)));
  box.title = "Keep the result as a body of its own, apart from the bodies it meets. Without it, the result joins every body it touches";
  el.append(box);
}

let hoverBody: string | null = null;
let pickedBody: string | null = null;
let renamingBody: { id: string; draft: string } | null = null;

/** The list of bodies in the left panel, for a part of two bodies or more. */
export function renderBodies(): void {
  const el = $("bodies");
  const list = state.result?.bodies;
  if (asm.active || !list || list.length < 2) {
    el.hidden = true;
    el.innerHTML = "";
    pickedBody = hoverBody = null;
    viewer.setBodyHighlight([]);
    return;
  }
  if (pickedBody && !list.some((b) => b.id === pickedBody)) pickedBody = null;
  el.hidden = false;
  el.innerHTML = "";
  el.append(h("div", { class: "panel-title" }, h("span", {}, "Bodies"), h("span", { class: "count" }, String(list.length))));
  const shine = () => {
    const id = hoverBody ?? pickedBody;
    viewer.setBodyHighlight((list.find((b) => b.id === id)?.faces ?? []).map((i) => state.result!.faces[i].id));
  };
  const box = h("div", { class: "bodylist" });
  for (const b of list) {
    const typing = renamingBody?.id === b.id;
    let name: HTMLElement;
    if (typing) {
      const input = h("input", { class: "rename", value: renamingBody!.draft, spellcheck: false, "aria-label": "Name of the body" }) as HTMLInputElement;
      let done = false;
      const finish = (keep: boolean) => {
        if (done) return;
        done = true;
        const v = input.value.trim();
        renamingBody = null;
        if (keep && v && v !== bodyName(b.id)) edit(() => ((state.doc.bodyNames ??= {})[b.id] = v));
        else renderBodies();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") finish(true);
        else if (ev.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
      for (const type of ["pointerdown", "click", "dblclick"]) input.addEventListener(type, (ev) => ev.stopPropagation());
      name = input;
    } else name = h("span", { class: "name" }, bodyName(b.id));
    box.append(
      h(
        "div",
        {
          class: `row${b.id === pickedBody ? " selected" : ""}`,
          "data-body": b.id,
          onpointerenter: () => { hoverBody = b.id; shine(); },
          onpointerleave: () => { hoverBody = null; shine(); },
          onclick: () => { if (!typing) { pickedBody = pickedBody === b.id ? null : b.id; renderBodies(); } },
          ondblclick: () => { if (!typing) { renamingBody = { id: b.id, draft: bodyName(b.id) }; renderBodies(); } },
        },
        h("span", { html: ICONS.extrude.replace("<svg", '<svg class="ficon"') }),
        name,
      ),
    );
  }
  el.append(box);
  const input = el.querySelector<HTMLInputElement>("input.rename");
  if (input) {
    input.focus();
    input.select();
  }
  shine();
}

/** Combine: bodies added together, cut away, or kept where they overlap (Tools menu). */
export function toolCombine(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  if (ids.length < 2) {
    toast("The part has one body");
    return;
  }
  addFeature({ id: newId("cb"), type: "combine", name: nextName(features(), "Combine"), op: "add", target: ids[0], tools: [ids[1]] });
}

/** Split Body: a body cut in two by a plane (Tools menu); the plane or a face is changed in the panel. */
export function toolSplitBody(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  addFeature({ id: newId("sp"), type: "splitbody", name: nextName(features(), "Split Body"), ...(ids.length ? { body: ids[0] } : {}), at: { kind: "base", name: "XY" } });
}

/** Delete Bodies: bodies removed from the part, or every body but the picked ones (Tools menu). */
export function toolDeleteBodies(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  if (ids.length < 2) {
    toast("The part has one body");
    return;
  }
  addFeature({ id: newId("db"), type: "deletebodies", name: nextName(features(), "Delete Bodies"), bodies: [ids[ids.length - 1]] });
}
