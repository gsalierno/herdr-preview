# herdr-preview

A [Herdr](https://herdr.dev) mod that adds a native right-side **Preview Panel** and terminal **Cmd/Ctrl-click link handler** for PDFs, multi-page HTML reports, Markdown, syntax-highlighted code/config files, images, and URLs—across both your local machine and remote `herdr-core` SSH machines.

## Features

- **PDF preview:** Multi-page rendering via native macOS `PDFKit` (zero extra dependencies on macOS) or `pdftoppm` on Linux, with zoom and page loading controls.
- **HTML preview:** Paginated multi-page rendering via headless Chrome/Chromium (preserving background colors) plus a **Source / Rendered** toggle.
- **Markdown & code files:** Native `TextView.markdown` rendering for `.md` files (with Source toggle) and syntax-highlighted GPUI `Editor` for `.json`, `.py`, `.js`, `.ts`, `.yaml`, `.toml`, `.sh`, `.sql`, `.rs`, `.go`, `.tf`, and more.
- **Images & URLs:** Native GPUI `image()` display for `.png`, `.jpg`, `.webp`, `.gif`, `.svg`, and headless Chrome screenshots for `http(s)://` URLs (including remote `localhost` dev servers). Interactive OAuth/SSO URLs pass through to your default browser.
- **Remote SSH support:** Fetches and renders files directly from connected `herdr-core` machines, with automatic local-to-remote path fallback when clicking a remote `~/` path from a local terminal.

## Install

Copy `mods/preview/` into `~/.config/herdr-app/mods/preview/` (or ask your coding agent inside Herdr to install it from `RECIPE.md`), then validate:

```bash
herdr-app check ~/.config/herdr-app/mods/preview
```

> **Note:** On shipped layouts (`main`, `terminals`, `win98`), clone the layout first (`layout.clone`) so Herdr enables `"link_handlers": ["preview"]`.

## Requirements

- `python3`
- Google Chrome or Chromium (for HTML and URL previews)
- Linux only: `poppler-utils` (`pdftoppm`) for PDF previews (macOS uses built-in `PDFKit`)

See [RECIPE.md](RECIPE.md) for the full Herdr mod brief, architecture details, and external tool disclosures.

## License

Apache-2.0
