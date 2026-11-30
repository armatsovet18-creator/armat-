#!/usr/bin/env python3
"""Sort whatever the user sent into a video project.

  ingest.py <video_dir> <file|dir|zip>...

  images            -> assets/img/<safe name>
  script text       -> input/<safe name>  (.docx is converted to .txt)
  voiceover         -> assets/voiceover.<ext>   (by name: voice/озвучка/ElevenLabs/…; else the most speech-like long file)
  music             -> assets/music.<ext>       (by name; else a long file that is not speech)
  sound effects     -> assets/sfx/<kind>_<safe name>   (classified by classify_sfx.py: name EN/RU/DE or sound)
  video files       -> input/ (reported)
Zip archives are unpacked into a fresh directory; nothing inside is executed.
All file names become ASCII (transliterated) so media URLs never break in the renderer.
"""
import json, os, re, shutil, subprocess, sys, tempfile, zipfile
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import classify_sfx as C  # noqa: E402

IMG = re.compile(r"\.(png|jpe?g|webp|avif|gif|bmp|tiff?|svg|heic)$", re.I)
TXT = re.compile(r"\.(txt|md|docx|rtf|srt|vtt)$", re.I)
VID = re.compile(r"\.(mp4|mov|webm|mkv|m4v)$", re.I)
VOICE = re.compile(r"voice|vo[ _.-]|озвуч|narrat|speech|голос|elevenlabs|eleven|tts|sprecher|stimme|murf|playht|speechify|диктор", re.I)
MUSIC = re.compile(r"music|bgm|beat|track|song|музык|трек|песн|musik", re.I)

TR = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяäöüß",
              ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f",
               "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya", "ae", "oe", "ue", "ss"]))


def safe(name):
    stem, ext = os.path.splitext(name)
    s = "".join(TR.get(ch, TR.get(ch.lower(), ch)) for ch in stem)
    s = re.sub(r"[^A-Za-z0-9._-]+", "_", s).strip("_.") or "file"
    return s[:80] + ext.lower()


def unique(path):
    if not os.path.exists(path):
        return path
    stem, ext = os.path.splitext(path)
    k = 2
    while os.path.exists(f"{stem}_{k}{ext}"):
        k += 1
    return f"{stem}_{k}{ext}"


def extract(zpath, dest):
    with zipfile.ZipFile(zpath) as z:
        for m in z.infolist():
            n = m.filename
            if m.is_dir() or n.startswith(("/", "\\")) or ".." in n.split("/") or "__MACOSX" in n or os.path.basename(n).startswith("._"):
                continue
            t = os.path.join(dest, n)
            os.makedirs(os.path.dirname(t), exist_ok=True)
            with z.open(m) as a, open(t, "wb") as b:
                shutil.copyfileobj(a, b)


def speechiness(path):
    """Share of short dips in the envelope: speech pauses between words; music and ambience do not."""
    x = C.load(path)
    hop = C.SR // 100
    n = len(x) // hop
    if n < 50:
        return 0.0
    e = 20 * np.log10(np.sqrt((x[: n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-9)
    return float((e < np.percentile(e, 90) - 15).mean())


def feather_edges(a, band=3, soft=200):
    """A soft drop shadow (alpha < 200) that runs into the picture's border would show as a straight cut when the
    camera zooms in: fade such borders to zero over 9% of the size. Borders where the object itself is cut
    (opaque pixels) are left alone. Works in place on an RGBA array; returns the list of feathered sides."""
    h, w = a.shape[:2]
    al = a[..., 3].astype(np.float32)
    done = []
    for side in ("bottom", "top", "left", "right"):
        strip = {"bottom": al[-band:, :], "top": al[:band, :], "left": al[:, :band], "right": al[:, -band:]}[side]
        mx = strip.max()
        if mx <= 10 or mx >= soft:
            continue
        n = max(8, int(0.09 * (h if side in ("bottom", "top") else w)))
        ramp = np.linspace(0, 1, n, dtype=np.float32)
        if side == "bottom":
            al[-n:, :] *= ramp[::-1, None]
        elif side == "top":
            al[:n, :] *= ramp[:, None]
        elif side == "left":
            al[:, :n] *= ramp[None, :]
        else:
            al[:, -n:] *= ramp[None, ::-1]
        done.append(side)
    a[..., 3] = np.clip(al, 0, 255).astype(np.uint8)
    return done


def trim_alpha(path, pad=16):
    """Cut-outs (PNG with transparency) are cropped to their opaque content + pad, so heroes fill their box.
    Photos without transparency are left as they are (they become `card` heroes). Returns a short note."""
    if not path.lower().endswith(".png"):
        return ""
    info = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,pix_fmt",
                           "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip().split(",")
    if len(info) < 3 or "a" not in info[2]:
        return "photo, no transparency -> card"
    w, h = int(info[0]), int(info[1])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], capture_output=True).stdout
    a = np.frombuffer(raw, np.uint8).reshape(h, w, 4).copy()
    # cut-out tools often leave a faint haze (alpha 1-10) over the "transparent" area: it shows as a grey
    # rectangle as soon as the camera zooms in, so it is cleared
    haze = (a[..., 3] > 0) & (a[..., 3] <= 10)
    a[haze, 3] = 0
    feathered = feather_edges(a)
    ys, xs = np.where(a[..., 3] > 10)
    if not len(xs):
        return "fully transparent?!"
    x0, x1, y0, y1 = max(0, xs.min() - pad), min(w, xs.max() + pad + 1), max(0, ys.min() - pad), min(h, ys.max() + pad + 1)
    if (x1 - x0) * (y1 - y0) > 0.97 * w * h:
        if haze.any() or feathered:
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{w}x{h}", "-i", "-",
                            "-frames:v", "1", path], input=a.tobytes(), check=True)
            return f"cut-out, {int(haze.sum())} hazy px cleared"
        return "cut-out"
    crop = np.ascontiguousarray(a[y0:y1, x0:x1])
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{x1 - x0}x{y1 - y0}", "-i", "-",
                    "-frames:v", "1", path], input=crop.tobytes(), check=True)
    return f"cut-out, trimmed {w}x{h} -> {x1 - x0}x{y1 - y0}"


