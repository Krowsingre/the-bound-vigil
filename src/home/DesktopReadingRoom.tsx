import type { ReactNode } from "react";
import "../styles/desktop-reading-room.css";

interface DesktopReadingRoomProps {
  hero: ReactNode;
  goal: ReactNode;
  recent: ReactNode;
  progress: ReactNode;
  discover: ReactNode;
  sigils: ReactNode;
}

/** A desktop-only composition. All library actions/data stay with the shared Sanctum components. */
export function DesktopReadingRoom({ hero, goal, recent, progress, discover, sigils }: DesktopReadingRoomProps) {
  return (
    <div className="reading-room">
      <header className="rr-heading">
        <div className="rr-title-band">
          <h1>Sanctum</h1>
          <div className="rr-sigils">{sigils}</div>
        </div>
        {goal && <div className="rr-goal">{goal}</div>}
      </header>
      <div className="rr-grid">
        {(hero || progress) && <div className="rr-hero">{hero}</div>}
        {(hero || progress) && <div className="rr-progress">{progress}</div>}
        <div className="rr-recent">{recent}</div>
        <div className="rr-discover">{discover}</div>
      </div>
    </div>
  );
}
