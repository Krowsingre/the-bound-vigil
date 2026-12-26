import { useEffect, useState } from "react";
import { api, isIOS, isWindows } from "../api";
import { useToast } from "../components/Toast";
import {
  COME_BACK,
  LINKS_OPEN,
  DEFAULT_HOME,
  lowerFor,
  onBrowserPrefs,
  PROTECTION_LEVELS,
  REDIRECT_MODES,
  redirectHost,
  type RedirectMode,
  protectionOf,
  readBrowserPrefs,
  resetSite,
  SEARCH_ENGINES,
  sitesWithSettings,
  zoomLabel,
  writeBrowserPrefs,
  type BrowserPrefs,
  type ComeBack,
  type LinksOpen,
  type ProtectionLevel,
  type SearchEngine,
} from "../browse/browserPrefs";
import { ProvidersList } from "./ProvidersList";
import { Columns, Row, Section, SectionGroup, Select, Toggle, useDeskPrefs } from "./controls";
import { temporaryDownloads } from "../browse/browserDownloads";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DiscoverBackgroundPicker } from "../browse/DiscoverBackground";
import { clearHistory, HISTORY_KEEPS, trimHistory, type HistoryKeep } from "../browse/browserHistory";
import { NOT_AN_ADDRESS, webAddress } from "../lib/webAddress";

/** Tells an open browser about a change to protection; it's read afresh when the browser next opens anyway. */
const protect = (prefs: BrowserPrefs) => void api.browserProtect(protectionOf(prefs)).catch(() => undefined);

