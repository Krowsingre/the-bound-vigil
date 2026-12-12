import { useEffect, useState } from "react";
import { BookCover } from "../components/BookCover";
import { Icon, type IconName } from "../components/Icon";
import { HIGHLIGHT_COLORS, parseSettings, SETTINGS_KEY, type ReaderSettings } from "../reader/settings";
import {
  customColors,
  isDark,
  PRIVACY_SHORTCUT,
  useAppSettings,
  useSystemDark,
  SCALES,
  type AdaptiveBase,
  type InterfaceDensity,
  type InterfaceFont,
  type InterfaceScale,
  type SurfaceStyle,
  type ThemeChoice,
} from "./appSettings";
import { BareSections, Columns, Row, Section, SectionGroup, Segmented, Toggle, useDeskPrefs } from "./controls";
import type { AuthorStyle } from "../lib/authorNames";
import { CustomThemeSection, themeFromWindow } from "./CustomThemeSection";
import { api } from "../api";
import { useToast } from "../components/Toast";
import { useShortcuts } from "../lib/shortcuts";

/** The reader's own settings, shared with the Aa panel in the reader. */
export function useReaderSettings(): [ReaderSettings | null, (change: Partial<ReaderSettings>) => void] {
  const [settings, setSettings] = useState<ReaderSettings | null>(null);
  useEffect(() => {
    api.getSetting(SETTINGS_KEY).then(
      (json) => setSettings(parseSettings(json)),
      () => setSettings(parseSettings(null)),
    );
  }, []);
  const change = (c: Partial<ReaderSettings>) =>
    setSettings((s) => {
      if (!s) return s;
      const next = { ...s, ...c };
      void api.setSetting(SETTINGS_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  return [settings, change];
}

/** The theme cards. Adaptive is one card; its light or dark is chosen under it. */
const THEMES: { value: ThemeChoice; label: string; icon: IconName }[] = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "system", label: "System", icon: "computer" },
  { value: "adaptive", label: "Adaptive", icon: "adaptive" },
  { value: "custom", label: "Custom", icon: "palette" },
  { value: "rose", label: "Rose (automatic)", icon: "heart" },
];

const DENSITIES: { value: InterfaceDensity; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "spacious", label: "Spacious" },
];

const SCALE_STEPS: InterfaceScale[] = ["small", "medium", "large"];

/** A slider with a few set stops, named under it. */
function Stops<T extends string>({
  label,
  value,
  stops,
  names,
  onChange,
}: {
  label: string;
  value: T;
  stops: T[];
  /** Under the slider: left, middle (the value now), right. */
  names: [string, string, string];
  onChange: (value: T) => void;
}) {
  const at = Math.max(0, stops.indexOf(value));
  return (
    <div className="stops">
      <input
        type="range"
        min={0}
        max={stops.length - 1}
        step={1}
        value={at}
        aria-label={label}
        aria-valuetext={names[1]}
        onChange={(e) => onChange(stops[Number(e.target.value)])}
      />
      <div className="stops-names settings-row-hint">
        <span>{names[0]}</span>
        <strong>{names[1]}</strong>
        <span>{names[2]}</span>
      </div>
    </div>
  );
}

