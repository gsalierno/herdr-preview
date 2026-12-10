// Preview panel for PDFs, HTML, Markdown, code/text, images, and URLs (local & remote SSH machines).
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  home,
  layout,
  machines,
  props,
  readTextFile,
  run,
  settings,
  shared,
  theme,
  writeTextFile,
} from "herdr";

const LANG = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html",
  bash: "sh", zsh: "sh", hpp: "cpp", cc: "cpp", h: "c", tfvars: "hcl", tf: "hcl",
};

const REMOTE_FETCH_PY = `
import base64, os, sys
p = os.path.expanduser(sys.argv[1])
if not os.path.isfile(p):
    print("ERR:File not found on remote machine: " + p)
    sys.exit(0)
sz = os.path.getsize(p)
if sz > 5242880:
    print("LARGE:" + p)
    sys.exit(0)
print("OK:" + p)
with open(p, "rb") as f:
    print(base64.b64encode(f.read()).decode("ascii"))
`.trim();

const REMOTE_CHROME_URL_PY = `
import base64, os, shutil, subprocess, sys, tempfile
url = sys.argv[1]
cands = [shutil.which("google-chrome"), shutil.which("chromium"), shutil.which("chromium-browser"), "/usr/bin/google-chrome"]
chrome = next((c for c in cands if c and os.path.isfile(c)), None)
if not chrome:
    print("ERR:No headless Chrome/Chromium found on remote machine")
    sys.exit(0)
with tempfile.TemporaryDirectory(prefix="herdr-rem-chrome-") as d:
    out = os.path.join(d, "shot.png")
    r = subprocess.run([
        chrome, "--headless=new", "--disable-gpu", "--no-sandbox",
        "--no-first-run", "--no-default-browser-check",
        "--disable-background-networking", "--disable-extensions", "--hide-scrollbars",
        "--user-data-dir=" + os.path.join(d, "prof"),
        "--window-size=1280,2200",
        "--screenshot=" + out, url
    ], capture_output=True, text=True, timeout=25)
    if not os.path.isfile(out) or os.path.getsize(out) == 0:
        print("ERR:" + (r.stderr or r.stdout or "Remote Chrome produced no screenshot").strip()[:300])
        sys.exit(0)
    print("OK")
    with open(out, "rb") as f:
        print(base64.b64encode(f.read()).decode("ascii"))
`.trim();

const REMOTE_HTML_CHROME_PY = `
import base64, os, shutil, subprocess, sys, tempfile, urllib.parse
p = os.path.expanduser(sys.argv[1])
if not os.path.isfile(p):
    print("ERR:File not found on remote machine: " + p)
    sys.exit(0)
cands = [shutil.which("google-chrome"), shutil.which("chromium"), shutil.which("chromium-browser"), "/usr/bin/google-chrome"]
chrome = next((c for c in cands if c and os.path.isfile(c)), None)
if not chrome:
    print("NOCHROME:" + p)
    sys.exit(0)
with tempfile.TemporaryDirectory(prefix="herdr-rem-html-") as d:
    out = os.path.join(d, "out.pdf")
    file_url = "file://" + urllib.parse.quote(os.path.abspath(p))
    r = subprocess.run([
        chrome, "--headless=new", "--disable-gpu", "--no-sandbox",
        "--no-first-run", "--no-default-browser-check",
        "--disable-background-networking", "--disable-extensions", "--no-pdf-header-footer",
        "--user-data-dir=" + os.path.join(d, "prof"),
        "--print-to-pdf=" + out, file_url
    ], capture_output=True, text=True, timeout=30)
    if not os.path.isfile(out) or os.path.getsize(out) == 0 or os.path.getsize(out) > 5242880:
        print("NOCHROME:" + p)
        sys.exit(0)
    print("OK:" + p)
    with open(out, "rb") as f:
        print(base64.b64encode(f.read()).decode("ascii"))
`.trim();

function findPreviewNodeId(node) {
  if (!node || typeof node !== "object") return null;
  if (node.content?.mod === "preview" && node.id) return node.id;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findPreviewNodeId(child);
      if (found) return found;
    }
  }
  return null;
}

function isLocalhostUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$|\?|#)/i.test(url || "");
}

