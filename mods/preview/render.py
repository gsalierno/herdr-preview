#!/usr/bin/env python3
"""Render PDF, HTML, image, or URL previews into PNGs inside Herdr's cache."""

import argparse
import base64
import glob
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse

MAX_CACHE_ENTRIES = 15

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    shutil.which("google-chrome"),
    shutil.which("chromium"),
    shutil.which("chromium-browser"),
]

PDFTOPPM_CANDIDATES = [
    shutil.which("pdftoppm"),
    "/opt/homebrew/bin/pdftoppm",
    "/usr/local/bin/pdftoppm",
    "/usr/bin/pdftoppm",
]

PDFINFO_CANDIDATES = [
    shutil.which("pdfinfo"),
    "/opt/homebrew/bin/pdfinfo",
    "/usr/local/bin/pdfinfo",
    "/usr/bin/pdfinfo",
]

PDFKIT_JXA = r"""
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("Quartz");

function run(argv) {
  var pdfPath = argv[0];
  var outDir = argv[1];
  var maxPages = parseInt(argv[2] || "20", 10);
  var scale = parseFloat(argv[3] || "2.0");
  var url = $.NSURL.fileURLWithPath(pdfPath);
  var doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc || doc.isNil()) {
    return JSON.stringify({ ok: false, error: "PDFKit could not open PDF" });
  }
  var total = Number(doc.pageCount);
  var count = Math.min(total, maxPages);
  var pages = [];
  for (var i = 0; i < count; i++) {
    var page = doc.pageAtIndex(i);
    var bounds = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    var w = Math.max(1, Math.round(Number(bounds.size.width) * scale));
    var h = Math.max(1, Math.round(Number(bounds.size.height) * scale));
    var img = page.thumbnailOfSizeForBox($.NSMakeSize(w, h), $.kPDFDisplayBoxMediaBox);
    var tiff = img.TIFFRepresentation;
    var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    var name = "page-" + ("000" + (i + 1)).slice(-3) + ".png";
    var dest = outDir + "/" + name;
    png.writeToFileAtomically(dest, true);
    pages.push({
      file: dest,
      width: Number(rep.pixelsWide),
      height: Number(rep.pixelsHigh),
      label: "Page " + (i + 1) + " / " + total
    });
  }
  return JSON.stringify({ ok: true, totalPages: total, pages: pages });
}
"""


def first_exec(candidates):
    for c in candidates:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


def safe_name(name, fallback="file"):
    base = os.path.basename(name or "").strip()
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base)
    return base or fallback