/** Discover's browser: what it searches with, where it starts, what it blocks, and what happens to downloads. */
export function BrowserTab() {
  const toast = useToast();
  const desk = useDeskPrefs();
  const [prefs, setPrefs] = useState(readBrowserPrefs);
  const [home, setHome] = useState(prefs.home);
  const [redirectSite, setRedirectSite] = useState("");
  const [clearing, setClearing] = useState(false);
  const [cleanup, setCleanup] = useState<{ files: number; bytes: number } | null>(null);
  const [working, setWorking] = useState(false);
  const manageTemporary = async (remove: boolean) => {
    setWorking(true);
    try {
      const result = await temporaryDownloads(remove);
      if (remove) {
        setCleanup(null);
        toast(result.failed ? `Couldn't remove ${result.failed} temporary entries.` : "Temporary files removed.");
      } else if (result.files || result.failed) setCleanup(result);
      else toast("There are no temporary files to remove.");
    } catch (error) { toast(String(error)); }
    finally { setWorking(false); }
  };
  const chooseDownloadFolder = async () => {
    try {
      const downloadFolder = await api.chooseFolder("Choose where to save Discover downloads", prefs.downloadFolder);
      if (downloadFolder) writeBrowserPrefs({ downloadFolder, askDownloadFolder: false });
    } catch (error) { toast(String(error)); }
  };
  useEffect(() => onBrowserPrefs(() => setPrefs(readBrowserPrefs())), []);
  useEffect(() => setHome(prefs.home), [prefs.home]);

  const saveHome = () => {
    const text = home.trim();
    if (!text) return setHome(prefs.home);
    const address = webAddress(text);
    if (!address) {
      toast(NOT_AN_ADDRESS);
      return setHome(prefs.home);
    }
    if (address !== prefs.home) {
      writeBrowserPrefs({ home: address });
      toast("Your home page is saved.");
    }
  };

  const side = (
    <>
      <SectionGroup id="media" title="Downloads and media" lede="Ebooks you download, and sound that keeps playing." holds={["downloads", "playing"]} collapsible={desk}>
        <Section id="downloads" title="Downloads" lede="Ebooks you download in Discover.">
          <Toggle
            label="Add ebooks to the library without asking"
            hint="Off: TBV asks whether to add each ebook or keep it in Downloads."
            checked={prefs.addWithoutAsking}
            onChange={(addWithoutAsking) => writeBrowserPrefs({ addWithoutAsking })}
          />
          <Row label="Download to" hint={prefs.askDownloadFolder ? "Ask every time" : prefs.downloadFolder ?? "Downloads (TBV default)"}>
            <button type="button" className="btn btn-quiet btn-small" onClick={() => void chooseDownloadFolder()}>Choose folder</button>
            <button type="button" className="btn btn-quiet btn-small" onClick={() => writeBrowserPrefs({ downloadFolder: null, askDownloadFolder: false })}>Reset to TBV default</button>
          </Row>
          <Toggle label="Ask where to save each download" checked={prefs.askDownloadFolder}
            onChange={(askDownloadFolder) => writeBrowserPrefs({ askDownloadFolder })} />
          <Toggle label="Delete temporary files when removing downloads from history"
            hint="Files saved to your download folder and books in your library stay where they are."
            checked={prefs.deleteTemporaryWithHistory}
            onChange={(deleteTemporaryWithHistory) => writeBrowserPrefs({ deleteTemporaryWithHistory })} />
          <Row label="Temporary files">
            <button type="button" className="btn btn-quiet btn-small" disabled={working} onClick={() => void manageTemporary(false)}>Remove all temporary files</button>
          </Row>
          {cleanup && <ConfirmDialog title="Remove temporary files?"
            body={`${cleanup.files} files (${(cleanup.bytes / 1024 / 1024).toFixed(1)} MB). Active transfers and imports are skipped.`}
            confirm="Remove" onCancel={() => setCleanup(null)}
            onConfirm={() => { if (!working) void manageTemporary(true); }} />}
        </Section>
        <Section id="playing" title="Videos and sound" lede="What happens to a video or music playing in Discover when you go to another page.">
          <Toggle
            label="Keep playing after leaving Discover"
            hint="Off: videos and sound pause when you leave Discover."
            checked={prefs.keepPlaying}
            onChange={(keepPlaying) => writeBrowserPrefs({ keepPlaying })}
          />
          <Toggle
            label="Picture in picture comes back to its tab"
            hint="When you bring a popped-out video back to full size, TBV goes to Nexus and the tab it's playing in."
            checked={prefs.pipReturn}
            onChange={(pipReturn) => writeBrowserPrefs({ pipReturn })}
          />
          <Toggle
            label="Keep videos playing in the background"
            hint={isIOS
              ? "When TBV goes to the background, a playing video pops out into Picture in picture. With the screen locked, its sound goes on. Some sites still stop."
              : "When TBV is minimized or the screen locks, videos go on playing. Some sites still stop."}
            checked={prefs.backgroundPlay}
            onChange={(backgroundPlay) => {
              writeBrowserPrefs({ backgroundPlay });
              void api.browserKeepPlaying(backgroundPlay).catch(() => undefined);
            }}
          />
        </Section>
      </SectionGroup>
      <Section id="typing" title="Typing on sites" lede="How typing works in a site's own search boxes and text boxes." collapsible={desk}>
        <Toggle
          label="Tab doesn't fill in a site's suggestions"
          hint="On: a site's search box never hears Tab, so Tab just moves to the next thing on the page. Pick a suggestion with the arrow keys or by tapping it."
          checked={prefs.quietTab}
          onChange={(quietTab) => {
            writeBrowserPrefs({ quietTab });
            void api.browserTabKeys(quietTab).catch(() => undefined);
          }}
        />
        {isWindows && (
          <>
            <Toggle
              label="Remember what I type in forms"
              hint="On: sites' boxes suggest names, addresses and searches you've typed before. Off: nothing pops up while you type. Saved passwords aren't affected."
              checked={prefs.formMemory}
              onChange={(formMemory) => {
                writeBrowserPrefs({ formMemory });
                void api.browserFormMemory(formMemory).catch(() => undefined);
              }}
            />
            <Row label="Saved form entries" hint="What Nexus remembered from forms. Saved passwords stay.">
              <button type="button" className="btn btn-quiet btn-small" onClick={() => {
                void api.browserClearForms().then(() => toast("Saved form entries cleared."), (error) => toast(String(error)));
              }}>Clear saved form entries</button>
            </Row>
          </>
        )}
      </Section>
      <Section id="apps" title="Links for other apps" lede="Links that open another app, such as an email address or a phone number." collapsible={desk}>
        <Toggle
          label="Ask before opening other apps"
          hint="Off: they open straight away."
          checked={prefs.askApps}
          onChange={(askApps) => writeBrowserPrefs({ askApps })}
        />
      </Section>
    </>
  );
  return (
    <Columns side={side}>
      <Section id="redirects" title="Website redirects" lede="Choose what Discover does when a site automatically sends you to another page. Trusted sites can redirect under any mode." collapsible={desk}>
        <Row label="Automatic redirects">
          <Select label="Automatic redirects" value={prefs.redirects} options={REDIRECT_MODES}
            onChange={(redirects: RedirectMode) => protect(writeBrowserPrefs({ redirects }))} />
        </Row>
        <form onSubmit={(event) => {
          event.preventDefault();
          const host = redirectHost(redirectSite);
          if (!host) return toast("Enter a website host.");
          protect(writeBrowserPrefs({ redirectAllowlist: [...new Set([...prefs.redirectAllowlist, host])] }));
          setRedirectSite("");
        }}>
          <label>Allow redirects from <input value={redirectSite} placeholder="example.com" onChange={(event) => setRedirectSite(event.target.value)} /></label>
          <button type="submit" className="btn btn-quiet btn-small">Add site</button>
        </form>
        {prefs.redirectAllowlist.map((host) => (
          <Row key={host} label={host}>
            <button type="button" className="btn btn-quiet btn-small" aria-label={"Remove " + host}
              onClick={() => protect(writeBrowserPrefs({ redirectAllowlist: prefs.redirectAllowlist.filter((site) => site !== host) }))}>Remove</button>
          </Row>
        ))}
      </Section>
      <SectionGroup id="start" title="Start and search" lede="What Discover opens to and how it searches." holds={["search", "home"]} collapsible={desk}>
        <Section id="search" title="Searching" lede="Words typed into Discover's address box that aren't a web address are searched for.">
          <Toggle
            label="Suggest from history and bookmarks while typing"
            hint="Also your sigils and open tabs. Everything comes from this device, so nothing you type is sent anywhere."
            checked={prefs.suggest}
            onChange={(suggest) => writeBrowserPrefs({ suggest })}
          />
          <Row label="Search engine">
            <Select<SearchEngine>
              label="Search engine"
              value={prefs.search}
              options={SEARCH_ENGINES.map((e) => ({
                value: e.value,
                label: e.label,
              }))}
              onChange={(search) => writeBrowserPrefs({ search })}
            />
          </Row>
          <Row
            label="Metadata / services providers"
            hint="Where TBV finds book details, covers, series and new books. Hardcover is always here; add any other site by its address. The one picked is used for Search on. %s marks the title and author."
            stack
          >
            <ProvidersList />
          </Row>
        </Section>
        <Section id="home" title="Home page" lede="Where new tabs start, and where Discover's home button goes.">
          <Row label="Start with">
            <Select<"start" | "site">
              label="Start with"
              value={prefs.startPage ? "start" : "site"}
              options={[
                { value: "start", label: "Discover start page" },
                { value: "site", label: "A website" },
              ]}
              onChange={(v) => writeBrowserPrefs({ startPage: v === "start" })}
            />
          </Row>
          <Toggle
            label="Show the Home button"
            hint="In the top bar, left of Back, on a computer and on an iPad held sideways."
            checked={prefs.homeButton}
            onChange={(homeButton) => writeBrowserPrefs({ homeButton })}
          />
          <Toggle
            label="Show Recent Sites on the start page"
            hint={prefs.historyOn ? "The sites you visited last, from History." : "History is off, so there are none to show."}
            checked={prefs.showRecent}
            disabled={!prefs.startPage}
            onChange={(showRecent) => writeBrowserPrefs({ showRecent })}
          />
          <Row label="Start page background" hint="A picture behind the start page, on this device. It stops at the scroll bar." stack>
            <DiscoverBackgroundPicker value={prefs.background} onError={toast} />
          </Row>
          {!prefs.startPage && (
            <label className="field">
              <span>Home page</span>
              <input
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                value={home}
                aria-label="Home page"
                onChange={(e) => setHome(e.target.value)}
                onBlur={saveHome}
                onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
              />
            </label>
          )}
          {!prefs.startPage && (
            <div className="connection-actions">
              <button
                type="button"
                className="btn btn-quiet"
                disabled={prefs.home === DEFAULT_HOME}
                onClick={() => (writeBrowserPrefs({ home: DEFAULT_HOME }), toast("Your home page is Project Gutenberg again."))}
              >
                Use Project Gutenberg
              </button>
            </div>
          )}
          <Row label="Coming back to Discover" hint="Starting at the home page closes your other tabs.">
            <Select<ComeBack>
              label="Coming back to Discover"
              value={prefs.comeBack}
              options={COME_BACK}
              onChange={(comeBack) => writeBrowserPrefs({ comeBack })}
            />
          </Row>
          <Row label="Websites from Sanctum's sigils" hint="Opened in Discover.">
            <Select<LinksOpen>
              label="Websites from Sanctum's sigils"
              value={prefs.linksOpen}
              options={LINKS_OPEN}
              onChange={(linksOpen) => writeBrowserPrefs({ linksOpen })}
            />
          </Row>
        </Section>
      </SectionGroup>
      <Section id="history" title="History" lede="Pages visited and words searched for in Discover. Open it from Discover's ••• menu. To have the same history on every device, turn on Sync Discover history in Attunement › Sync & Backup." collapsible={desk}>
        <Toggle label="Keep a history of pages visited" checked={prefs.historyOn} onChange={(historyOn) => writeBrowserPrefs({ historyOn })} />
        <Toggle
          label="Keep searches too"
          hint="Words typed into the address box that aren't a web address."
          checked={prefs.historySearches}
          disabled={!prefs.historyOn}
          onChange={(historySearches) => writeBrowserPrefs({ historySearches })}
        />
        <Row label="Keep history for">
          <Select<HistoryKeep>
            label="Keep history for"
            value={prefs.historyKeep}
            options={HISTORY_KEEPS.map((k) => ({ value: k.value, label: k.label }))}
            onChange={(historyKeep) => {
              writeBrowserPrefs({ historyKeep });
              trimHistory(historyKeep);
            }}
          />
        </Row>
        <Row label="Clear history" hint="Bookmarks, tabs and site sign-ins stay.">
          <button type="button" className="btn btn-quiet" onClick={() => setClearing(true)}>
            Clear history
          </button>
        </Row>
        {clearing && (
          <ConfirmDialog
            title="Clear all history?"
            body="Every page and search goes from Discover's history."
            confirm="Clear"
            danger
            onCancel={() => setClearing(false)}
            onConfirm={() => {
              clearHistory();
              setClearing(false);
              toast("Discover's history is cleared.");
            }}
          />
        )}
      </Section>
      <SectionGroup id="privacy" title="Privacy and sites" lede="What Discover blocks, choices made for single sites, and what sites keep." holds={["protection", "sites", "sitedata"]} collapsible={desk}>
        <Section id="protection" title="Protection" lede="What Discover blocks on the websites you visit. A site that won't work properly can have its protection lowered from its Site information sheet (the lock in the address box).">
          <Row label="Protection" hint={PROTECTION_LEVELS.find((p) => p.value === prefs.protection)?.hint}>
            <Select<ProtectionLevel>
              label="Protection"
              value={prefs.protection}
              options={PROTECTION_LEVELS.map((p) => ({ value: p.value, label: p.value === "strict" ? `${p.label} (recommended)` : p.label }))}
              onChange={(protection) => protect(writeBrowserPrefs({ protection }))}
            />
          </Row>
          {prefs.lowered.length > 0 && (
            <>
              <p className="muted">Sites with protection lowered:</p>
              {prefs.lowered.map((site) => (
                <Row key={site} label={site}>
                  <button type="button" className="btn btn-quiet" onClick={() => protect(lowerFor(site, false))}>
                    Restore protection
                  </button>
                </Row>
              ))}
            </>
          )}
        </Section>
        <Section id="sites" title="Sites with their own settings" lede="Choices made for one site from its Site information sheet (the lock in the address box).">
          {sitesWithSettings(prefs).length === 0 ? (
            <p className="muted">None yet. Every site uses the choices above.</p>
          ) : (
            sitesWithSettings(prefs).map((site) => {
              const own = prefs.sites[site] ?? {};
              const what = [
                prefs.lowered.includes(site) && "Protection lowered",
                own.zoom && `Zoom ${zoomLabel(own.zoom)}`,
                own.desktop && isIOS && "Desktop version",
              ].filter(Boolean);
              return (
                <Row key={site} label={site} hint={what.join(" · ") || undefined}>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    onClick={() => {
                      protect(resetSite(site));
                      toast(`${site} is back to the usual settings.`);
                    }}
                  >
                    Reset
                  </button>
                </Row>
              );
            })
          )}
        </Section>
        <Section id="sitedata" title="Site data" lede="Cookies and saved logins from websites you've visited in Discover. TBV's own data isn't touched.">
          <Toggle
            label="Clear cookies and site data each time TBV starts"
            hint="You'll be signed out of every website each time. Bookmarks, History and tabs stay."
            checked={prefs.clearOnStart}
            onChange={(clearOnStart) => writeBrowserPrefs({ clearOnStart })}
          />
          <Row label="Clear cookies and site data" hint="You'll be signed out of every website in Discover.">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() =>
                void api
                  .browserClear()
                  .then(() => toast("Every site's cookies and data are cleared."))
                  .catch((e: unknown) => toast(String(e)))
              }
            >
              Clear
            </button>
          </Row>
        </Section>
      </SectionGroup>
    </Columns>
  );
}
