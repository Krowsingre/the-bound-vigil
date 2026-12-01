// Discover › Commune: bringing books, documents and audiobooks in from your
// servers, Grimoire, Audiobookshelf and Kobo. No icon by the name and no row
// of buttons above the cards (embre, 19 November).
//
// On a computer (embre, 30 November): two columns of cards, each only as tall
// as what it holds, so the page fits without scrolling: Servers and
// Audiobookshelf on the left, Grimoire and Kobo on the right. On a phone, an
// iPhone's own grouped list, like Attunement's.
import { isHome, isWeb } from "../api";
import { useNarrow } from "../lib/useNarrow";
import { AtPage, AttunePhone } from "../settings/attune";
import { AudiobookshelfSection } from "../settings/AudiobookshelfSection";
import { LocalSendSection } from "../settings/LocalSendSection";
import { ServersCard } from "../settings/ServersTab";
import { DiscoverHeader } from "./DiscoverPage";
import { KoboSection } from "./KoboSection";

export function Geas({ onOpenWeb }: { onOpenWeb?: (url: string) => void }) {
  const phone = useNarrow() && !isWeb && !isHome;
  if (phone)
    return (
      <div className="settings-page at-ios-page geas-ios">
        <div className="at-ios-nav">
          <span />
          <h1 className="at-ios-title">Commune</h1>
          <span />
        </div>
        <div className="settings-body attune at-ios-body">
          <AttunePhone.Provider value={true}>
            <AtPage>
              <ServersCard />
              <LocalSendSection />
              <AudiobookshelfSection />
              <KoboSection onOpenWeb={onOpenWeb} />
            </AtPage>
          </AttunePhone.Provider>
        </div>
      </div>
    );
  return (
    <div className="discover-page geas-page">
      <DiscoverHeader
        title="Commune"
        caption="Transfers"
        about="Bring books, documents and audiobooks in from your servers. What TBV can open is added to your Archive or Resonance."
      />
      <div className="geas-grid">
        <div className="geas-col">
          <ServersCard />
          <AudiobookshelfSection />
        </div>
        <div className="geas-col">
          <LocalSendSection />
          <KoboSection onOpenWeb={onOpenWeb} />
        </div>
      </div>
    </div>
  );
}
