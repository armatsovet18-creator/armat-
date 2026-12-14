#!/usr/bin/env python3
"""Find and fetch pictures / footage from the internet for a «Чёрная хроника» video.

Sources (reachable from the cloud session): Pexels (stock VIDEO + photos, free Pexels licence; the API key
is a network secret of the environment, injected by the proxy into api.pexels.com), Wikimedia Commons (photos + video, free licences,
incl. public-domain US military/NASA footage), Openverse (CC photos from Flickr etc., through its proxy).

  find_media.py search <video_dir> "<query>" [--type image|video|any] [--n 12] [--src pexels,commons,openverse]
      -> numbered candidates (title, size, licence) + a contact sheet
         <video_dir>/input/search/<slug>.jpg  — LOOK at it before picking.
  find_media.py get <video_dir> <name> <query-slug>:<n> | <url> [--from S] [--dur S]
      -> assets/media/<name>.jpg (stills: ≥1600 px wide where possible)
         assets/media/<name>.mp4 (video: H.264, 1280 px, no sound, trimmed to --from/--dur, ≤ 30 s)
         + a line in assets/media/credits.json (source page, author, licence)

Only the standard library + ffmpeg + Pillow. Polite to the APIs: a real User-Agent, ≤ 1 request/s, retries on 429.
"""
import json, os, re, subprocess, sys, time, urllib.parse, urllib.request
from io import BytesIO

# Wikimedia's robot policy wants a contact in the User-Agent (https://w.wiki/4wJS). Set WIKIMEDIA_CONTACT
# (an e-mail or URL the owner agreed to publish) to get fewer 429s on big files; never put one in silently.
UA = "ArmatChronicleToolkit/1.1 (video editing helper" + (f"; {os.environ['WIKIMEDIA_CONTACT']}" if os.environ.get("WIKIMEDIA_CONTACT") else "") + ") python-urllib"
_last = [0.0]


def http(url, binary=False, tries=8):
    for k in range(tries):
        wait = 1.0 - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        try:
            hdr = {"User-Agent": UA, "Accept": "*/*"}
            if "api.pexels.com" in url:  # the proxy overwrites this placeholder with the saved key
                hdr["Authorization"] = os.environ.get("PEXELS_API_KEY", "proxy-injected")
            req = urllib.request.Request(url, headers=hdr)
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            return data if binary else json.loads(data)
        except urllib.error.HTTPError as e:
            if e.code in (429, 503) and k < tries - 1:
                ra = (e.headers or {}).get("retry-after") if e.headers else None
                w = min(120, max(int(ra) + 2 if ra and str(ra).isdigit() else 0, 10 * 2 ** k))
                print(f"  … {urllib.parse.urlsplit(url).hostname}: rate limited, waiting {w} s", file=sys.stderr)
                time.sleep(w); continue
            raise
        except (urllib.error.URLError, TimeoutError):
            if k < tries - 1:
                time.sleep(3); continue
            raise


def slugify(s):
    tr = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюя", ["a","b","v","g","d","e","e","zh","z","i","y","k","l","m","n","o","p","r","s","t","u","f","h","ts","ch","sh","sch","","y","","e","yu","ya"]))
    s = "".join(tr.get(c, c) for c in s.lower())
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:48] or "q"


def strip_html(s):
    return re.sub(r"<[^>]+>", "", s or "").strip()