function badgeLabel(req) {
  if (!req) return "FILE";
  if (req.kind === "pdf") return "PDF";
  if (req.kind === "html") return "HTML";
  if (req.kind === "url") return "URL";
  if (req.kind === "image") return "IMG";
  if (req.kind === "markdown") return "MD";
  if (req.kind === "code" && req.ext) return req.ext.toUpperCase().slice(0, 6);
  return "TEXT";
}

function badgeColor(kind, t) {
  if (kind === "pdf") return t.ansi1;
  if (kind === "html") return t.ansi3;
  if (kind === "url") return t.ansi4;
  if (kind === "image") return t.ansi2;
  if (kind === "markdown") return t.ansi6;
  if (kind === "code") return t.ansi5;
  return t.muted;
}

function makeEditorState(text, ext, t) {
  const lang = LANG[ext] ?? ext ?? "txt";
  return EditorState.new({
    language: lang,
    readonly: true,
    value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
    syntax: {
      keyword: t.ansi5,
      string: t.ansi2,
      comment: t.dim,
      function: t.ansi4,
      type: t.ansi3,
      number: t.ansi1,
      constant: t.ansi6,
    },
  });
}

export default class Preview extends View {
  init(_props, cx) {
    this.lastSeq = 0;
    this.activeSeq = 0;
    this.req = null;
    this.loading = false;
    this.status = "";
    this.error = null;
    this.note = null;
    this.pages = [];
    this.totalPages = 0;
    this.localFile = null;
    this.textContent = null;
    this.viewMode = "rendered"; // "rendered" | "source"
    this.code = null;
    this.zoom = 1;
    this.width = 520;
    this.history = [];

    if (checking()) return;
    const initial = _props?.request ?? shared("preview.request");
    if (initial) this.loadRequest(initial, cx, { fromRender: true });
  }

  close() {
    this.code?.release();
    this.code = null;
  }

  dismissPanel() {
    const overlayId = props()?.overlay;
    if (overlayId) {
      closeOverlay(overlayId);
      return;
    }
    const nodeId = findPreviewNodeId(layout());
    if (nodeId) run("layout.hide", { id: nodeId });
  }

  recordHistory(req) {
    const key = `${req.machine ?? "local"}|${req.kind}|${req.url || req.path}`;
    this.history = [
      { ...req, _key: key },
      ...this.history.filter(item => item._key !== key),
    ].slice(0, 12);
  }

  loadRequest(req, cx, opts = {}) {
    if (!req) return;
    const seq = opts.reload ? Date.now() : (req.seq || Date.now());
    this.lastSeq = req.seq || seq;
    this.activeSeq = seq;
    this.req = req;
    this.loading = true;
    this.status = req.machine ? `Fetching from ${req.machine}…` : "Loading preview…";
    this.error = null;
    this.note = null;
    this.pages = [];
    this.totalPages = 0;
    this.localFile = null;
    this.textContent = null;
    this.viewMode = req.kind === "code" ? "source" : "rendered";
    this.zoom = 1;
    this.code?.release();
    this.code = null;
    this.recordHistory(req);
    if (!opts.fromRender) cx.notify();

    const maxPages = opts.maxPages ?? 20;
    cx.spawn(async cx => {
      try {
        const res = await this.executeRender(req, maxPages, msg => {
          if (this.activeSeq !== seq) return;
          this.status = msg;
          cx.notify();
        });
        if (this.activeSeq !== seq) return;
        if (!res.ok) {
          this.error = res.error || "Preview failed";
          this.note = res.note || null;
          this.localFile = res.localFile || null;
        } else if (res.text !== undefined) {
          this.textContent = res.text;
          if (req.kind === "code") {
            const ext = req.ext || (req.path?.includes(".") ? req.path.split(".").pop().toLowerCase() : "txt");
            this.code = makeEditorState(res.text, ext, theme());
          }
        } else {
          this.pages = res.pages || [];
          this.totalPages = res.totalPages || this.pages.length;
          this.localFile = res.localFile || null;
          this.note = res.note || null;
        }
      } catch (e) {
        if (this.activeSeq === seq) this.error = String(e?.message || e);
      } finally {
        if (this.activeSeq === seq) {
          this.loading = false;
          this.status = "";
          cx.notify();
        }
      }
    });
  }

