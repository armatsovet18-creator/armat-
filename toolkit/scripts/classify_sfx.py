#!/usr/bin/env python3
"""Sound-design files -> kinds the builder understands, and a shared SFX library.

  classify_sfx.py classify <file|dir>...            -> JSON list [{file, kind, by, duration, ...}]
  classify_sfx.py import <dir|zip|file>... [--into toolkit/library/sfx]
        copies every audio file into <into>/<kind>/<name>, writes <into>/index.json

Kinds: whoosh, swish, pop, click, type, impact, ding, riser, shift, engine, music, ambience.
1) By name: the file name and its folders, in English, Russian and German
   ("Whoosh 03.wav", "вжух.mp3", "Transitions/01.wav", "удар_бас.wav", "Schalten.wav").
2) Else by the sound itself: length, attack, where the peak sits, brightness, low-end share,
   tonality and the number of separate hits (typing).
Only ffmpeg + numpy. Archives are unpacked into a fresh directory and nothing in them is executed.
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile, zipfile
import numpy as np

AUDIO = re.compile(r"\.(wav|mp3|m4a|aac|ogg|oga|flac|aif|aiff|wma|opus)$", re.I)
SR = 22050

# order matters: the first rule that matches wins (specific before generic)
NAME_RULES = [
    ("riser",    r"riser|uplift|build.?up|swell|нараст|райзер|подъ[её]м|steiger"),
    ("shift",    r"shift|gear|переключ|передач|коробк|schalt|gang"),
    ("engine",   r"engine|rev\b|revs|exhaust|turbo|blow.?off|\bbov\b|flutter|двигат|мотор|рев|выхлоп|турбин|motor|auspuff"),
    ("type",     r"typ(e|ing)|keyboard|keys|печат|клав|набор\s?текст|tipp|tastatur|schreib"),
    ("ding",     r"ding|bell|chime|cash|coin|register|ka.?ching|дзын|звон|монет|касс|колокол|glocke|münze|kasse"),
    ("impact",   r"impact|hit|boom|punch|slam|thud|stomp|drop|sub|удар|бум|бах|хит|бас|тук|стук|aufprall|schlag|knall"),
    ("swish",    r"swish|shine|sparkle|glint|shimmer|twinkle|блеск|блик|сияни|искр|glitzer|funkel"),
    ("whoosh",   r"whoosh|woosh|swoosh|swoop|swipe|transition|\btrans\b|fly|вжух|вжик|свуш|свист|переход|пол[её]т|пролет|wusch|übergang|swing"),
    ("pop",      r"pop|bubble|boop|blop|plop|appear|поп|пуп|буль|чпок|хлоп|появ|blub"),
    ("click",    r"click|tick|tap|mouse|клик|щелч|тик|тап|мыш|klick"),
    ("music",    r"music|bgm|beat|track|song|музык|бит\b|трек|песн|musik"),
    ("ambience", r"ambien|room.?tone|atmos|атмосф|эмбиент|шум\s?фон|hintergrund"),
]


def by_name(rel):
    s = rel.lower().replace("_", " ").replace("-", " ")
    for kind, rx in NAME_RULES:
        if re.search(rx, s):
            return kind
    return None


def load(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def features(x):
    hop = SR // 100  # 10 ms
    n = max(1, len(x) // hop)
    env = 20 * np.log10(np.sqrt((x[: n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-9)
    pk = float(env.max())
    on = np.where(env > pk - 45)[0]
    a, b = (on[0], on[-1] + 1) if len(on) else (0, n)
    env = env[a:b]
    xs = x[a * hop: b * hop]
    dur = len(env) / 100
    ip = int(np.argmax(env))
    first = int(np.argmax(env > pk - 30))
    attack = (ip - first) / 100
    after = np.where(env[ip:] < pk - 20)[0]
    decay = (after[0] / 100) if len(after) else (len(env) - ip) / 100
    # spectrum: energy-weighted average power spectrum
    win = 1024
    if len(xs) < win:
        xs = np.pad(xs, (0, win - len(xs)))
    fr = np.lib.stride_tricks.sliding_window_view(xs, win)[:: win // 2] * np.hanning(win)
    P = (np.abs(np.fft.rfft(fr, axis=1)) ** 2).mean(0) + 1e-12
    f = np.fft.rfftfreq(win, 1 / SR)
    tot = P.sum()
    centroid = float((P * f).sum() / tot)
    lf = float(P[f < 250].sum() / tot)
    hf = float(P[f > 4000].sum() / tot)
    band = P[(f > 100) & (f < 8000)]
    flat = float(np.exp(np.log(band).mean()) / band.mean())
    peaky = float(band.max() / np.median(band))
    jumps = np.where(np.diff(env) > 6)[0]
    hits = int(np.sum(np.diff(np.concatenate([[-10], jumps])) > 5)) if len(jumps) else 0  # separate onsets >= 50 ms apart
    w = 8  # 80 ms window around the loudest point -> how loud the effect "hits"
    hit = env[max(0, ip - w // 2): ip + w // 2 + 1]
    peak_rms = float(10 * np.log10(np.mean(10 ** (hit / 10))))
    return dict(duration=round(dur, 3), attack=round(attack, 3), decay=round(decay, 3), peak_pos=round(ip / max(1, len(env)), 3),
                centroid=round(centroid), lf=round(lf, 3), hf=round(hf, 3), flatness=round(flat, 3), peaky=round(peaky, 1),
                hits=hits, peak_db=round(pk, 1), peak_rms_db=round(peak_rms, 1), peak=round((a + ip) / 100, 3))


def by_audio(ft):
    d, at, pp, c = ft["duration"], ft["attack"], ft["peak_pos"], ft["centroid"]
    if d > 8:
        return "music" if ft["flatness"] < 0.25 else "ambience"
    if d < 0.1:
        return "click" if c > 1500 else "pop"
    if ft["hits"] >= 4 and d > 0.4:
        return "type"
    if ft["flatness"] < 0.05 and ft["peaky"] > 1000 and c > 600 and d >= 0.15:
        return "ding"      # strongly tonal and bright: bell, chime, coin, cash register
    if ft["lf"] > 0.6 and pp < 0.45 and at <= 0.12 and d >= 0.18:
        return "impact"    # low-end hit with an early peak (boom, thud, sub hit)
    if at <= 0.03 and ft["lf"] > 0.45 and d >= 0.25:
        return "impact"
    if pp > 0.65 and d >= 0.8:
        return "riser"
    if at <= 0.03 and d < 0.45:
        return "pop" if c < 3000 else "click"
    if 0.12 <= d <= 3.5 and at > 0.04:
        return "swish" if (c > 5000 and d < 0.5) else "whoosh"
    return "pop" if d < 0.5 else "whoosh"


def walk(paths):
    for p in paths:
        if os.path.isdir(p):
            for root, _, files in os.walk(p):
                for fn in sorted(files):
                    if AUDIO.search(fn):
                        full = os.path.join(root, fn)
                        yield full, os.path.relpath(full, os.path.dirname(os.path.abspath(p)))
        elif AUDIO.search(p):
            yield p, os.path.basename(p)


def classify(paths):
    out = []
    for full, rel in walk(paths):
        try:
            ft = features(load(full))
        except Exception as e:  # unreadable file: report, never crash the build
            out.append({"file": full, "kind": None, "error": str(e)[:200]})
            continue
        kind, by = by_name(rel), "name"
        if not kind:
            kind, by = by_audio(ft), "audio"
        out.append({"file": full, "rel": rel, "kind": kind, "by": by, **ft})
    return out


def safe_extract(zpath, dest):
    with zipfile.ZipFile(zpath) as z:
        for m in z.infolist():
            name = m.filename
            if m.is_dir() or name.startswith(("/", "\\")) or ".." in name.split("/") or "__MACOSX" in name:
                continue
            if not AUDIO.search(name):
                continue
            target = os.path.join(dest, name)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with z.open(m) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)


_TR = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяäöüß",
               ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f",
                "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya", "ae", "oe", "ue", "ss"]))


def slug(s):
    """ASCII-only file name (transliterated): media URLs with non-ASCII names can break in the renderer."""
    stem, ext = os.path.splitext(s)
    stem = "".join(_TR.get(ch, _TR.get(ch.lower(), ch)) for ch in stem)
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", stem).strip("_.")
    return (stem or "sfx")[:80] + ext.lower()


def cmd_import(srcs, into):
    os.makedirs(into, exist_ok=True)
    idx_path = os.path.join(into, "index.json")
    index = json.load(open(idx_path)) if os.path.exists(idx_path) else []
    have = {e["path"] for e in index}
    tmp = tempfile.mkdtemp(prefix="sfx-import-")
    paths = []
    for s in srcs:
        if s.lower().endswith(".zip"):
            d = os.path.join(tmp, slug(os.path.basename(s)[:-4]))
            os.makedirs(d)
            safe_extract(s, d)
            paths.append(d)
        else:
            paths.append(s)
    added = []
    for r in classify(paths):
        if not r.get("kind"):
            print("skip (unreadable):", r["file"], file=sys.stderr)
            continue
        base = slug(os.path.basename(r["file"]))
        rel = f'{r["kind"]}/{base}'
        k = 1
        while rel in have:
            stem, ext = os.path.splitext(base)
            rel = f'{r["kind"]}/{stem}_{k}{ext}'; k += 1
        os.makedirs(os.path.join(into, r["kind"]), exist_ok=True)
        shutil.copy2(r["file"], os.path.join(into, rel))
        e = {k2: v for k2, v in r.items() if k2 not in ("file",)}
        e.update(path=rel, source=r["rel"])
        index.append(e); have.add(rel); added.append(e)
    json.dump(index, open(idx_path, "w"), ensure_ascii=False, indent=1)
    shutil.rmtree(tmp, ignore_errors=True)
    counts = {}
    for e in index:
        counts[e["kind"]] = counts.get(e["kind"], 0) + 1
    print(json.dumps({"added": len(added), "library": counts, "index": idx_path}, ensure_ascii=False))
    for e in added:
        print(f'  {e["kind"]:8s} ({e["by"]:5s}) {e["duration"]:6.2f}s  {e["source"]}  ->  {e["path"]}')


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["classify", "import"])
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--into", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "library", "sfx"))
    a = ap.parse_args()
    if a.cmd == "classify":
        print(json.dumps(classify(a.paths), ensure_ascii=False))
    else:
        cmd_import(a.paths, a.into)
