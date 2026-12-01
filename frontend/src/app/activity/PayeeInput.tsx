import { forwardRef, useId, useImperativeHandle, useRef, useState } from "react";
import type { ComponentProps } from "react";

/**
 * A text box that suggests past payees, but only while you type. Nothing opens on focus,
 * and the list closes on a pick, on Escape, on an exact match, or when you leave the box.
 */
export const PayeeInput = forwardRef<
  HTMLInputElement,
  Omit<ComponentProps<"input">, "onChange" | "list"> & {
    suggestions: string[];
    onText: (text: string) => void;
  }
>(function PayeeInput({ suggestions, onText, defaultValue, onKeyDown, onBlur, ...rest }, ref) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!);
  const [text, setText] = useState(String(defaultValue ?? ""));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const id = useId();

  const needle = text.trim().toLowerCase();
  const matches = needle
    ? suggestions
        .filter((name) => name.toLowerCase().includes(needle) && name.toLowerCase() !== needle)
        .sort((a, b) => Number(!a.toLowerCase().startsWith(needle)) - Number(!b.toLowerCase().startsWith(needle)))
        .slice(0, 6)
    : [];
  const showing = open && matches.length > 0;

  function change(next: string, keepOpen: boolean) {
    setText(next);
    setOpen(keepOpen);
    setActive(-1);
    onText(next);
  }

  return (
    <span className="suggest">
      <input
        {...rest}
        ref={input}
        value={text}
        autoComplete="off"
        role="combobox"
        aria-expanded={showing}
        aria-controls={id}
        aria-autocomplete="list"
        aria-activedescendant={showing && active >= 0 ? `${id}-${active}` : undefined}
        onChange={(event) => change(event.target.value, true)}
        onBlur={(event) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (showing && event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(matches.length - 1, index + 1));
          } else if (showing && event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(-1, index - 1));
          } else if (showing && event.key === "Enter" && active >= 0) {
            event.preventDefault();
            change(matches[active], false);
          } else if (showing && event.key === "Escape") {
            // Close the list only; the page's own Escape (cancel a correction) waits for the next press.
            event.stopPropagation();
            setOpen(false);
          }
          onKeyDown?.(event);
        }}
      />
      {showing && (
        <ul className="suggest-list" id={id} role="listbox">
          {matches.map((name, index) => (
            <li
              key={name}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              // Pick before the box loses focus, so the click lands.
              onMouseDown={(event) => {
                event.preventDefault();
                change(name, false);
              }}
            >
              {name}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
});