export function AppearanceTab({
  sidebarShown,
  onSidebarShown,
  part,
}: {
  sidebarShown: boolean;
  onSidebarShown: (shown: boolean) => void;
  /** Only the theme cards, colours and their extra settings, for the computer's Appearance page;
   * or only Adaptive's or Custom's own settings, under a phone's swatches. */
  part?: "theme" | "extra";
}) {
  const keys = useShortcuts();
  const desk = useDeskPrefs();
  const { settings, change, adaptive, adaptiveBook, refreshAdaptive, togglePrivacy } = useAppSettings();
  const adaptiveOn = settings.theme === "adaptive";
  const systemDark = useSystemDark();
  const card = settings.theme;
  const toast = useToast();
  const [naming, setNaming] = useState<string | null>(null);
  /** Keeps the Adaptive colours showing now as a custom theme of their own. */
  const keepAdaptive = async (name: string) => {
    try {
      const made = await api.saveCustomTheme(themeFromWindow(name, adaptive?.highlight));
      change({ theme: "custom", customTheme: made });
      setNaming(null);
      toast(`${made.name} saved as a custom theme.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };
  const custom = settings.customTheme;

  const swatches = (
    <ul className="swatches">
      <li>
        <span className="swatch-chip" style={{ background: "var(--bg)" }} />
        Page
      </li>
      <li>
        <span className="swatch-chip" style={{ background: "var(--surface)" }} />
        Surface
      </li>
      <li>
        <span className="swatch-chip" style={{ background: "var(--accent)" }} />
        Accent
      </li>
      <li>
        <span className="swatch-chip" style={{ background: (card === "custom" ? custom?.highlight : adaptive?.highlight) ?? HIGHLIGHT_COLORS[3].hex }} />
        Highlight
      </li>
    </ul>
  );
  const sec_density = (
    <Section id="density" title="Interface density" lede="More room between things, or less, everywhere in TBV.">
      <Stops<InterfaceDensity>
        label="Interface density"
        value={settings.density}
        stops={DENSITIES.map((d) => d.value)}
        names={["Compact", DENSITIES.find((d) => d.value === settings.density)?.label ?? "Default", "Spacious"]}
        onChange={(density) => change({ density })}
      />
    </Section>
  );
  const sec_text = (
    <Section id="text" title="Interface text" lede="The font of menus, buttons and labels, and how big everything is. The reading font is under Reading.">
      <Row label="Font" stack>
        <Segmented<InterfaceFont>
          label="Interface font"
          value={settings.interfaceFont}
          options={[
            { value: "system", label: "Segoe UI" },
            { value: "serif", label: "Georgia" },
            { value: "echolume", label: "Echolume" },
          ]}
          onChange={(interfaceFont) => change({ interfaceFont })}
        />
      </Row>
      <Row label="Author names" hint="How names are shown everywhere. Searching finds either order, and both spellings count as one author." stack>
        <Segmented<AuthorStyle>
          label="Author names"
          value={settings.authorNames}
          options={[
            { value: "asBook", label: "As in the book" },
            { value: "firstLast", label: "First Last" },
            { value: "lastFirst", label: "Last, First" },
          ]}
          onChange={(authorNames) => change({ authorNames })}
        />
      </Row>
      <Row label="Font scaling" hint="Makes all text and controls smaller or larger." stack>
        <Stops<InterfaceScale>
          label="Font scaling"
          value={settings.scale}
          stops={SCALE_STEPS}
          names={["Smaller", `${Math.round(SCALES[settings.scale] * 100)}%`, "Larger"]}
          onChange={(scale) => change({ scale })}
        />
      </Row>
    </Section>
  );
  const sec_touches = (
    <Section id="touches" title="Finishing touches" lede="The texture behind pages and cards, and progress on covers.">
      <Row label="Surface style" stack>
        <Segmented<SurfaceStyle>
          label="Surface style"
          value={settings.surface}
          options={[
            { value: "clean", label: "Clean" },
            { value: "matte", label: "Matte" },
            { value: "paper", label: "Paper" },
            { value: "linen", label: "Linen" },
            { value: "vellum", label: "Vellum" },
          ]}
          onChange={(surface) => change({ surface })}
        />
      </Row>
      <div className="toggle-list">
        <Toggle
          label="Show progress bars on books"
          hint="In the Archive and Compendium. Sanctum always shows what you're reading."
          checked={settings.showProgress}
          onChange={(showProgress) => change({ showProgress })}
        />
      </div>
    </Section>
  );
  const sec_privacy = (
    <Section
      id="privacy"
      title="Privacy mode"
      lede={`Hides every book cover at once, and brings them back just as fast. ${keys ? `Press ${PRIVACY_SHORTCUT} anywhere, or use` : "Use"} the menu under your sync circle.`}
    >
      <div className="toggle-list">
        <Toggle
          label="Hide covers now"
          hint="Stays on until you turn it off, even if you close TBV."
          checked={settings.privacy.on}
          onChange={() => togglePrivacy()}
        />
      </div>
      <div className="toggle-list">
        <Toggle
          label="Hide my profile picture too"
          hint="Collection pictures made from covers or your own images are always hidden. TBV's gallery paintings stay."
          checked={settings.privacy.hideAvatar}
          onChange={(hideAvatar) => change({ privacy: { ...settings.privacy, hideAvatar } })}
        />
      </div>
    </Section>
  );
  const sec_sanctum = (
    <Section id="sanctum" title="Sanctum" lede="Your home page. Suggested reading always includes books you own and haven't started.">
      <div className="toggle-list">
        <Toggle
          label="Suggest books from online"
          hint="Adds free and new books from Krowsingre Publishing, and other books by authors you read, found on Open Library. Only author names are sent."
          checked={settings.suggestOnline}
          onChange={(suggestOnline) => change({ suggestOnline })}
        />
      </div>
    </Section>
  );
  const sec_sidebar = (
    <Section id="sidebar" title="Sidebar" lede="The menu of pages down the left. Clicking the emblem or the title at its top folds it too.">
      <div className="toggle-list">
        <Toggle label="Show the full sidebar" checked={sidebarShown} onChange={onSidebarShown} />
        <Toggle
          label="Full-screen menu on a phone"
          hint="When the phone is upright, the menu of pages fills the screen."
          checked={settings.fullMenu}
          onChange={(fullMenu) => change({ fullMenu })}
        />
      </div>
    </Section>
  );
  const preview = (
    <Section id="preview" title="Theme preview" lede="How the interface's colours look together.">
      <div className="theme-preview">
        <div className="theme-preview-art">
          {adaptiveOn && adaptiveBook ? (
            <BookCover book={adaptiveBook} />
          ) : (
            <div className="theme-preview-sample" aria-hidden>
              <span className="tp-sidebar" />
              <span className="tp-main">
                <span className="tp-title" />
                <span className="tp-line" />
                <span className="tp-line short" />
                <span className="tp-button" />
              </span>
            </div>
          )}
        </div>
        {swatches}
      </div>
    </Section>
  );

  // On a computer (embre, 21 November): the preview's colours sit under the themes, and the
  // smaller sections share cards.
  const side = desk ? (
    <>
      <SectionGroup id="looks" title="Text & density" holds={["density", "text", "touches"]}>
        {sec_density}
        {sec_text}
        {sec_touches}
      </SectionGroup>
      <SectionGroup id="around" title="Sidebar & Sanctum" holds={["sidebar", "sanctum"]}>
        {sec_sidebar}
        {sec_sanctum}
      </SectionGroup>
    </>
  ) : (
    <>
      {preview}
      {sec_density}
      {sec_text}
      {sec_touches}
    </>
  );

  const themeCards = (
    <div className="theme-cards" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <label key={t.value} className={`theme-card${card === t.value ? " is-active" : ""}`}>
          <span
            className={`theme-tile theme-swatch-${t.value === "adaptive" ? (isDark({ theme: "adaptive", adaptiveBase: settings.adaptiveBase }, systemDark) ? "adaptive-dark" : "adaptive-light") : t.value}`}
            style={
              t.value === "custom" && custom
                ? {
                    background: `linear-gradient(180deg, ${custom.surface} 0 76%, ${custom.accent} 76% 88%, ${custom.highlight} 88%)`,
                    color: customColors(custom)["--text"],
                    textShadow: "none",
                  }
                : undefined
            }
            aria-hidden
          >
            <Icon name={t.icon} size={30} />
            <span className="theme-tile-name">{t.label}</span>
          </span>
          <input type="radio" name="tbv-theme" aria-label={t.label} checked={card === t.value} onChange={() => change({ theme: t.value })} />
        </label>
      ))}
    </div>
  );
  const adaptiveBody = (
    <>
          <p className="settings-row-hint">
            {adaptiveBook ? (
              <>
                Now from <em>{adaptiveBook.title}</em>.
              </>
            ) : (
              "No book has been opened yet."
            )}
            {!adaptive && adaptiveBook && " That book has no cover with a colour to use, so the usual accent stays."}
          </p>
          <Row label="Light or dark" hint="Auto follows your device's light or dark mode.">
            <Segmented<AdaptiveBase>
              label="Adaptive light or dark"
              value={settings.adaptiveBase}
              options={[
                { value: "light", label: "Light" },
                { value: "system", label: "Auto" },
                { value: "dark", label: "Dark" },
              ]}
              onChange={(adaptiveBase) => change({ adaptiveBase })}
            />
          </Row>
          <Row label="Accent strength" hint="How strongly the cover's colours are used.">
            <div className="range-row">
              <span className="settings-row-hint">Subtle</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.adaptiveStrength}
                aria-label="Accent strength"
                onChange={(e) => change({ adaptiveStrength: Number(e.target.value) })}
              />
              <span className="settings-row-hint">Strong</span>
            </div>
          </Row>
          <div className="toggle-list">
            <Toggle
              label="Auto-apply"
              hint="Takes the colours again each time you open a different book. Off, they stay on this book until you reset them."
              checked={settings.adaptiveAuto}
              onChange={(adaptiveAuto) => change({ adaptiveAuto, adaptivePinned: adaptiveAuto ? null : (adaptiveBook?.id ?? null) })}
            />
          </div>
          <div className="settings-actions">
            <button type="button" className="btn btn-quiet" onClick={refreshAdaptive}>
              <Icon name="sync" size={16} /> Reset current adaptive theme
            </button>
            <span className="settings-row-hint">Takes the colours again from the book you read most recently.</span>
          </div>
          {naming === null ? (
            <div className="settings-actions">
              <button type="button" className="btn btn-quiet" disabled={!adaptive} onClick={() => setNaming(adaptiveBook ? `${adaptiveBook.title}`.slice(0, 40) : "My theme")}>
                <Icon name="palette" size={16} /> Save as custom theme
              </button>
              <span className="settings-row-hint">Keeps these colours as a theme of your own, to name and edit.</span>
            </div>
          ) : (
            <form
              className="settings-actions"
              onSubmit={(e) => {
                e.preventDefault();
                void keepAdaptive(naming);
              }}
            >
              <input aria-label="Theme name" value={naming} maxLength={40} autoFocus onChange={(e) => setNaming(e.target.value)} />
              <button type="submit" className="btn btn-primary" disabled={!naming.trim()}>
                Save
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setNaming(null)}>
                Cancel
              </button>
            </form>
          )}
    </>
  );

  // Attunement › Appearance on a computer: the cards and colours, with Adaptive's or Custom's
  // own settings under them when one is picked (embre, 27 November).
  if (part === "extra")
    return (
      <>
        {adaptiveOn && <div className="at-theme-extra">{adaptiveBody}</div>}
        {card === "custom" && (
          <div className="at-theme-extra">
            <BareSections.Provider value={true}>
              <CustomThemeSection />
            </BareSections.Provider>
          </div>
        )}
      </>
    );
  if (part === "theme")
    return (
      <>
        {themeCards}
        {swatches}
        {adaptiveOn && <div className="at-theme-extra">{adaptiveBody}</div>}
        {card === "custom" && (
          <div className="at-theme-extra">
            <BareSections.Provider value={true}>
              <CustomThemeSection />
            </BareSections.Provider>
          </div>
        )}
      </>
    );

  return (
    <Columns side={side}>
      <Section id="theme" title={desk ? "Theme" : "Application theme"} lede="Choose the base theme for the interface.">
        {themeCards}
        {desk && swatches}
      </Section>

      {adaptiveOn && (
        <Section
          id="adaptive"
          title="Adaptive theme"
          lede="The interface's colours come from the cover of the book you're reading, on a light or dark base."
        >
          {adaptiveBody}
        </Section>
      )}

      {card === "custom" && <CustomThemeSection />}

      {sec_privacy}
      {!desk && sec_sanctum}
      {!desk && sec_sidebar}
    </Columns>
  );
}
