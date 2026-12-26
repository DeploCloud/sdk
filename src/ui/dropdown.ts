import type { DropdownMessage } from "./protocol.js";

// Deplo refuses a longer list, and the select would never open.
const MAX_OPTIONS = 1000;
const OPENING_KEYS = new Set([" ", "Enter", "ArrowUp", "ArrowDown"]);

const groupOf = (option: HTMLOptionElement) =>
  option.parentElement?.tagName === "OPTGROUP"
    ? (option.parentElement as HTMLOptGroupElement)
    : undefined;

/** The text of its `<label>`, without the options of a `<select>` inside it. */
function labelOf(select: HTMLSelectElement): string {
  const label = select.labels?.[0]?.cloneNode(true) as HTMLLabelElement | undefined;
  label?.querySelector("select")?.remove();
  return label?.textContent?.trim() ?? "";
}

/**
 * Every plain `<select>` opens Deplo's dropdown instead of the browser's list. It stays the source of
 * truth: its value changes and it fires `input` and `change`. A page opts one out with `preventDefault()`.
 */
export function drawDropdowns(
  open: (message: Omit<DropdownMessage, "type" | "id">) => Promise<unknown>,
): void {
  const onOpen = async (event: MouseEvent | KeyboardEvent) => {
    const select = event.target as HTMLSelectElement;
    if (select?.tagName !== "SELECT" || event.defaultPrevented) return;
    if (select.disabled || select.multiple || select.size > 1) return;
    if ("key" in event) {
      if (!OPENING_KEYS.has(event.key) || event.ctrlKey || event.metaKey) return;
    } else if (event.button !== 0) return;
    const options = [...select.options].filter((o) => !o.hidden);
    if (options.length > MAX_OPTIONS) return;
    event.preventDefault();

    const { x, y, width, height } = select.getBoundingClientRect();
    const picked = await open({
      options: options.map((o) => {
        const group = groupOf(o);
        return {
          label: o.label,
          ...(o.disabled || group?.disabled ? { disabled: true } : {}),
          ...(group ? { group: group.label } : {}),
        };
      }),
      selected: options.findIndex((o) => o.selected),
      label: select.getAttribute("aria-label") ?? labelOf(select),
      rect: { x, y, width, height },
    });
    // The browser forgot the page's focus while it was in the panel. On a touch screen focus alone
    // opens the native picker.
    if (!matchMedia("(pointer: coarse)").matches) select.focus();
    const option = typeof picked === "number" ? options[picked] : undefined;
    if (!option || option.selected) return;
    option.selected = true;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  document.addEventListener("mousedown", onOpen);
  document.addEventListener("keydown", onOpen);
}