def docx_to_txt(p):
    t = zipfile.ZipFile(p).read("word/document.xml").decode("utf8")
    t = re.sub(r"</w:p>", "\n", t)
    t = re.sub(r"<[^>]+>", "", t)
    out = os.path.splitext(p)[0] + ".txt"
    open(out, "w", encoding="utf8").write(t)
    return out


def main(video, srcs):
    for d in ("assets/img", "assets/sfx", "input"):
        os.makedirs(os.path.join(video, d), exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="ingest-")
    files = []
    for s in srcs:
        if os.path.isdir(s):
            for r, _, fs in os.walk(s):
                files += [(os.path.join(r, f), os.path.relpath(os.path.join(r, f), os.path.dirname(os.path.abspath(s)))) for f in sorted(fs)]
        elif s.lower().endswith(".zip"):
            d = os.path.join(tmp, safe(os.path.basename(s))[:-4])
            os.makedirs(d)
            extract(s, d)
            for r, _, fs in os.walk(d):
                files += [(os.path.join(r, f), os.path.relpath(os.path.join(r, f), tmp)) for f in sorted(fs)]
        elif os.path.isfile(s):
            files.append((s, os.path.basename(s)))
    report = {"img": [], "text": [], "voiceover": None, "music": None, "sfx": [], "video": [], "skipped": []}
    audio = []
    for full, rel in files:
        b = os.path.basename(full)
        if IMG.search(b):
            dst = unique(os.path.join(video, "assets/img", safe(b)))
            shutil.copy2(full, dst)
            note = trim_alpha(dst)
            report["img"].append(os.path.relpath(dst, video) + (f"  ({note})" if note else ""))
        elif TXT.search(b):
            dst = unique(os.path.join(video, "input", safe(b)))
            shutil.copy2(full, dst)
            if dst.lower().endswith(".docx"):
                dst = docx_to_txt(dst)
            report["text"].append(os.path.relpath(dst, video))
        elif C.AUDIO.search(b):
            audio.append((full, rel))
        elif VID.search(b):
            dst = unique(os.path.join(video, "input", safe(b)))
            shutil.copy2(full, dst); report["video"].append(os.path.relpath(dst, video))
        else:
            report["skipped"].append(rel)
    # long audio: voiceover / music; short: sound effects
    info = {full: C.features(C.load(full)) for full, _ in audio}
    long_ = [(f, r) for f, r in audio if info[f]["duration"] > 8 and not C.by_name(r) in ("whoosh", "swish", "pop", "click", "impact", "ding", "riser", "shift", "type")]
    vo = next(((f, r) for f, r in long_ if VOICE.search(r)), None)
    if not vo:
        cands = [(speechiness(f), f, r) for f, r in long_ if not MUSIC.search(r)]
        cands = [c for c in cands if c[0] > 0.08]
        if cands:
            _, f, r = max(cands); vo = (f, r)
    mu = next(((f, r) for f, r in long_ if (f, r) != vo and MUSIC.search(r)), None)
    if not mu:
        rest = [(f, r) for f, r in long_ if (f, r) != vo]
        if len(rest) == 1:
            mu = rest[0]
    for f, r in audio:
        ext = os.path.splitext(f)[1].lower()
        if vo and f == vo[0]:
            dst = os.path.join(video, f"assets/voiceover{ext}"); shutil.copy2(f, dst); report["voiceover"] = r
        elif mu and f == mu[0]:
            dst = os.path.join(video, f"assets/music{ext}"); shutil.copy2(f, dst); report["music"] = r
        elif (f, r) in long_:
            dst = unique(os.path.join(video, "input", safe(os.path.basename(f)))); shutil.copy2(f, dst)
            report["skipped"].append(f"{r} (long audio, purpose unclear -> input/)")
        else:
            kind = C.by_name(r) or C.by_audio(info[f])
            dst = unique(os.path.join(video, "assets/sfx", f"{kind}_{safe(os.path.basename(f))}"))
            shutil.copy2(f, dst); report["sfx"].append(f"{kind}: {r}")
    shutil.rmtree(tmp, ignore_errors=True)
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2:])