  async runRenderPy(args) {
    const script = `${appHome()}/mods/preview/render.py`;
    const r = await exec("python3", [script, "--app-home", appHome(), ...args], { timeout: 60000 });
    const out = (r.stdout || "").trim();
    if (!out) return { ok: false, error: (r.stderr || "Renderer produced no output").trim() };
    try {
      return JSON.parse(out.split("\n").pop());
    } catch {
      return { ok: false, error: `Invalid renderer output: ${out.slice(0, 240)}` };
    }
  }

  async readFilePath(req) {
    let target = req.path;
    if (req.machine && target?.startsWith("~/")) {
      const exp = await exec("python3", ["-c", "import os,sys; print(os.path.expanduser(sys.argv[1]))", target], {
        on: req.machine,
        timeout: 15000,
      }).catch(() => null);
      if (exp?.code === 0 && exp.stdout?.trim()) target = exp.stdout.trim();
    }
    const text = await readTextFile(target, { on: req.machine ?? null });
    if (text === null) return { ok: false, error: `File not found: ${target}` };
    if (text.includes("\0")) return { ok: false, error: "Binary file · no text preview" };
    return { ok: true, text };
  }

  async resolveEffectiveRequest(req, setStatus) {
    if (req.kind === "url" || req.machine || !req.path) return req;
    const localCheck = await exec("test", ["-f", req.path], { timeout: 5000 }).catch(() => null);
    if (localCheck?.code === 0) return req;

    // Local file not found: check connected remote machines in herdr-core
    const localHome = home().replace(/\/+$/, "");
    const remotePath = req.path.startsWith(`${localHome}/`)
      ? `~/${req.path.slice(localHome.length + 1)}`
      : req.path;
    const remoteMachines = (machines() || []).filter(m => m.name && m.layout === "ready");
    for (const m of remoteMachines) {
      setStatus(`Not found locally — checking ${m.name}…`);
      const check = await exec(
        "python3",
        ["-c", "import os,sys; p=os.path.expanduser(sys.argv[1]); print(p if os.path.isfile(p) else '')", remotePath],
        { on: m.name, timeout: 10000 }
      ).catch(() => null);
      const found = (check?.stdout || "").trim();
      if (check?.code === 0 && found) {
        const updated = { ...req, machine: m.name, path: found };
        if (this.req === req) this.req = updated;
        return updated;
      }
    }
    return req;
  }