def png_dimensions(path):
    try:
        with open(path, "rb") as f:
            hdr = f.read(24)
        if len(hdr) >= 24 and hdr[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", hdr[16:24])
            if w > 0 and h > 0:
                return w, h
    except Exception:
        pass
    return None


def gif_dimensions(path):
    try:
        with open(path, "rb") as f:
            hdr = f.read(10)
        if len(hdr) >= 10 and hdr[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", hdr[6:10])
            if w > 0 and h > 0:
                return w, h
    except Exception:
        pass
    return None


def svg_dimensions(path):
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            head = f.read(4096)
        m = re.search(r'viewBox\s*=\s*["\']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)', head)
        if m:
            w, h = float(m.group(1)), float(m.group(2))
            if w > 0 and h > 0:
                return int(round(w)), int(round(h))
        wm = re.search(r'\bwidth\s*=\s*["\']\s*([\d.]+)', head)
        hm = re.search(r'\bheight\s*=\s*["\']\s*([\d.]+)', head)
        if wm and hm:
            w, h = float(wm.group(1)), float(hm.group(1))
            if w > 0 and h > 0:
                return int(round(w)), int(round(h))
    except Exception:
        pass
    return None


def sips_dimensions(path):
    sips = shutil.which("sips") or "/usr/bin/sips"
    if not os.path.isfile(sips):
        return None
    try:
        r = subprocess.run(
            [sips, "-g", "pixelWidth", "-g", "pixelHeight", path],
            capture_output=True,
            text=True,
            timeout=5,
        )
        w = h = None
        for line in r.stdout.splitlines():
            if "pixelWidth:" in line:
                w = int(line.split(":")[-1].strip())
            elif "pixelHeight:" in line:
                h = int(line.split(":")[-1].strip())
        if w and h:
            return w, h
    except Exception:
        pass
    return None


def image_dimensions(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".png":
        d = png_dimensions(path)
        if d:
            return d
    elif ext == ".gif":
        d = gif_dimensions(path)
        if d:
            return d
    elif ext == ".svg":
        d = svg_dimensions(path)
        if d:
            return d
    return png_dimensions(path) or sips_dimensions(path) or (1200, 900)


def prune_cache(cache_root):
    try:
        dirs = []
        for entry in os.listdir(cache_root):
            full = os.path.join(cache_root, entry)
            if os.path.isdir(full):
                dirs.append((os.path.getmtime(full), full))
        dirs.sort(reverse=True)
        for _, old in dirs[MAX_CACHE_ENTRIES:]:
            shutil.rmtree(old, ignore_errors=True)
    except Exception:
        pass


def pdf_total_pages(pdf_path):
    pdfinfo = first_exec(PDFINFO_CANDIDATES)
    if not pdfinfo:
        return None
    try:
        r = subprocess.run([pdfinfo, pdf_path], capture_output=True, text=True, timeout=10)
        for line in r.stdout.splitlines():
            if line.startswith("Pages:"):
                return int(line.split(":", 1)[1].strip())
    except Exception:
        pass
    return None


def render_pdf_pdfkit(pdf_path, run_dir, app_home, dpi, max_pages):
    osascript = "/usr/bin/osascript"
    if not os.path.isfile(osascript):
        return None
    scale = max(1.0, min(3.0, dpi / 72.0))
    jxa_path = os.path.join(run_dir, "_pdfkit.js")
    with open(jxa_path, "w", encoding="utf-8") as f:
        f.write(PDFKIT_JXA)
    try:
        r = subprocess.run(
            [osascript, "-l", "JavaScript", jxa_path, os.path.abspath(pdf_path), run_dir, str(max_pages), f"{scale:.2f}"],
            capture_output=True,
            text=True,
            timeout=60,
        )
    finally:
        try:
            os.remove(jxa_path)
        except OSError:
            pass

    if r.returncode != 0:
        return {"ok": False, "error": (r.stderr or r.stdout or "PDFKit rendering failed").strip()[:400]}

    try:
        data = json.loads((r.stdout or "").strip().splitlines()[-1])
    except Exception:
        return {"ok": False, "error": f"PDFKit returned unexpected output: {(r.stdout or '')[:200]}"}

    if not data.get("ok"):
        return {"ok": False, "error": data.get("error") or "PDFKit failed"}

    total = int(data.get("totalPages") or 0)
    pages = []
    for p in data.get("pages") or []:
        fp = p["file"]
        w, h = png_dimensions(fp) or (int(p.get("width") or 1200), int(p.get("height") or 1550))
        pages.append({
            "path": os.path.relpath(fp, app_home),
            "width": w,
            "height": h,
            "label": p.get("label") or "",
        })

    note = f"Showing first {len(pages)} of {total} pages." if total > len(pages) else None
    return {
        "ok": True,
        "kind": "pdf",
        "pages": pages,
        "totalPages": total or len(pages),
        "localFile": pdf_path,
        "note": note,
    }


def render_pdf(pdf_path, run_dir, app_home, dpi, max_pages):
    # Prefer native macOS PDFKit on Darwin (zero third-party dependencies).
    if sys.platform == "darwin":
        res = render_pdf_pdfkit(pdf_path, run_dir, app_home, dpi, max_pages)
        if res is not None:
            return res

    pdftoppm = first_exec(PDFTOPPM_CANDIDATES)
    if not pdftoppm:
        return {"ok": False, "error": "No PDF renderer available (install poppler-utils / pdftoppm)"}

    total = pdf_total_pages(pdf_path)
    prefix = os.path.join(run_dir, "page")
    cmd = [pdftoppm, "-png", "-r", str(dpi), "-f", "1", "-l", str(max_pages), pdf_path, prefix]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        err = (r.stderr or r.stdout or "pdftoppm failed").strip()
        return {"ok": False, "error": err[:400]}

    files = sorted(glob.glob(f"{prefix}-*.png"))
    if not files:
        return {"ok": False, "error": "No pages rendered from PDF"}

    pages = []
    for i, f in enumerate(files, 1):
        w, h = image_dimensions(f)
        pages.append({
            "path": os.path.relpath(f, app_home),
            "width": w,
            "height": h,
            "label": f"Page {i}" + (f" / {total}" if total else ""),
        })

    note = f"Showing first {len(pages)} of {total} pages." if total and total > len(pages) else None
    return {
        "ok": True,
        "kind": "pdf",
        "pages": pages,
        "totalPages": total or len(pages),
        "localFile": pdf_path,
        "note": note,
    }


def render_with_chrome(target_url, out_png, width=1280, height=2200):
    chrome = first_exec(CHROME_CANDIDATES)
    if not chrome:
        return False, "Google Chrome or Chromium not found"

    with tempfile.TemporaryDirectory(prefix="herdr-chrome-") as prof:
        cmd = [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--hide-scrollbars",
            f"--user-data-dir={prof}",
            f"--window-size={width},{height}",
            f"--screenshot={out_png}",
            target_url,
        ]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
        except subprocess.TimeoutExpired:
            return False, "Timed out rendering page in headless Chrome"

    if not os.path.isfile(out_png) or os.path.getsize(out_png) == 0:
        err = (r.stderr or r.stdout or "Chrome produced no screenshot").strip()
        return False, err[:400]
    return True, None


def render_html_as_pdf_pages(html_path, run_dir, app_home, dpi, max_pages):
    chrome = first_exec(CHROME_CANDIDATES)
    if not chrome:
        return None
    print_html = os.path.join(run_dir, "_print.html")
    try:
        with open(html_path, "r", encoding="utf-8", errors="ignore") as f:
            src = f.read()
        inject = "<style>*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;}</style>"
        if "</head>" in src.lower():
            idx = src.lower().index("</head>")
            src = src[:idx] + inject + src[idx:]
        else:
            src = inject + src
        with open(print_html, "w", encoding="utf-8") as f:
            f.write(src)
    except Exception:
        print_html = html_path

    tmp_pdf = os.path.join(run_dir, "_html.pdf")
    file_url = "file://" + urllib.parse.quote(os.path.abspath(print_html))
    with tempfile.TemporaryDirectory(prefix="herdr-chrome-pdf-") as prof:
        cmd = [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--no-pdf-header-footer",
            f"--user-data-dir={prof}",
            f"--print-to-pdf={tmp_pdf}",
            file_url,
        ]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        except subprocess.TimeoutExpired:
            return None

    if r.returncode != 0 or not os.path.isfile(tmp_pdf) or os.path.getsize(tmp_pdf) == 0:
        return None

    res = render_pdf(tmp_pdf, run_dir, app_home, dpi, max_pages)
    try:
        os.remove(tmp_pdf)
        if print_html != html_path:
            os.remove(print_html)
    except OSError:
        pass
    if res.get("ok"):
        res["kind"] = "html"
        res["localFile"] = html_path
        return res
    return None


def render_html(html_path, run_dir, app_home, width, height, dpi=150, max_pages=20):
    paginated = render_html_as_pdf_pages(html_path, run_dir, app_home, dpi, max_pages)
    if paginated and paginated.get("ok"):
        return paginated

    out_png = os.path.join(run_dir, "rendered.png")
    file_url = "file://" + urllib.parse.quote(os.path.abspath(html_path))
    ok, err = render_with_chrome(file_url, out_png, width=width, height=height)
    if not ok:
        return {"ok": False, "error": err, "localFile": html_path}

    w, h = image_dimensions(out_png)
    return {
        "ok": True,
        "kind": "html",
        "pages": [{
            "path": os.path.relpath(out_png, app_home),
            "width": w,
            "height": h,
            "label": "Rendered HTML",
        }],
        "localFile": html_path,
    }


def render_image(img_path, run_dir, app_home, display_name):
    dest = os.path.join(run_dir, safe_name(display_name or os.path.basename(img_path), "image.png"))
    if os.path.abspath(img_path) != os.path.abspath(dest):
        shutil.copy2(img_path, dest)
    w, h = image_dimensions(dest)
    return {
        "ok": True,
        "kind": "image",
        "pages": [{
            "path": os.path.relpath(dest, app_home),
            "width": w,
            "height": h,
            "label": os.path.basename(dest),
        }],
        "localFile": dest,
    }


def render_url(url, run_dir, app_home, dpi, max_pages, width, height):
    parsed = urllib.parse.urlparse(url)
    path_lower = parsed.path.lower()

    if path_lower.endswith(".pdf"):
        dest = os.path.join(run_dir, safe_name(os.path.basename(parsed.path), "document.pdf"))
        r = subprocess.run(["curl", "-fsSL", "--max-time", "20", "-o", dest, url], capture_output=True, text=True)
        if r.returncode == 0 and os.path.isfile(dest):
            with open(dest, "rb") as f:
                magic = f.read(5)
            if magic == b"%PDF-":
                res = render_pdf(dest, run_dir, app_home, dpi, max_pages)
                res["url"] = url
                return res

    if any(path_lower.endswith(ext) for ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg")):
        dest = os.path.join(run_dir, safe_name(os.path.basename(parsed.path), "image.png"))
        r = subprocess.run(["curl", "-fsSL", "--max-time", "20", "-o", dest, url], capture_output=True, text=True)
        if r.returncode == 0 and os.path.isfile(dest) and os.path.getsize(dest) > 0:
            res = render_image(dest, run_dir, app_home, os.path.basename(dest))
            res["url"] = url
            return res

    out_png = os.path.join(run_dir, "page.png")
    ok, err = render_with_chrome(url, out_png, width=width, height=height)
    if not ok:
        return {"ok": False, "error": err, "url": url}

    w, h = image_dimensions(out_png)
    return {
        "ok": True,
        "kind": "url",
        "pages": [{
            "path": os.path.relpath(out_png, app_home),
            "width": w,
            "height": h,
            "label": parsed.netloc or url,
        }],
        "url": url,
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--app-home", required=True)
    p.add_argument("--mode", required=True, choices=["pdf", "html", "image", "url", "png-b64"])
    p.add_argument("--input", default="")
    p.add_argument("--base64-file", default="")
    p.add_argument("--scp-source", default="")
    p.add_argument("--name", default="")
    p.add_argument("--dpi", type=int, default=150)
    p.add_argument("--max-pages", type=int, default=20)
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=2200)
    args = p.parse_args()

    cache_root = os.path.join(args.app_home, "data", "preview-cache")
    os.makedirs(cache_root, exist_ok=True)
    run_id = f"p{int(time.time() * 1000)}-{os.getpid()}"
    run_dir = os.path.join(cache_root, run_id)
    os.makedirs(run_dir, exist_ok=True)

    try:
        local_path = args.input

        if args.base64_file:
            fallback = "preview.png" if args.mode == "png-b64" else f"file.{args.mode}"
            dest = os.path.join(run_dir, safe_name(args.name, fallback))
            with open(args.base64_file, "r", encoding="utf-8") as f:
                raw_b64 = f.read().strip()
            with open(dest, "wb") as out:
                out.write(base64.b64decode(raw_b64))
            try:
                os.remove(args.base64_file)
            except OSError:
                pass
            local_path = dest

        elif args.scp_source:
            dest = os.path.join(run_dir, safe_name(args.name, f"file.{args.mode}"))
            r = subprocess.run(
                ["scp", "-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.scp_source, dest],
                capture_output=True,
                text=True,
                timeout=45,
            )
            if r.returncode != 0 or not os.path.isfile(dest):
                err = (r.stderr or r.stdout or f"scp failed for {args.scp_source}").strip()
                print(json.dumps({"ok": False, "error": err[:400]}))
                return
            local_path = dest

        if args.mode == "png-b64":
            res = render_image(local_path, run_dir, args.app_home, args.name or "preview.png")
            if args.input:
                res["url"] = args.input
                res["kind"] = "url"
        elif args.mode == "pdf":
            res = render_pdf(local_path, run_dir, args.app_home, args.dpi, args.max_pages)
        elif args.mode == "html":
            res = render_html(local_path, run_dir, args.app_home, args.width, args.height, args.dpi, args.max_pages)
        elif args.mode == "image":
            res = render_image(local_path, run_dir, args.app_home, args.name or os.path.basename(local_path))
        elif args.mode == "url":
            res = render_url(args.input, run_dir, args.app_home, args.dpi, args.max_pages, args.width, args.height)
        else:
            res = {"ok": False, "error": f"Unsupported mode: {args.mode}"}

        prune_cache(cache_root)
        print(json.dumps(res))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))


if __name__ == "__main__":
    main()
