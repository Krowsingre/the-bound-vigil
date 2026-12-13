// Counts saves of books' details (Edit info, Find info online, Reset), so a
// panel built from them reads them again on its own (embre, 11 December).

import { useEffect, useState } from "react";
import { DETAILS_EDITED } from "./detailsEditedEvent";

export function useDetailsEdited(): number {
  const [edits, setEdits] = useState(0);
  useEffect(() => {
    const edited = () => setEdits((n) => n + 1);
    window.addEventListener(DETAILS_EDITED, edited);
    return () => window.removeEventListener(DETAILS_EDITED, edited);
  }, []);
  return edits;
}
