import type { ReactNode } from "react";
import "../styles/mobile-reading-room.css";

type MobileReadingRoomProps = {
  hero: ReactNode;
  progress: ReactNode;
  recent: ReactNode;
  discover: ReactNode;
  activity: ReactNode;
  /** A phone held sideways: two columns (embre's concepts, 18 December). */
  sideways?: boolean;
};

/** Mobile Sanctum's layout only. Data, navigation and disclosure state live in the shared sections. */
export function MobileReadingRoom({ hero, progress, recent, discover, activity, sideways }: MobileReadingRoomProps) {
  return (
    <div className={`home home-phone home-reading-room${sideways ? " is-sideways" : ""}`}>
      {hero}
      {progress && <div className="reading-room-band reading-room-progress">{progress}</div>}
      <div className="reading-room-band reading-room-recent">{recent}</div>
      <div className="reading-room-band reading-room-discover">{discover}</div>
      {activity && (
        <div className="reading-room-utility">
          {activity}
        </div>
      )}
    </div>
  );
}
