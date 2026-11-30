import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { SuggestInput, useSuggestions } from "../details/Suggest";

/** Before importing several books chosen by hand (not dropped): an optional
 * series for all the new ones, and an optional collection for all of them
 * (embre, 30 November). A collection you made by hand with that name gets the
 * books; any other name makes a new one. Empty imports as usual. */
export function ImportSeriesDialog({ onImport, onCancel }: { onImport: (series: string, collection: string) => void; onCancel: () => void }) {
  const [series, setSeries] = useState("");
  const [collection, setCollection] = useState("");
  const all = useSuggestions("series");
  const collections = useHandMadeCollections();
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
          onImport(series.trim(), collection.trim());
        }}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
      >
        <h2>Import books</h2>
        <label className="field">
          <span>Series</span>
          <SuggestInput value={series} onChange={setSeries} all={all} label="Series" />
        </label>
        <label className="field">
          <span>Collection</span>
          <SuggestInput value={collection} onChange={setCollection} all={collections} label="Collection" />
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

/** Names of the collections made by hand, which books can be put in. */
function useHandMadeCollections(): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    api.getCollectionsOverview().then(
      ({ collections }) => current && setNames(collections.filter((c) => c.kind !== "shelf" && !c.rules && c.id !== PREVIOUSLY_DELETED).map((c) => c.name)),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);
  return names;
}

/** Books deleted and brought back gather here; nothing is imported into it. */
const PREVIOUSLY_DELETED = "collection:previously_deleted";

/** A .zip, .rar or .7z: its books are found inside on import. */
export const isArchive = (path: string) => /\.(zip|rar|7z)$/i.test(path);