# ---------------------------------------------------------------- sources
def commons(q, kind, n):
    ft = {"image": " filetype:bitmap", "video": " filetype:video", "any": ""}[kind]
    p = {"action": "query", "format": "json", "generator": "search", "gsrsearch": q + ft, "gsrnamespace": 6,
         "gsrlimit": n, "prop": "imageinfo|videoinfo", "iiprop": "url|size|mime|extmetadata", "iiurlwidth": 330,
         "viprop": "url|size|mime|derivatives", "viurlwidth": 330}
    for k in range(5):  # CirrusSearch answers {"error": "too busy"} under load: wait and ask again
        d = http("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(p))
        if "error" not in d: break
        print(f"  … commons: {d['error'].get('code')}, waiting {20 * (k + 1)} s", file=sys.stderr); time.sleep(20 * (k + 1))
    else:
        raise RuntimeError(d["error"].get("info"))
    out = []
    for pg in sorted(d.get("query", {}).get("pages", {}).values(), key=lambda x: x.get("index", 0)):
        ii = (pg.get("imageinfo") or [{}])[0]; vi = (pg.get("videoinfo") or [{}])[0]
        mime = ii.get("mime") or vi.get("mime") or ""
        md = ii.get("extmetadata", {})
        is_vid = mime.startswith("video") or mime == "application/ogg"
        c = {"src": "commons", "title": pg["title"].replace("File:", ""), "w": ii.get("width"), "h": ii.get("height"),
             "kind": "video" if is_vid else "image", "page": ii.get("descriptionurl"),
             "license": strip_html(md.get("LicenseShortName", {}).get("value")),
             "author": strip_html(md.get("Artist", {}).get("value"))[:80],
             "thumb": ii.get("thumburl") or vi.get("thumburl"), "url": ii.get("url")}
        if is_vid:
            der = [x for x in vi.get("derivatives", []) if x.get("type", "").startswith("video/webm") or "mp4" in x.get("type", "")]
            der.sort(key=lambda x: abs((x.get("height") or 0) - 720))
            c["video"] = der[0]["src"] if der else ii.get("url")
            c["duration"] = round(float(md.get("Duration", {}).get("value") or 0) or 0, 1) or None
        out.append(c)
    return out


def pexels(q, kind, n):
    out = []
    if kind in ("video", "any"):
        d = http("https://api.pexels.com/videos/search?" + urllib.parse.urlencode({"query": q, "per_page": n, "orientation": "landscape"}))
        for v in d.get("videos", []):
            files = [f for f in v.get("video_files", []) if f.get("file_type") == "video/mp4" and f.get("width")]
            # the 1280-1920 px rendition: sharp in a 1048-px window, small to download
            files.sort(key=lambda f: (f["width"] < 1200, abs(f["width"] - 1920)))
            if not files: continue
            out.append({"src": "pexels", "title": (v.get("url") or "").rstrip("/").split("/")[-1][:70] or str(v["id"]),
                        "w": v.get("width"), "h": v.get("height"), "kind": "video", "page": v.get("url"),
                        "license": "Pexels License", "author": (v.get("user") or {}).get("name", "")[:80],
                        "thumb": v.get("image"), "url": files[0]["link"], "video": files[0]["link"], "duration": v.get("duration")})
    if kind in ("image", "any"):
        d = http("https://api.pexels.com/v1/search?" + urllib.parse.urlencode({"query": q, "per_page": n, "orientation": "landscape"}))
        for ph in d.get("photos", []):
            out.append({"src": "pexels", "title": (ph.get("alt") or str(ph["id"]))[:70], "w": ph.get("width"), "h": ph.get("height"),
                        "kind": "image", "page": ph.get("url"), "license": "Pexels License", "author": ph.get("photographer", "")[:80],
                        "thumb": ph["src"].get("medium"), "url": ph["src"].get("large2x") or ph["src"].get("original")})
    return out


def openverse(q, kind, n):
    if kind == "video":
        return []
    d = http("https://api.openverse.org/v1/images/?" + urllib.parse.urlencode({"q": q, "page_size": n}))
    return [{"src": "openverse", "title": r.get("title") or r["id"], "w": r.get("width"), "h": r.get("height"),
             "kind": "image", "page": r.get("foreign_landing_url"), "license": f"CC {r.get('license', '').upper()} {r.get('license_version') or ''}".strip(),
             "author": (r.get("creator") or "")[:80],
             "thumb": f"https://api.openverse.org/v1/images/{r['id']}/thumb/",
             "url": f"https://api.openverse.org/v1/images/{r['id']}/thumb/?full_size=true&compressed=false"} for r in d.get("results", [])]


# ---------------------------------------------------------------- commands
def cmd_search(vdir, q, kind="any", n=12, srcs="pexels,commons,openverse"):
    from PIL import Image, ImageDraw, ImageFont
    cands = []
    slug0 = slugify(q); cache = os.path.join(vdir, "input", "search", slug0 + ".json")
    if os.path.exists(cache) and json.load(open(cache)).get("candidates") and "--fresh" not in sys.argv:
        cands = json.load(open(cache))["candidates"]; srcs = ""   # the same query again: no new API calls
    for s in filter(None, srcs.split(",")):
        try:
            cands += {"pexels": pexels, "commons": commons, "openverse": openverse}[s](q, kind, n)
        except Exception as e:  # one source down must not stop the search
            hint = " — the Pexels key is missing or sent wrong: environment settings → Network secrets → api.pexels.com, header Authorization, value = the bare key (no 'Bearer')" if s == "pexels" and "401" in str(e) else ""
            print(f"  ! {s}: {e}{hint}", file=sys.stderr)
    sdir = os.path.join(vdir, "input", "search"); os.makedirs(sdir, exist_ok=True)
    slug = slugify(q)
    if cands: json.dump({"query": q, "candidates": cands}, open(os.path.join(sdir, slug + ".json"), "w"), ensure_ascii=False, indent=1)
    # contact sheet: 4 columns of 16:9 cells, number + size burned in
    cw, ch = 384, 216
    rows = (len(cands) + 3) // 4 or 1
    sheet = Image.new("RGB", (cw * 4, (ch + 28) * rows), (20, 20, 20)); dr = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 18)
    except Exception:
        font = ImageFont.load_default()
    for i, c in enumerate(cands):
        x, y = (i % 4) * cw, (i // 4) * (ch + 28)
        try:
            im = Image.open(BytesIO(http(c["thumb"], binary=True))).convert("RGB"); im.thumbnail((cw - 6, ch - 6))
            sheet.paste(im, (x + (cw - im.width) // 2, y + (ch - im.height) // 2))
        except Exception as e:
            dr.text((x + 10, y + 90), f"no preview: {str(e)[:30]}", fill=(200, 80, 80), font=font)
        tag = f"{i} {'▶' if c['kind'] == 'video' else ''}{c.get('w')}x{c.get('h')} {c['src'][:3]}" + (f" {c['duration']}s" if c.get("duration") else "")
        dr.text((x + 6, y + ch + 3), tag, fill=(175, 251, 2), font=font)
        print(f"{slug}:{i:<3} {c['kind']:5} {str(c.get('w'))+'x'+str(c.get('h')):>10}  {(c.get('license') or '?')[:16]:16} {c['title'][:70]}"
              + (f"  [{c['duration']} s]" if c.get("duration") else ""))
    out = os.path.join(sdir, slug + ".jpg"); sheet.save(out, quality=85)
    print(f"contact sheet: {out}")


def cmd_get(vdir, name, ref, frm=None, dur=None):
    mdir = os.path.join(vdir, "assets", "media"); os.makedirs(mdir, exist_ok=True)
    if re.match(r"^[a-z0-9-]+:\d+$", ref):
        slug, i = ref.rsplit(":", 1)
        c = json.load(open(os.path.join(vdir, "input", "search", slug + ".json")))["candidates"][int(i)]
    else:
        c = {"src": "url", "title": ref, "kind": "video" if re.search(r"\.(webm|mp4|ogv|mov)(\?|$)", ref) else "image", "url": ref, "video": ref, "page": ref}
    if c["kind"] == "video":
        out = os.path.join(mdir, name + ".mp4")
        tmp = os.path.join(mdir, "." + name + ".src")
        open(tmp, "wb").write(http(c.get("video") or c["url"], binary=True))
        cmd = ["ffmpeg", "-v", "error", "-y"] + (["-ss", str(frm)] if frm else []) + ["-i", tmp] + ["-t", str(dur or 30)] + \
              ["-an", "-vf", "scale='min(1280,iw)':-2,fps=30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]
        subprocess.run(cmd, check=True); os.remove(tmp)
    else:
        from PIL import Image
        url = c["url"]
        if c["src"] == "commons" and c.get("thumb") and "/330px-" in c["thumb"] and (c.get("w") or 0) > 1920:
            url = c["thumb"].replace("/330px-", "/1920px-")  # a standard thumbnail step, not a 40-MP original
        im = Image.open(BytesIO(http(url, binary=True)))
        im = im.convert("RGB")
        if im.width > 2400:
            im = im.resize((2400, round(im.height * 2400 / im.width)), Image.LANCZOS)
        out = os.path.join(mdir, name + ".jpg"); im.save(out, quality=92)
        if im.width < 900:
            print(f"  ! only {im.width}px wide — fine for a card/inset, soft as a full-window shot")
    cred_p = os.path.join(mdir, "credits.json")
    cred = json.load(open(cred_p)) if os.path.exists(cred_p) else {}
    cred[os.path.basename(out)] = {k: c.get(k) for k in ("src", "title", "page", "author", "license")}
    json.dump(cred, open(cred_p, "w"), ensure_ascii=False, indent=1)
    print(os.path.relpath(out, vdir))


if __name__ == "__main__":
    a = sys.argv[1:]
    opt = lambda k, d=None: a[a.index(k) + 1] if k in a else d
    if not a or a[0] not in ("search", "get"):
        print(__doc__); sys.exit(1)
    if a[0] == "search":
        cmd_search(a[1], a[2], opt("--type", "any"), int(opt("--n", 12)), opt("--src", "pexels,commons,openverse"))
    else:
        cmd_get(a[1], a[2], a[3], opt("--from"), opt("--dur"))
