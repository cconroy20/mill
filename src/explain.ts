/**
 * The "i" button of a panel header. It shows or hides the paragraphs of explanation of the panel, which carry the
 * class "explain"; the panel holds the class "hide-explain" while they are hidden. The choice is kept in
 * localStorage under `mill-explain-<name>`, and the explanations start hidden.
 */
export function explainButton(name: string, panel: HTMLElement): HTMLButtonElement {
  const key = `mill-explain-${name}`;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn icon explain-btn";
  btn.dataset.key = `explain-${name}`;
  btn.title = "Show or hide the explanations";
  btn.setAttribute("aria-label", "Explanations");
  btn.textContent = "i";
  const paint = (on: boolean) => {
    panel.classList.toggle("hide-explain", !on);
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", String(on));
  };
  let on = false;
  try {
    on = localStorage.getItem(key) === "1";
  } catch {
    // No storage: the explanations stay hidden.
  }
  paint(on);
  btn.addEventListener("click", () => {
    on = !on;
    paint(on);
    try {
      localStorage.setItem(key, on ? "1" : "0");
    } catch {
      // The choice lasts until the window closes.
    }
  });
  return btn;
}
