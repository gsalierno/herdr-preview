# Preview Panel

A right-side preview panel and terminal Cmd/Ctrl-click link handler for Herdr that renders PDFs, multi-page HTML reports, Markdown, syntax-highlighted code/config files, images, and URLs—for both local files and files on remote `herdr-core` SSH machines.

![Preview Panel](preview.png)

## What you see

- **Docked panel (`560px` right, or floating overlay window `640×760`):** Uses Herdr's active theme (`background`, `surface`, `raised`, `border`, `foreground`, `muted`, `dim`, `ansi1`–`ansi6`).
- **Header (`32px` bare / `42px` framed):** Filetype badge (`PDF`, `HTML`, `MD`, `JSON`, `PY`, `IMG`, `URL`, etc.), optional remote machine badge when previewing from a remote SSH host, truncated filename or URL title, and a `×` close button.
- **Toolbar:** `↻ Reload` button, a `Source` / `Rendered` toggle for HTML and Markdown files, and zoom controls (`−`, `%`, `+`, 50%–250%) for visual previews.
- **Path bar (`11px`, `dim`):** Full path or URL (prefixed with `<machine>:` for remote files, plus `:line` when clicked from a diagnostic/stack trace).
- **Body:**
  - **PDF & HTML:** Vertically scrollable stack of rendered page images at exact aspect ratio, with `Page N / M` labels and a `Load all N pages` button when a document exceeds 20 pages.
  - **Images:** Full-color native GPUI `image()` display at original aspect ratio.
  - **Markdown:** Native `TextView.markdown()` rendering with toggle to raw Markdown source.
  - **Code & config files:** Read-only syntax-highlighted GPUI `Editor` with line numbers.
  - **Empty state:** Short usage hint plus a clickable list of the 12 most recent previews.

## How it behaves

- **Terminal Cmd-click (macOS) / Ctrl-click (Linux/Windows):** `link.js` intercepts clicks on matching file extensions (`.pdf`, `.html`, `.htm`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.md`, `.markdown`, `.json`, `.py`, `.js`, `.ts`, `.yaml`, `.toml`, `.sh`, `.sql`, `.csv`, `.txt`, `.log`, `.css`, `.xml`, `.rs`, `.go`, `.tf`, etc.) and `http(s)://` URLs. Interactive OAuth/SSO URLs (`accounts.google.com`, `login.microsoftonline.com`, `/oauth`, `/sso`, `/login`) pass through to the default browser.
- **Opening the panel:** `link.js` stores the request in `shared("preview.request")` and inspects `layout()` for any docked block whose `content.mod === "preview"`. If present, it runs `layout.show { id }`; otherwise it opens a floating overlay window (`openOverlay` with `key: "herdr-preview"`). Clicking `×` runs `closeOverlay` or `layout.hide`.
- **Local and remote machines:** Paths clicked in a remote terminal resolve relative to `source.cwd` on `source.machine`. If a path clicked in a local terminal does not exist locally, the panel checks connected remote machines (`machines()`) for the matching `~/` path and previews it from there.
- **Remote `localhost` URLs:** `http://localhost:...` or `http://127.0.0.1:...` URLs clicked in a remote terminal are rendered using headless Chrome/Chromium on that remote machine and streamed back over `herdr-core`.
- **Optional Files sidebar integration:** To also route clicks from Herdr's shipped `files` mod into this panel, clone `files` (`mod.clone`), check the clicked extension in `show()`, and call `setShared("preview.request", ...)` + `run("layout.show", { id })`.

## Built from

- **Mod files:** `mods/preview/mod.json`, `mods/preview/main.js`, `mods/preview/link.js`, `mods/preview/render.py`.
- **UI imports:** `View`, `div`, `image` from `"gpui-kit"`; `v_flex`, `h_flex`, `Editor`, `EditorState`, `TextView` from `"gpui-base"`.
- **Herdr APIs:** `appHome`, `checking`, `closeOverlay`, `exec`, `home`, `layout`, `machines`, `openOverlay`, `props`, `readTextFile`, `run`, `settings`, `shared`, `setShared`, `theme`, `writeTextFile`.
- **Commands called:** `layout.show`, `layout.hide`, `mod.open`.
- **External programs & network disclosure:**
  - Runs local `python3` (`mods/preview/render.py`), `mkdir`, and `test`.
  - **PDF rendering:** Uses macOS native `PDFKit` via `/usr/bin/osascript -l JavaScript` on macOS, or `pdftoppm` / `pdfinfo` (`poppler-utils`) on Linux.
  - **HTML & URL rendering:** Runs local (or remote, for remote HTML / remote `localhost` URLs) headless Google Chrome / Chromium (`--headless=new --print-to-pdf` or `--screenshot`).
  - **Network & file transfer:** Fetches clicked `http(s)://` URLs via headless Chrome or `curl`; reads remote files via `herdr-core` `exec` (`python3` base64 for files ≤ 5 MiB) with `scp -o BatchMode=yes` fallback for larger files. Writes rendered PNG cache files under `~/.config/herdr-app/data/preview-cache/` (pruned automatically to the 15 most recent previews).

## Watch out

- **Never call `cx.notify()` synchronously during `render()` or `init()`:** When `render()` detects a new `shared("preview.request")`, call `loadRequest(req, cx, { fromRender: true })` so `cx.notify()` only runs inside `cx.spawn(...)`.
- **Headless Chrome flags:** Avoid `--virtual-time-budget` on general HTTPS URLs—it can hang waiting on background network activity. Pass `--disable-background-networking --disable-extensions` and an isolated temporary `--user-data-dir`.
- **macOS PDF rendering:** Prefer Apple's built-in `PDFKit` via `/usr/bin/osascript -l JavaScript` over Homebrew `pdftoppm` so macOS users need zero extra packages and avoid unsigned-binary restrictions.
- **Remote `~/` expansion:** `readTextFile` expects expanded paths; expand leading `~/` on the remote machine before reading code or Markdown files.
- **Cache location:** Store rendered PNGs under `data/preview-cache/` (not inside `mods/preview/`) so writing preview images never triggers Herdr's mod hot-reload watcher.
- **Requirements:** `python3`, plus Google Chrome or Chromium for HTML/URL previews; Linux additionally needs `pdftoppm` (`poppler-utils`) for PDFs.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/preview` exits `0`.
- `herdr-app status` reports `"errors": []`.
- Cmd/Ctrl-clicking a local or remote `.pdf` renders scrollable pages at proper aspect ratio with working zoom and `↻ Reload`.
- Cmd/Ctrl-clicking a local or remote `.html` renders paginated pages with background colors preserved and toggles cleanly to syntax-highlighted HTML `Source`.
- Cmd/Ctrl-clicking `.md` renders via `TextView.markdown` with `Source` toggle; `.json` / `.py` / `.ts` open in the syntax-highlighted `Editor`.
- Cmd/Ctrl-clicking a public `https://` URL renders a screenshot in the panel, while OAuth/SSO login URLs still open in the default browser.
