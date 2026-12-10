import { home, layout, openOverlay, run, setShared } from "herdr";

// Pass interactive OAuth / SSO login links through to the system browser.
const AUTH_URL_RE = /^https?:\/\/(accounts\.google\.com|login\.microsoftonline\.com|auth\.|sso\.|[^/]*\/(oauth|oauth2|sso|signin|login)\b)/i;

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);
const MD_EXTS = new Set(["md", "markdown"]);
const CODE_EXTS = new Set([
  "json", "jsonc", "py", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
  "yaml", "yml", "toml", "sh", "bash", "zsh", "sql", "csv", "tsv", "txt", "log",
  "css", "scss", "less", "xml", "ini", "cfg", "conf", "env", "rs", "go", "java",
  "kt", "swift", "c", "h", "cc", "cpp", "hpp", "rb", "php", "tf", "tfvars",
  "hcl", "vue", "svelte", "proto", "graphql",
]);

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

function revealPreviewPanel() {
  const nodeId = findPreviewNodeId(layout());
  if (nodeId) {
    run("layout.show", { id: nodeId });
  } else {
    openOverlay({
      mod: "preview",
      kind: "window",
      key: "herdr-preview",
      width: 0.45,
      height: 0.82,
    });
  }
}

function stripFileUri(raw) {
  let s = raw;
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\/(?:localhost)?/i, "");
    s = s.replace(/[?#].*$/, "");
    try { s = decodeURIComponent(s); } catch {}
  } else {
    s = s.replace(/(?::\d+(?::\d+)?|:\d+-\d+|#L\d+(?:-L?\d+)?)$/i, "");
  }
  return s;
}

function fileInfo(path) {
  const m = path.match(/\.([a-z0-9]+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === "pdf") return { kind: "pdf", ext };
  if (ext === "html" || ext === "htm") return { kind: "html", ext };
  if (IMAGE_EXTS.has(ext)) return { kind: "image", ext };
  if (MD_EXTS.has(ext)) return { kind: "markdown", ext };
  if (CODE_EXTS.has(ext)) return { kind: "code", ext };
  return null;
}

function basename(p) {
  const clean = (p || "").replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean || "Preview";
}

function urlTitle(url) {
  try {
    const u = url.replace(/^https?:\/\//i, "");
    const idx = u.indexOf("/");
    if (idx === -1) return u;
    const host = u.slice(0, idx);
    const tail = u.slice(idx).replace(/[?#].*$/, "").replace(/\/+$/, "");
    const seg = tail.split("/").filter(Boolean).pop();
    return seg ? `${seg} · ${host}` : host;
  } catch {
    return url;
  }
}

function resolvePath(raw, localPath, machine, cwd) {
  if (!machine && localPath) return localPath;
  let p = stripFileUri(raw || "");
  if (!p) return null;
  if (p.startsWith("/")) return p;
  if (p.startsWith("~/")) return machine ? p : `${home()}/${p.slice(2)}`;
  if (cwd) return `${cwd.replace(/\/+$/, "")}/${p.replace(/^\.\//, "")}`;
  return p;
}

export async function handleLink(click) {
  const { link, source } = click ?? {};
  if (!link) return "pass";

  const machine = source?.machine ?? null;
  const cwd = source?.cwd ?? null;

  if (link.kind === "url") {
    const url = link.url || link.raw || "";
    if (!url || AUTH_URL_RE.test(url)) return "pass";

    setShared("preview.request", {
      seq: Date.now(),
      kind: "url",
      url,
      raw: link.raw || url,
      machine,
      cwd,
      title: urlTitle(url),
    });
    revealPreviewPanel();
    return "handled";
  }

  if (link.kind === "file") {
    const resolved = resolvePath(link.raw, link.path, machine, cwd);
    if (!resolved) return "pass";
    const info = fileInfo(resolved);
    if (!info) return "pass";

    setShared("preview.request", {
      seq: Date.now(),
      kind: info.kind,
      ext: info.ext,
      path: resolved,
      raw: link.raw || resolved,
      line: link.line ?? null,
      machine,
      cwd,
      title: basename(resolved),
    });
    revealPreviewPanel();
    return "handled";
  }

  return "pass";
}
