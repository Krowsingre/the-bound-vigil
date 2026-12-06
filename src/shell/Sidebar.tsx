import { useShortcuts } from "../lib/shortcuts";
import emblem from "../assets/emblem.svg?raw";
import { holdForMenu } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { DISCOVER_MENU, navFor, navRouteOf, type Route } from "./routes";
import { isAndroid, isHome, isWeb } from "../api";
import { useEffect, useState } from "react";
import { liningUp as liningUpNow, onLiningUp, type LiningUp } from "../readAlong/lineUp";

// The emblem's two arches (assets/emblem.svg), drawn apart so each can turn on its own.
const DISCOVER_OPEN_KEY = "tbv.discoverMenuOpen";
const OUTER_ARCH = "M10 42V22a14 14 0 0 1 28 0v20";
const INNER_ARCH = "M16 42V22.5a8 8 0 0 1 16 0V42";

export function Sidebar({
  route,
  collapsed,
  lockedCollapsed = false,
  drawerOpen = false,
  onCloseDrawer,
  onCloseSplit,
  onNavigate,
  onSplit,
  onToggle,
  preview,
  imports,
}: {
  /** Books imported so far and in all, while there's an import to show. */
  imports: { done: number; total: number; running: boolean } | null;
  route: Route;
  collapsed: boolean;
  lockedCollapsed?: boolean;
  /** On a phone: the menu is open over the page. */
  drawerOpen?: boolean;
  onCloseDrawer?: () => void;
  onCloseSplit?: () => void;
  onNavigate: (route: Route) => void;
  onSplit?: (route: Route) => void;
  onToggle: () => void;
  preview: boolean;
}) {
  const active = navRouteOf(route);
  const split = (target: Route, name: string) => onSplit && holdForMenu(name, () => [
    { label: "Split screen", icon: "splitScreen", onSelect: () => onSplit(target) },
  ]);
  // A book and its audiobook being lined up word by word, in the background.
  const [lining, setLining] = useState<LiningUp | null>(liningUpNow());
  useEffect(() => onLiningUp(setLining), []);
  const liningPercent = lining ? Math.floor(lining.fraction * 100) : 0;
  const [spin, setSpin] = useState<"inner" | "outer" | null>(null);
  // Discover opens and closes its submenu (Nexus, Commune), and remembers which.
  const [discoverOpen, setDiscoverOpen] = useState(() => {
    try {
      return localStorage.getItem(DISCOVER_OPEN_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const toggleDiscover = () => setDiscoverOpen((open) => {
    try {
      localStorage.setItem(DISCOVER_OPEN_KEY, open ? "0" : "1");
    } catch {
      /* it just won't be remembered */
    }
    return !open;
  });
  const inDiscover = DISCOVER_MENU.some((d) => d.route === active);
  const keys = useShortcuts();
  const fold = () => {
    setSpin(collapsed ? "outer" : "inner");
    onToggle();
  };
  return (
    <>
      {drawerOpen && <div className="sidebar-backdrop" aria-hidden onClick={onCloseDrawer} />}
      <aside className={`sidebar${collapsed ? " is-collapsed" : ""}${drawerOpen ? " is-drawer-open" : ""}`}>
        {drawerOpen && (
          <button type="button" className="sidebar-close" aria-label="Close the menu" onClick={onCloseDrawer}>
            <Icon name="menu" size={22} />
          </button>
        )}
        <div className="sidebar-top" data-tauri-drag-region />

        <div className="brand" data-tauri-drag-region>
          {onCloseSplit ? (
            <button type="button" className="brand-emblem brand-toggle" aria-label="Close split" title="Close split" onClick={onCloseSplit}>
              <Icon name="close" size={24} />
            </button>
          ) : drawerOpen || lockedCollapsed ? (
            <span className="brand-emblem" aria-hidden dangerouslySetInnerHTML={{ __html: emblem }} />
          ) : (
            // The emblem folds the sidebar away and back: closing turns the inner arch left, opening turns the outer arch right.
            <button
              type="button"
              className={`brand-emblem brand-toggle${spin ? ` is-spinning-${spin}` : ""}`}
              onClick={fold}
              onAnimationEnd={() => setSpin(null)}
              aria-label={collapsed ? "Expand menu" : "Collapse menu"}
              aria-expanded={!collapsed}
              title={`${collapsed ? "Expand" : "Collapse"} menu${keys ? " (Ctrl+\\)" : ""}`}
            >
              <svg className="arch arch-outer" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d={OUTER_ARCH} />
              </svg>
              <svg className="arch arch-inner" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d={INNER_ARCH} />
              </svg>
            </button>
          )}
          {!collapsed && (
            <>
              {drawerOpen ? (
                <span className="brand-name">The Bound Vigil</span>
              ) : (
                // The name folds the sidebar too; the emblem is the button for the keyboard.
                <button type="button" className="brand-name brand-name-toggle" tabIndex={-1} aria-hidden onClick={fold}>
                  The Bound Vigil
                </button>
              )}
              <span className="brand-tagline">
                Guardians of the realms
                <br />
                of the imagination
              </span>
              <span className="brand-divider" aria-hidden />
            </>
          )}
        </div>

        <nav aria-label="Main">
          <ul className="nav">
            {navFor({ web: isWeb, home: isHome, android: isAndroid }).map((item, i) => item.route === "catalogs" ? (
              <li key={item.route} className="nav-group">
                <button
                  type="button"
                  className={`nav-item nav-parent${inDiscover && !discoverOpen ? " is-active" : ""}`}
                  aria-label={collapsed ? item.label : undefined}
                  aria-expanded={discoverOpen}
                  aria-controls="nav-discover"
                  onClick={toggleDiscover}
                  title={collapsed ? `${item.label}: ${discoverOpen ? "hide" : "show"} its pages` : undefined}
                >
                  <Icon name={item.icon} size={22} />
                  <span className="nav-label">{item.label}</span>
                  {!collapsed && <Icon name={discoverOpen ? "chevronUp" : "chevronDown"} size={15} className="nav-chevron" />}
                </button>
                {discoverOpen && (
                  <ul id="nav-discover" className="nav-sub" aria-label={item.label}>
                    {DISCOVER_MENU.map((sub) => (
                      <li key={sub.route}>
                        <button
                          type="button"
                          className={`nav-item${active === sub.route ? " is-active" : ""}`}
                          aria-label={collapsed ? sub.label : undefined}
                          aria-current={active === sub.route ? "page" : undefined}
                          {...split(sub.route, sub.label)}
                          onClick={() => onNavigate(sub.route)}
                          title={collapsed ? (sub.route === "catalogs" && keys ? `${sub.label} (Ctrl+${i + 1})` : sub.label) : undefined}
                        >
                          <Icon name={sub.icon} size={20} />
                          <span className="nav-label">
                            {sub.label}
                            <span className="nav-caption">{sub.caption}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ) : (
              <li key={item.route}>
                <button
                  type="button"
                  className={`nav-item${active === item.route ? " is-active" : ""}`}
                  aria-label={collapsed ? item.label : undefined}
                  aria-current={active === item.route ? "page" : undefined}
                  {...split(item.route, item.label)}
                  onClick={() => onNavigate(item.route)}
                  title={collapsed ? (keys ? `${item.label} (Ctrl+${i + 1})` : item.label) : undefined}
                >
                  <Icon name={item.icon} size={22} />
                  <span className="nav-label">
                    {item.label}
                    <span className="nav-caption">{item.caption}</span>
                  </span>
                </button>
              </li>
            ))}
            {imports && (
              <li>
                <button
                  type="button"
                  className={`nav-item nav-imports${active === "imports" ? " is-active" : ""}`}
                  aria-current={active === "imports" ? "page" : undefined}
                  {...split("imports", "Imports")}
                  onClick={() => onNavigate("imports")}
                  title={collapsed ? `Imports: ${imports.done} of ${imports.total}` : undefined}
                >
                  <Icon name="download" size={20} />
                  <span className="nav-label">Imports</span>
                  <span className="nav-count">{imports.running ? `${imports.done}/${imports.total}` : "✓"}</span>
                  {imports.running && (
                    <span className="nav-progress" aria-hidden>
                      <span style={{ width: `${(imports.done / Math.max(1, imports.total)) * 100}%` }} />
                    </span>
                  )}
                </button>
              </li>
            )}
            {lining && (
              <li>
                <button
                  type="button"
                  className="nav-item nav-imports nav-lining"
                  {...split("lining", "Converging")}
                  onClick={() => onNavigate("lining")}
                  title={`${lining.title || "A book"} is converging with its audiobook: ${liningPercent}%`}
                >
                  <Icon name="confluence" size={20} />
                  <span className="nav-label">
                    Converging
                    {lining.title && <span className="nav-caption">{lining.title}</span>}
                  </span>
                  <span className="nav-count">{liningPercent}%</span>
                  <span className="nav-progress" aria-hidden>
                    <span style={{ width: `${liningPercent}%` }} />
                  </span>
                </button>
              </li>
            )}
          </ul>
        </nav>

        {!collapsed && (
          <figure className="sidebar-quote" aria-hidden>
            <span className="sidebar-rule" />
            <blockquote>
              Wider worlds live
              <br />
              between these pages
            </blockquote>
            <figcaption className="sidebar-quote-by">Krowsingre</figcaption>
            <span className="sidebar-rule" />
          </figure>
        )}
        {preview && (
          <p className="preview-badge" title="Sample books for design previews. The desktop app shows your own library.">
            {collapsed ? "P" : "Preview · sample books"}
          </p>
        )}
      </aside>
    </>
  );
}
