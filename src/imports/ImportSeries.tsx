import { useEffect, useRef, useState } from "react";
import { SuggestInput, useSuggestions } from "../details/Suggest";

/** Before importing several books chosen by hand (not dropped): an optional
 * series for all the new ones (embre, 30 November). Empty imports as usual. */
export function ImportSeriesDialog({ onImport, onCancel }: { onImport: (series: string) => void; onCancel: () => void }) {
  const [series, setSeries] = useState("");
  const all = useSuggestions("series");
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form
        ref={form}
        className="dialog import-series-dialog"
        role="dialog"
        aria-label="Import books"
        onSubmit={(e) => {
          e.preventDefault();
          onImport(series.trim());
        }}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      >
        <h2>Import books</h2>
        <label className="field">
          <span>Series</span>
          <SuggestInput value={series} onChange={setSeries} all={all} label="Series" />
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Import
          </button>
        </div>
      </form>
    </div>
  );
}

/** A .zip, .rar or .7z: its books are found inside on import. */
export const isArchive = (path: string) => /\.(zip|rar|7z)$/i.test(path);
