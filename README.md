# Interactive Worlds

A fast, zero-sign-up web app for exploring fictional planets. Spin a 3D globe or flip to a flat 2D map, then click, search or deep-link to any domain to read its lore. v1 ships Battleworld (Secret Wars, 2015). The app is multi-world ready: a new world is a data pack, one registry line and a theme, and a world switcher appears in the header once a second world is registered. See [Adding a world](documentation/guides/adding-a-world.md).

## Quickstart

Requires Node.js `>=22.12` (`.nvmrc` pins 24).

```bash
npm ci                          # install exact dependencies
npm run dev                     # start the Vite dev server
npm test                        # unit + data-integrity tests (Vitest)
npx playwright install chromium # one-time, before the first e2e run
npm run test:e2e                # end-to-end tests (Playwright)
npm run build                   # typecheck, production build, bundle-size check
```

Also available: `npm run lint` and `npm run typecheck`.

## Project structure

The directory map and module contracts live in [`documentation/specs/ARCHITECTURE.md`](documentation/specs/ARCHITECTURE.md) (section 1).

## Documentation

- [PRD](documentation/specs/PRD.md): product requirements and scope
- [Architecture](documentation/specs/ARCHITECTURE.md): system design, directory map, module contracts
- [Tech stack](documentation/specs/TECH_STACK.md): stack, dependencies, canonical commands
- [Aesthetics](documentation/specs/AESTHETICS.md): visual language (palette, type, spacing, motion)
- [Adding a world](documentation/guides/adding-a-world.md): step-by-step checklist for adding a new world (data pack, registry, theme, tests)

## License

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial and paid use is not permitted. Any redistribution must keep the `Required Notice:` lines at the top of [`LICENSE.md`](LICENSE.md), which credit Sebastian Russo.

## Disclaimer

Interactive Worlds is an unofficial fan project. It is not affiliated with or endorsed by Marvel. Battleworld and the names of its domains belong to their respective owners. The map is an original vector recreation, and no Marvel artwork is included.
