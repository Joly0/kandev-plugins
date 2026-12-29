# kandev-plugins

Themes and plugins for [kandev](https://github.com/kdlbs/kandev).

| Package | What it does |
|---|---|
| [`themes/berry`](themes/berry) | Light and dark theme with clearly separated sidebar, panels and cards |
| [`plugins/start`](plugins/start) | A calm start page: one box to type into, what waits for you, what is running, and a page that explains each decision |
| [`plugins/board-layout`](plugins/board-layout) | Turns workflows and columns into visible panels, shrinks empty columns, highlights columns that wait for you (steps with a red dot) |

| Before | After |
|---|---|
| ![Board, dark before](docs/board-dark-before.png) | ![Board, dark after](docs/board-dark-after.png) |

![Start page](docs/start-dark.png)

## Install

In kandev: **Settings > Plugins > Browse > Sources**, add
`https://joly0.github.io/kandev-plugins/index.json`, then install from the list.
The board layout plugin is built for Linux x86-64 servers.

## Change something

1. Edit the theme colours (`themes/berry/themes/*.json`) or the layout (`plugins/board-layout/ui/board.css`).
2. Take screenshots with `preview/shot.js` (usage at the top of the file) before and after.
3. Raise `version` in that package's `manifest.yaml`. Without it kandev shows no update.
4. Push to `main`. GitHub Actions checks, packs and publishes everything.

After a kandev update, take new screenshots first: the layout relies on
kandev's `data-testid` names, which may change. If they do, the board falls back
to its original look. Then raise the kandev commit in `.github/workflows/publish.yml`.

To add a package, create a folder with a `manifest.yaml` under `themes/` or `plugins/`.
