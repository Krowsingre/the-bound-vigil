import type { ReactNode } from "react";
import "../styles/mobile-reading-room.css";

type MobileReadingRoomProps = {
  hero: ReactNode;
  progress: ReactNode;
  recent: ReactNode;
  discover: ReactNode;
  activity: ReactNode;
  missing: ReactNode;
};

/** Mobile Sanctum's layout only. Data, navigation and disclosure state live in the shared sections. */
export function MobileReadingRoom({ hero, progress, recent, discover, activity, missing }: MobileReadingRoomProps) {
  return (
    <div className="home home-phone home-reading-room">
      {hero}
      {progress && <div className="reading-room-band reading-room-progress">{progress}</div>}
      <div className="reading-room-band reading-room-recent">{recent}</div>
      <div className="reading-room-band reading-room-discover">{discover}</div>
      {(activity || missing) && (
        <div className="reading-room-utility">
          {activity}
          {missing}
        </div>
      )}
    </div>
  );
}
