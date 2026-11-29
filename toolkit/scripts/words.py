#!/usr/bin/env python3
"""Word timings for the voiceover -> words.json  [{"text","start","end"}]

  words.py fix   --script script.txt --whisper transcript.json -o words.json
      Best path. Text comes from the user's script (correct spelling, numbers, names),
      times come from Whisper (`npx hyperframes transcribe`). Aligned by position with difflib.

  words.py align --script script.txt --audio vo.wav -o words.json
      Fallback when Whisper is unavailable. Splits the voice into speech runs at pauses,
      then assigns words to runs by dynamic programming (syllable weight vs. run length,
      bonus for punctuation landing on a pause) and spreads each run by syllables.
      Typical error 0.1-0.3 s: good for one-word captions, check the snapshot.
"""
import argparse, difflib, json, re, subprocess, sys
import numpy as np

VOW = re.compile(r"[aeiouyаеёиоуыэюяіїєáéíóúàèìòùäöü]+", re.I)


def tokens(script):
    txt = re.sub(r"\s+", " ", script.replace(" ", " ")).strip()
    return [t for t in txt.split(" ") if re.search(r"[\w%£$€]", t)]


def syllables(tok):
    core = re.sub(r"[^\w%£$€.,-]", "", tok)
    n = 0.0
    for num in re.findall(r"\d[\d,.]*", core):
        digits = re.sub(r"\D", "", num)
        n += 1.2 * len(digits) + (1 if len(digits) > 2 else 0)
    letters = re.sub(r"[\d,.%£$€-]", "", core)
    v = len(VOW.findall(letters))
    if letters and v == 0:
        v = max(1, len(letters) / 2.5) if letters.isupper() else 1  # acronyms: spelled out
    elif letters.isupper() and len(letters) <= 4 and v:
        v = len(letters)  # AMG, DSG, ZF -> letter names
    n += v + 2 * core.count("%") + core.count("£") + core.count("$")
    return max(0.8, n)


def env(path, hop_ms=10):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    h = 16000 * hop_ms // 1000
    n = len(x) // h
    return 20 * np.log10(np.sqrt((x[: n * h].reshape(n, h) ** 2).mean(1)) + 1e-9), len(x) / 16000


def runs(e, min_gap=0.12, hop=0.01):
    speech = np.percentile(e, 90)
    thr = max(speech - 28, np.percentile(e, 10) + 6)
    voiced = e > thr
    out, i, n = [], 0, len(voiced)
    while i < n:
        if voiced[i]:
            j = i
            while j < n:
                if voiced[j]:
                    j += 1
                    continue
                k = j
                while k < n and not voiced[k]:
                    k += 1
                if (k - j) * hop >= min_gap or k == n:
                    break
                j = k
            if (j - i) * hop >= 0.06:
                out.append([i * hop, j * hop])
            i = j
        else:
            i += 1
    return out


def align(script, audio):
    toks = tokens(script)
    w = np.array([syllables(t) for t in toks])
    punct = np.array([2.0 if re.search(r"[.!?…]$", t) else 1.0 if re.search(r"[,;:—-]$", t) else 0.0 for t in toks])
    e, dur = env(audio)
    R = runs(e)
    if not R:
        sys.exit("no speech found")
    d = np.array([b - a for a, b in R])
    rate = d.sum() / w.sum()
    n, m = len(toks), len(R)
    cw = np.concatenate([[0], np.cumsum(w)])
    INF = 1e18
    cost = np.full((n + 1, m + 1), INF)
    back = np.zeros((n + 1, m + 1), int)
    cost[0, 0] = 0
    for j in range(1, m + 1):
        for b in range(j, n - (m - j) + 1):
            best, arg = INF, -1
            for a in range(j - 1, b):
                if cost[a, j - 1] >= INF:
                    continue
                pred = rate * (cw[b] - cw[a])
                c = cost[a, j - 1] + (d[j - 1] - pred) ** 2 / max(d[j - 1], 0.15)
                # punctuation should sit on a pause (end of run); punctuation inside a run is unlikely
                c -= 0.25 * punct[b - 1]
                c += 0.15 * punct[a:b - 1].sum()
                if c < best:
                    best, arg = c, a
            cost[b, j], back[b, j] = best, arg
    seg, b = [], n
    for j in range(m, 0, -1):
        a = back[b, j]
        seg.append((a, b, j - 1))
        b = a
    seg.reverse()
    out = []
    for a, b, j in seg:
        s0, s1 = R[j]
        tot = cw[b] - cw[a]
        for k in range(a, b):
            st = s0 + (s1 - s0) * (cw[k] - cw[a]) / tot
            en = s0 + (s1 - s0) * (cw[k + 1] - cw[a]) / tot
            out.append({"text": toks[k], "start": round(st, 3), "end": round(en, 3)})
    return out


def fix(script, whisper):
    j = json.load(open(whisper))
    ww = j if isinstance(j, list) else j.get("words") or [w for s in j.get("segments", []) for w in s.get("words", [])]
    ww = [{"text": str(w.get("text", w.get("word", ""))).strip(), "start": float(w["start"]), "end": float(w["end"])} for w in ww]
    ww = [w for w in ww if w["text"]]
    toks = tokens(script)
    norm = lambda s: re.sub(r"[^\w]", "", s.lower())
    sm = difflib.SequenceMatcher(None, [norm(t) for t in toks], [norm(w["text"]) for w in ww], autojunk=False)
    out = [None] * len(toks)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                out[i1 + k] = {"text": toks[i1 + k], "start": ww[j1 + k]["start"], "end": ww[j1 + k]["end"]}
        elif j2 > j1:  # replace/delete: spread the whisper span over the script words
            s0, s1 = ww[j1]["start"], ww[j2 - 1]["end"]
            ws = [syllables(t) for t in toks[i1:i2]]
            tot, acc = sum(ws) or 1, 0
            for k in range(i2 - i1):
                st = s0 + (s1 - s0) * acc / tot
                acc += ws[k]
                out[i1 + k] = {"text": toks[i1 + k], "start": round(st, 3), "end": round(s0 + (s1 - s0) * acc / tot, 3)}
    # script words Whisper missed: interpolate between neighbours
    for k, o in enumerate(out):
        if o is None:
            prev = next((out[q]["end"] for q in range(k - 1, -1, -1) if out[q]), 0.0)
            nxt = next((out[q]["start"] for q in range(k + 1, len(out)) if out[q]), prev + 0.3)
            out[k] = {"text": toks[k], "start": round(prev, 3), "end": round(max(prev + 0.05, nxt), 3)}
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["fix", "align"])
    ap.add_argument("--script", required=True)
    ap.add_argument("--audio")
    ap.add_argument("--whisper")
    ap.add_argument("-o", "--out", required=True)
    a = ap.parse_args()
    script = open(a.script, encoding="utf-8").read()
    res = align(script, a.audio) if a.mode == "align" else fix(script, a.whisper)
    json.dump(res, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(f"{len(res)} words -> {a.out}  ({res[0]['start']:.2f}s .. {res[-1]['end']:.2f}s)")