  async executeRender(req, maxPages, setStatus) {
    req = await this.resolveEffectiveRequest(req, setStatus);

    // 0. Code, config, text, and Markdown files -> read directly
    if (req.kind === "code" || req.kind === "markdown") {
      setStatus(req.machine ? `Reading ${req.title} from ${req.machine}…` : `Reading ${req.title}…`);
      return this.readFilePath(req);
    }

    const homeDir = appHome();
    const tmpDir = `${homeDir}/data/preview-cache`;
    await exec("mkdir", ["-p", tmpDir]);

    // 1. Remote localhost URL -> screenshot on the remote machine
    if (req.kind === "url" && req.machine && isLocalhostUrl(req.url)) {
      setStatus(`Rendering ${req.url} on ${req.machine}…`);
      const remote = await exec("python3", ["-c", REMOTE_CHROME_URL_PY, req.url], {
        on: req.machine,
        timeout: 35000,
      });
      const lines = (remote.stdout || "").trim().split("\n");
      const first = lines[0] || "";
      if (first === "OK" && lines[1]) {
        const b64Path = `${tmpDir}/tmp-${Date.now()}.b64`;
        await writeTextFile(b64Path, lines.slice(1).join(""), null);
        return this.runRenderPy(["--mode", "png-b64", "--base64-file", b64Path, "--input", req.url, "--name", "localhost.png"]);
      }
      return {
        ok: false,
        error: first.startsWith("ERR:") ? first.slice(4) : (remote.stderr || "Could not render remote localhost URL").trim(),
        note: `Tip: ${req.url} is bound to ${req.machine}'s localhost.`,
      };
    }

    // 2. General HTTP/HTTPS URL -> render locally with headless Chrome (or PDF/image download)
    if (req.kind === "url") {
      setStatus(`Loading ${req.url}…`);
      return this.runRenderPy(["--mode", "url", "--input", req.url, "--max-pages", String(maxPages)]);
    }

    // 3. Remote file (PDF / HTML / image)
    if (req.machine) {
      let remoteHtmlPdfPath = null;
      if (req.kind === "html") {
        setStatus(`Rendering HTML on ${req.machine}…`);
        const shot = await exec("python3", ["-c", REMOTE_HTML_CHROME_PY, req.path], {
          on: req.machine,
          cwd: req.cwd || undefined,
          timeout: 35000,
        }).catch(() => null);
        const sLines = (shot?.stdout || "").trim().split("\n");
        if (sLines[0]?.startsWith("OK:") && sLines[1]) {
          remoteHtmlPdfPath = `${tmpDir}/tmp-html-${Date.now()}.b64`;
          await writeTextFile(remoteHtmlPdfPath, sLines.slice(1).join(""), null);
        }
      }

      setStatus(`Fetching ${req.title} from ${req.machine}…`);
      const fetched = await exec("python3", ["-c", REMOTE_FETCH_PY, req.path], {
        on: req.machine,
        cwd: req.cwd || undefined,
        timeout: 30000,
      });
      const lines = (fetched.stdout || "").trim().split("\n");
      const header = lines[0] || "";
      if (header.startsWith("ERR:")) {
        return { ok: false, error: header.slice(4) };
      }

      if (remoteHtmlPdfPath) {
        let localHtml = null;
        if (header.startsWith("OK:") && lines[1]) {
          localHtml = `${tmpDir}/html-${Date.now()}-${(req.title || "page.html").replace(/[^A-Za-z0-9._-]+/g, "_")}`;
          const b64Src = `${tmpDir}/tmp-src-${Date.now()}.b64`;
          await writeTextFile(b64Src, lines.slice(1).join(""), null);
          await exec("python3", ["-c", "import base64,os,sys; open(sys.argv[2],'wb').write(base64.b64decode(open(sys.argv[1]).read())); os.remove(sys.argv[1])", b64Src, localHtml]);
        }
        const rendered = await this.runRenderPy([
          "--mode", "pdf",
          "--base64-file", remoteHtmlPdfPath,
          "--name", `${req.title || "page"}.pdf`,
          "--max-pages", String(maxPages),
        ]);
        rendered.kind = "html";
        if (localHtml) rendered.localFile = localHtml;
        return rendered;
      }

      if (header.startsWith("LARGE:")) {
        const remoteAbs = header.slice(6);
        setStatus(`Downloading large file via scp from ${req.machine}…`);
        return this.runRenderPy([
          "--mode", req.kind,
          "--scp-source", `${req.machine}:${remoteAbs}`,
          "--name", req.title || "file",
          "--max-pages", String(maxPages),
        ]);
      }

      if (header.startsWith("OK:") && lines[1]) {
        const b64Path = `${tmpDir}/tmp-${Date.now()}.b64`;
        await writeTextFile(b64Path, lines.slice(1).join(""), null);
        setStatus(`Rendering ${badgeLabel(req)}…`);
        return this.runRenderPy([
          "--mode", req.kind,
          "--base64-file", b64Path,
          "--name", req.title || "file",
          "--max-pages", String(maxPages),
        ]);
      }

      return { ok: false, error: (fetched.stderr || `Could not read ${req.path} on ${req.machine}`).trim() };
    }

    // 4. Local file
    setStatus(`Rendering ${req.title}…`);
    return this.runRenderPy([
      "--mode", req.kind,
      "--input", req.path,
      "--name", req.title || "file",
      "--max-pages", String(maxPages),
    ]);
  }

  toggleSource(cx) {
    if (this.viewMode === "source") {
      this.viewMode = "rendered";
      cx.notify();
      return;
    }
    this.viewMode = "source";
    if (this.code) {
      cx.notify();
      return;
    }
    const req = this.req;
    if (this.textContent !== null) {
      this.code = makeEditorState(this.textContent, req?.kind === "markdown" ? "md" : "html", theme());
      cx.notify();
      return;
    }
    const localFile = this.localFile;
    cx.spawn(async cx => {
      try {
        const text = localFile
          ? await readTextFile(localFile)
          : req?.path
            ? (await this.readFilePath(req)).text ?? null
            : null;
        if (this.req !== req) return;
        if (text !== null) {
          this.textContent = text;
          this.code = makeEditorState(text, req?.kind === "markdown" ? "md" : "html", theme());
        }
      } finally {
        cx.notify();
      }
    });
  }

