import { h } from "./util.ts";

/** A question for the user: the message, a line of detail, the buttons in order, the button Enter presses and the button Escape presses. */
export interface AskOptions {
  message: string;
  detail?: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

/**
 * Ask a question in a box over the window, the browser form of a message box. The buttons stand from right to left
 * in the order given, as in a message box of the Mac, so the default button is at the right. Keys go to the box
 * while the box is open. Resolves to the index of the button pressed.
 */
export function askBox(o: AskOptions): Promise<number> {
  return new Promise((resolve) => {
    const buttons = o.buttons.map((label, k) => h("button", { class: `btn${k === o.defaultId ? " primary" : ""}`, "data-k": String(k), onclick: () => done(k) }, label));
    const box = h("div", { class: "askbox", role: "alertdialog", "aria-modal": "true", "aria-label": o.message },
      h("p", { class: "askmsg" }, o.message),
      o.detail ? h("p", { class: "askdetail" }, o.detail) : null,
      h("div", { class: "askbtns" }, ...[...buttons].reverse()),
    );
    const overlay = h("div", { id: "askdlg", class: "ddlg-dim askdim" }, box);
    // Escape answers with the cancel button. Tab stays among the buttons. Enter and Space press the button in focus;
    // the shortcuts of the app wait until the box closes.
    const key = (ev: KeyboardEvent): void => {
      ev.stopPropagation();
      if (ev.key === "Escape") {
        ev.preventDefault();
        return done(o.cancelId);
      }
      if (ev.key === "Tab") {
        ev.preventDefault();
        const order = [...buttons].reverse();
        const k = order.indexOf(document.activeElement as HTMLButtonElement);
        order[(k + (ev.shiftKey ? order.length - 1 : 1) + order.length) % order.length].focus();
        return;
      }
      if (ev.key !== "Enter" && ev.key !== " ") ev.preventDefault();
    };
    const done = (k: number): void => {
      window.removeEventListener("keydown", key, true);
      overlay.remove();
      resolve(k);
    };
    window.addEventListener("keydown", key, true);
    document.body.append(overlay);
    buttons[o.defaultId]?.focus();
  });
}
