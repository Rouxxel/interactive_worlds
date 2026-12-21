import { useEffect, useId, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";
import { isView } from "../state/store.ts";
import { DEFAULT_WORLD, WORLDS } from "../worlds/registry.ts";
import { useWorldManifest } from "../worlds/WorldContext.ts";

/** One entry of the switcher's menu: a registered world slug and the name shown for it. */
export interface WorldOption {
  readonly slug: string;
  readonly name: string;
}

/**
 * The menu entries derived from the registry alone. Names come from the slug (upper-cased) because
 * the real `manifest.name` would need every world's `world.json` fetched up front; the current
 * world's button label still uses the loaded manifest's `name`. A world that wants its exact
 * name in the menu passes `worlds` explicitly (see `WorldSwitcherProps.worlds`).
 */
export const REGISTERED_WORLDS: readonly WorldOption[] = WORLDS.map((slug) => ({ slug, name: slug.toUpperCase() }));

const WORLD_PARAM = "world";
const DOMAIN_PARAM = "domain";
const VIEW_PARAM = "view";

/**
 * The URL (path + query + hash) that loads `slug` from `href` (ARCHITECTURE.md §5.4): `?world=` is
 * set, or omitted for the default world; `domain` is dropped (ids differ between worlds); `view` is
 * kept only when it is a valid view. Unrelated params and the hash stay.
 */
export function worldUrl(slug: string, href: string, defaultWorld: string = DEFAULT_WORLD): string {
  const url = new URL(href);
  const params = url.searchParams;
  if (slug === defaultWorld) params.delete(WORLD_PARAM);
  else params.set(WORLD_PARAM, slug);
  params.delete(DOMAIN_PARAM);
  if (!isView(params.get(VIEW_PARAM))) params.delete(VIEW_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The world named by `?world=` in `href` when it is one of `worlds`, else `defaultWorld`. */
function currentSlug(href: string, worlds: readonly WorldOption[], defaultWorld: string): string {
  const requested = new URL(href).searchParams.get(WORLD_PARAM);
  return requested !== null && worlds.some((world) => world.slug === requested) ? requested : defaultWorld;
}

/** Lucide-style chevron-down: 16 px, 1.5 px stroke (AESTHETICS §5). */
function ChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export interface WorldSwitcherProps {
  /**
   * The worlds to offer; defaults to `REGISTERED_WORLDS` (every `WORLDS` slug, named from the slug).
   * Tests inject a second world here. To show exact names, pass `{ slug, name }` pairs whose `name`
   * matches each world's `world.json` `name`.
   */
  worlds?: readonly WorldOption[];
  /** The world loaded when `?world=` is absent; defaults to `DEFAULT_WORLD`. */
  defaultWorld?: string;
  /**
   * Performs the switch. Defaults to a full navigation (`window.location.assign`): every world
   * has its own data pack and theme, so the app boots fresh for the new world.
   */
  navigate?: (url: string) => void;
}

const defaultNavigate = (url: string) => window.location.assign(url);

/**
 * The world switcher (AESTHETICS §5, PRD "The world switcher"). Renders nothing while fewer than
 * two worlds are registered, so a single-world build keeps the exact v1 header. With 2+ worlds it
 * is a compact menu button showing the current world's name (the loaded manifest's `name`, else
 * the option's name) and an ARIA menu-button pattern: Enter/Space/↓ open the menu on the current
 * world (↑ on the last), ↑/↓ wrap, Home/End jump, Enter/Space/click pick, Escape closes and returns
 * focus to the button, Tab or a click outside closes. Picking another world navigates to its URL
 * (`worldUrl`); picking the current one just closes the menu.
 */
export default function WorldSwitcher({
  worlds = REGISTERED_WORLDS,
  defaultWorld = DEFAULT_WORLD,
  navigate = defaultNavigate,
}: WorldSwitcherProps) {
  const baseId = useId();
  const buttonId = `${baseId}-button`;
  const menuId = `${baseId}-menu`;
  const manifest = useWorldManifest();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLLIElement | null)[]>([]);

  // Moves DOM focus onto the active item whenever the menu is open.
  useEffect(() => {
    if (open) items.current[activeIndex]?.focus();
  }, [open, activeIndex]);

  if (worlds.length < 2) return null;

  const current = currentSlug(window.location.href, worlds, defaultWorld);
  const currentIndex = Math.max(
    0,
    worlds.findIndex((world) => world.slug === current),
  );
  const currentName =
    manifest !== null && manifest.slug === current ? manifest.name : (worlds[currentIndex]?.name ?? current);

  const openAt = (index: number) => {
    setActiveIndex(index);
    setOpen(true);
  };

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };

  const pick = (index: number) => {
    const world = worlds[index];
    if (world === undefined) return;
    close(true);
    if (world.slug !== current) navigate(worldUrl(world.slug, window.location.href, defaultWorld));
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAt(currentIndex);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAt(worlds.length - 1);
    }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const last = worlds.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((index) => (index === last ? 0 : index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((index) => (index === 0 ? last : index - 1));
        break;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        setActiveIndex(last);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        pick(activeIndex);
        break;
      case "Escape":
        event.preventDefault();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  // Focus leaving the whole switcher (click outside, Tab away) closes the menu.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  };

  return (
    <div data-slot="world-switcher" className="relative flex shrink-0 items-center" onBlur={onBlur}>
      <button
        ref={buttonRef}
        id={buttonId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`World: ${currentName}`}
        onClick={() => (open ? close(false) : openAt(currentIndex))}
        onKeyDown={onButtonKeyDown}
        // 44 px hit area; the 32 px outlined chip inside carries the focus ring, like the view toggle.
        className="group flex h-11 min-w-11 cursor-pointer items-center outline-none"
      >
        <span className="flex h-8 max-w-24 items-center gap-space-1 rounded-control border border-border bg-surface px-space-2 font-display text-display-sm text-text-muted uppercase transition-colors duration-120 ease-out group-hover:text-text group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ring group-focus-visible:outline-solid group-aria-expanded:border-accent group-aria-expanded:text-text md:max-w-48">
          <span className="min-w-0 truncate">{currentName}</span>
          <ChevronIcon />
        </span>
      </button>
      <ul
        id={menuId}
        role="menu"
        aria-labelledby={buttonId}
        hidden={!open}
        onKeyDown={onMenuKeyDown}
        className="absolute top-full right-0 z-10 mt-space-1 max-h-80 w-56 overflow-y-auto border border-border bg-surface"
      >
        {worlds.map((world, index) => {
          const checked = world.slug === current;
          const active = open && index === activeIndex;
          return (
            <li
              key={world.slug}
              ref={(element) => {
                items.current[index] = element;
              }}
              role="menuitemradio"
              aria-checked={checked}
              tabIndex={-1}
              data-world={world.slug}
              onClick={() => pick(index)}
              onMouseMove={() => setActiveIndex(index)}
              className={`flex min-h-11 cursor-pointer items-center gap-space-3 border-l-2 px-space-3 font-body text-body outline-none transition-colors duration-120 ease-out focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid ${
                active ? "border-accent bg-accent-dim text-text" : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              <span className="truncate">{world.name}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