  btn(id, label, onClick, t, active = false) {
    return div()
      .id(id)
      .px(7)
      .py(3)
      .rounded(6)
      .text_size(11.5)
      .cursor_pointer()
      .flex_none()
      .bg(active ? t.selected : t.surface)
      .text_color(active ? t.foreground : t.muted)
      .border_1()
      .border_color(t.border)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);
  }

  renderEmpty(t) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .p(16)
      .gap(12)
      .overflow_y_scrollbar()
      .child(div().text_size(13).font_medium().text_color(t.foreground).child("Preview Panel"))
      .child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child("Cmd/Ctrl-click any PDF, HTML, Markdown, code/JSON file, image, or URL in a local or remote terminal to view it here.")
      )
      .when(this.history.length > 0, el =>
        el
          .child(div().pt(6).text_size(11.5).font_medium().text_color(t.dim).child("Recent"))
          .children(
            this.history.map((item, i) =>
              h_flex()
                .id(`hist-${i}`)
                .px(8)
                .py(6)
                .gap(8)
                .rounded(7)
                .items_center()
                .cursor_pointer()
                .hover(s => s.bg(t.hover))
                .on_click((_e, cx) => this.loadRequest(item, cx, { reload: true }))
                .child(
                  div()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .text_size(10)
                    .font_semibold()
                    .bg(t.surface)
                    .text_color(badgeColor(item.kind, t))
                    .child(badgeLabel(item))
                )
                .when(Boolean(item.machine), row =>
                  row.child(div().px(5).py(1).rounded(4).text_size(10).bg(t.raised).text_color(t.muted).child(item.machine))
                )
                .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(item.title || item.url || item.path))
            )
          )
      );
  }

  render(cx) {
    if (!props()?.request) {
      const incoming = shared("preview.request");
      if (!checking() && incoming?.seq && incoming.seq !== this.lastSeq) {
        this.loadRequest(incoming, cx, { fromRender: true });
      }
    }

    const t = theme();
    const bare = props()?.bare === true;
    const font = this.viewMode === "source" && this.code ? settings() : null;
    const req = this.req;
    const availWidth = Math.max(200, Math.round((this.width - 28) * this.zoom));
    const subLabel = req
      ? (req.url || `${req.machine ? `${req.machine}:` : ""}${req.path || ""}${req.line ? `:${req.line}` : ""}`)
      : "";

    return v_flex()
      .id("preview-root")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .on_size_change((size, cx) => {
        if (size?.width && Math.abs(size.width - this.width) > 4) {
          this.width = size.width;
          cx.notify();
        }
      })
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      // Top header row
      .child(
        h_flex()
          .h(bare ? 32 : 42)
          .flex_none()
          .px(12)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .when(Boolean(req), el =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .text_size(10)
                .font_semibold()
                .flex_none()
                .bg(t.surface)
                .text_color(badgeColor(req.kind, t))
                .child(badgeLabel(req))
            )
          )
          .when(Boolean(req?.machine), el =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .text_size(10)
                .flex_none()
                .bg(t.raised)
                .text_color(t.muted)
                .child(req.machine)
            )
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_medium()
              .text_size(12.5)
              .child(req ? (req.title || req.url || req.path) : "Preview")
          )
          .child(
            div()
              .id("preview-close")
              .w(22)
              .h(22)
              .flex_none()
              .rounded(6)
              .cursor_pointer()
              .text_center()
              .text_color(t.muted)
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.dismissPanel())
              .child("×")
          )
      )
      // Toolbar row when a request is active
      .when(Boolean(req), el =>
        el.child(
          h_flex()
            .flex_none()
            .px(10)
            .py(6)
            .gap(6)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(this.btn("pv-reload", "↻ Reload", (_e, cx) => this.loadRequest(req, cx, { reload: true }), t))
            .when(req.kind === "html" || req.kind === "markdown", row =>
              row.child(
                this.btn(
                  "pv-source",
                  this.viewMode === "source" ? "Rendered" : "Source",
                  (_e, cx) => this.toggleSource(cx),
                  t,
                  this.viewMode === "source"
                )
              )
            )
            .when(this.viewMode === "rendered" && this.pages.length > 0, row =>
              row
                .child(
                  this.btn(
                    "pv-zoom-out",
                    "−",
                    (_e, cx) => {
                      this.zoom = Math.max(0.5, +(this.zoom - 0.25).toFixed(2));
                      cx.notify();
                    },
                    t
                  )
                )
                .child(
                  this.btn(
                    "pv-zoom-fit",
                    `${Math.round(this.zoom * 100)}%`,
                    (_e, cx) => {
                      this.zoom = 1;
                      cx.notify();
                    },
                    t
                  )
                )
                .child(
                  this.btn(
                    "pv-zoom-in",
                    "+",
                    (_e, cx) => {
                      this.zoom = Math.min(2.5, +(this.zoom + 0.25).toFixed(2));
                      cx.notify();
                    },
                    t
                  )
                )
            )
        )
      )
      // Sub-bar showing full path/URL
      .when(Boolean(req), el =>
        el.child(
          div()
            .flex_none()
            .px(12)
            .py(4)
            .text_size(11)
            .text_color(t.dim)
            .truncate()
            .border_b(1)
            .border_color(t.border)
            .child(subLabel)
        )
      )
      // Body
      .when(!req, el => el.child(this.renderEmpty(t)))
      .when(Boolean(req) && this.loading, el =>
        el.child(
          v_flex()
            .flex_1()
            .min_h(0)
            .p(20)
            .gap(8)
            .child(div().text_size(12.5).text_color(t.muted).child(this.status || "Loading preview…"))
        )
      )
      .when(Boolean(req) && !this.loading && Boolean(this.error), el =>
        el.child(
          v_flex()
            .flex_1()
            .min_h(0)
            .p(16)
            .gap(10)
            .child(div().text_size(12.5).font_medium().text_color(t.ansi1).child("Preview unavailable"))
            .child(div().text_size(12).text_color(t.muted).child(this.error))
            .when(Boolean(this.note), box => box.child(div().text_size(11.5).text_color(t.dim).child(this.note)))
        )
      )
      .when(Boolean(req) && !this.loading && !this.error && this.viewMode === "source", el =>
        el.child(
          this.code
            ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
            : div().p(16).text_size(12).text_color(t.dim).child("Loading source…")
        )
      )
      .when(Boolean(req) && !this.loading && !this.error && this.viewMode === "rendered" && req.kind === "markdown", el =>
        el.child(
          v_flex()
            .id("preview-md-scroll")
            .flex_1()
            .min_h(0)
            .p(16)
            .overflow_y_scrollbar()
            .child(TextView.markdown(`pv-md-${this.activeSeq}`, this.textContent || "").w_full())
        )
      )
      .when(Boolean(req) && !this.loading && !this.error && this.viewMode === "rendered" && req.kind !== "markdown", el =>
        el.child(
          v_flex()
            .id("preview-scroll")
            .flex_1()
            .min_h(0)
            .p(12)
            .gap(12)
            .overflow_y_scrollbar()
            .when(Boolean(this.note), box =>
              box.child(
                div()
                  .px(10)
                  .py(7)
                  .rounded(7)
                  .bg(t.surface)
                  .border_1()
                  .border_color(t.border)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(this.note)
              )
            )
            .children(
              this.pages.map((page, i) => {
                const drawW = availWidth;
                const drawH = Math.max(40, Math.round((drawW * (page.height || 900)) / (page.width || 1200)));
                return v_flex()
                  .id(`pv-page-${i}`)
                  .flex_none()
                  .gap(4)
                  .when(this.pages.length > 1 && Boolean(page.label), card =>
                    card.child(div().text_size(11).text_color(t.dim).child(page.label))
                  )
                  .child(
                    div()
                      .w(drawW)
                      .h(drawH)
                      .flex_none()
                      .rounded(6)
                      .overflow_hidden()
                      .bg("#ffffff")
                      .border_1()
                      .border_color(t.border)
                      .child(image(page.path).w(drawW).h(drawH).flex_none())
                  );
              })
            )
            .when(req.kind === "pdf" && this.totalPages > this.pages.length, box =>
              box.child(
                h_flex()
                  .pt(4)
                  .child(
                    this.btn(
                      "pv-load-all",
                      `Load all ${this.totalPages} pages`,
                      (_e, cx) => this.loadRequest(req, cx, { reload: true, maxPages: Math.min(this.totalPages, 200) }),
                      t
                    )
                  )
              )
            )
        )
      );
  }
}
