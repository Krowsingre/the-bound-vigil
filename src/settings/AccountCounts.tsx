// Attunement › Account: the library's counts, once on Archive and Resonance
// (moved here by embre, 28 November, to give Archive's pages a third row).

import { useEffect, useState } from "react";
import { api } from "../api";
import type { ItemKind, ShelfCounts } from "../api/types";
import { Spent, Stat } from "../home/ReadingActivity";
import { useTimeSpent } from "../home/useTimeSpent";
import { AtSection } from "./attune";

function useCounts(kind: ItemKind): ShelfCounts | null {
  const [counts, setCounts] = useState<ShelfCounts | null>(null);
  useEffect(() => {
    let current = true;
    void api
      .getLibrary({ kind, shelf: "all", sort: "recently_added", search: null, formats: [], location: null, audioType: kind === "audiobooks" ? "audiobook" : null, page: 0, pageSize: 1 })
      .then((page) => current && setCounts(page.counts), () => undefined);
    return () => {
      current = false;
    };
  }, [kind]);
  return counts;
}

export function AccountCounts() {
  const books = useCounts("books");
  const audio = useCounts("audiobooks");
  const spent = useTimeSpent();
  return (
    <>
      {books && (
        <AtSection id="account-archive" title="Archive">
          <div className="stats stats-5 library-stats">
            <Stat icon="circleProgress" value={books.inProgress} label="In progress" />
            <Stat icon="checkCircle" value={books.read} label="Read" />
            <Stat icon="circle" value={books.unread} label="Unread" />
            <Stat icon="bookOpen" value={books.all} label="Total" />
            {spent && <Stat icon="clock" value={<Spent seconds={spent.read} />} label="Time read" />}
          </div>
        </AtSection>
      )}
      {audio && audio.all > 0 && (
        <AtSection id="account-resonance" title="Resonance">
          <div className="stats stats-5 library-stats">
            <Stat icon="circleProgress" value={audio.inProgress} label="In progress" />
            <Stat icon="checkCircle" value={audio.read} label="Read" />
            <Stat icon="circle" value={audio.unread} label="Unread" />
            <Stat icon="headphones" value={audio.all} label="Total" />
            {spent && <Stat icon="clock" value={<Spent seconds={spent.listen} />} label="Listened" />}
          </div>
        </AtSection>
      )}
    </>
  );
}
