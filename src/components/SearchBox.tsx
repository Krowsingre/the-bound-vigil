// One search box for every list in TBV (consistency audit, 3 December): the
// same look, TBV's own X whenever something is typed (the web view's own only
// shows while the pointer is over the box, and not at all on iPhone), and
// Escape clears what's typed before it closes anything.

import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes } from "react";
import { Icon } from "./Icon";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> & {
  value: string;
  onValue: (value: string) => void;
  /** Classes for the box around the field (its place in a row); the field keeps `className`. */
  boxClassName?: string;
  /** Visible alternative to the usual X when a nearby X closes the search panel. */
  clearLabel?: string;
};

export const SearchBox = forwardRef<HTMLInputElement, Props>(function SearchBox({ value, onValue, onKeyDown, boxClassName, clearLabel, ...field }, ref) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current as HTMLInputElement);
  return (
    <span className={`search-box${clearLabel ? " search-box--text-clear" : ""}${boxClassName ? ` ${boxClassName}` : ""}`}>
      <input
        {...field}
        ref={input}
        type="search"
        value={value}
        onChange={(e) => onValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            onValue("");
            return;
          }
          onKeyDown?.(e);
        }}
      />
      {value && (
        <button
          type="button"
          className="search-clear search-box-clear"
          aria-label="Clear search"
          title="Clear search"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onValue("");
            input.current?.focus();
          }}
        >
          {clearLabel ?? <Icon name="close" size={14} />}
        </button>
      )}
    </span>
  );
});
