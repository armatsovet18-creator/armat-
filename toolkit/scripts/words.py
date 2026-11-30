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


# ---------------------------------------------------------------- dtw: aeneas-style forced alignment
# Synthesize the script word by word with espeak-ng (so every word boundary in the synthetic
# track is known exactly), then warp the synthetic track onto the real voiceover with DTW on
# MFCCs. Works for any language espeak-ng speaks (de, en, ru, fr, es, it, ...). No model downloads.
SR2 = 16000
HOP = 0.02


def _pcm(raw_or_path, from_bytes=False):
    args = ["ffmpeg", "-v", "error", "-i", "-" if from_bytes else raw_or_path, "-ac", "1", "-ar", str(SR2), "-f", "f32le", "-"]
    return np.frombuffer(subprocess.run(args, input=raw_or_path if from_bytes else None, capture_output=True, check=True).stdout, np.float32)


def _mfcc(x, n_mels=40, n_cep=13):
    win, hop = int(0.032 * SR2), int(HOP * SR2)
    n = 1 + max(0, (len(x) - win) // hop)
    idx = np.arange(win)[None, :] + hop * np.arange(n)[:, None]
    fr = x[idx] * np.hanning(win)[None, :]
    spec = np.abs(np.fft.rfft(fr, 512)) ** 2
    mel = lambda f: 2595 * np.log10(1 + f / 700)
    imel = lambda m: 700 * (10 ** (m / 2595) - 1)
    pts = imel(np.linspace(mel(80), mel(7600), n_mels + 2)) / (SR2 / 2) * 256
    fb = np.zeros((n_mels, 257))
    for k in range(n_mels):
        l, c, r = pts[k], pts[k + 1], pts[k + 2]
        b = np.arange(257)
        fb[k] = np.clip(np.minimum((b - l) / (c - l + 1e-9), (r - b) / (r - c + 1e-9)), 0, None)
    lm = np.log(spec @ fb.T + 1e-8)
    k = np.arange(n_cep)[:, None]; m = np.arange(n_mels)[None, :]
    dct = np.cos(np.pi * k * (2 * m + 1) / (2 * n_mels))
    c = lm @ dct.T
    e = lm.max(1)
    c = c[:, 1:]  # drop c0 (loudness differs between voices)
    c = (c - c.mean(0)) / (c.std(0) + 1e-6)
    d = np.gradient(c, axis=0)
    return np.hstack([c, 0.5 * d]), e


SPOKEN = {
    "de": {"%": "Prozent", "nm": "Newtonmeter", "ps": "PS", "km/h": "Kilometer pro Stunde", "&": "und"},
    "en": {"%": "percent", "nm": "newton metres", "hp": "horsepower", "&": "and", "mph": "miles per hour"},
    "ru": {"%": "процентов", "л.с.": "лошадиных сил", "нм": "ньютон-метров"},
}


def _speakable(core, lang):
    """How a human/TTS voice says a written token: acronyms letter by letter, model codes split."""
    say = SPOKEN.get(lang, {}).get(core.lower(), core)
    out = []
    # engine/part codes with a 2+ letter prefix are read digit by digit: EA888 -> "E A 8 8 8", EA211, OM642
    m = re.fullmatch(r"([A-Za-z]{2,4})(\d{2,4})", say)
    if m:
        return " ".join(list(m.group(1).upper())) + " " + " ".join(m.group(2))
    for part in re.split(r"[-/]", say):
        for chunk in re.findall(r"\d+(?:[.,]\d+)?|[^\W\d_]+", part):
            if chunk.isupper() and 2 <= len(chunk) <= 4 and lang != "ru":
                out.append(" ".join(chunk))           # AMG -> A M G, PS -> P S, IHI -> I H I
            elif chunk.isupper() and len(chunk) > 4:
                out.append(chunk.lower())             # MATIC -> matic
            else:
                out.append(chunk)                     # C43 -> C 43, M276 -> M 276
    return " ".join(out) or core


def _synth(tok, lang, speed):
    core = re.sub(r"^[^\w%£$€]+|[^\w%]+$", "", tok)
    say = _speakable(core, lang)
    raw = subprocess.run(["espeak-ng", "-v", lang, "-s", str(speed), "--stdout", say], capture_output=True).stdout
    x = _pcm(raw, from_bytes=True)
    nz = np.where(np.abs(x) > 0.02 * (np.abs(x).max() + 1e-9))[0]
    return x[max(0, nz[0] - 80): nz[-1] + 160] if len(nz) else x[:1600]


def dtw_align(script, audio, lang="de", speed=165):
    toks = tokens(script)
    parts, bounds, t = [], [], 0.0
    for tok in toks:
        x = _synth(tok, lang, speed)
        bounds.append((t, t + len(x) / SR2))
        parts.append(x); t += len(x) / SR2
        gap = 0.38 if re.search(r"[.!?…:]$", tok) else 0.2 if re.search(r"[,;—]$", tok) else 0.02
        parts.append(np.zeros(int(gap * SR2), np.float32)); t += gap
    syn = np.concatenate(parts)
    real = _pcm(audio)
    A, ea = _mfcc(real)   # rows: real
    B, eb = _mfcc(syn)    # cols: synthetic
    # silence frames of either track look alike; give them a common neutral vector
    sa, sb = ea < ea.max() - 6.5, eb < eb.max() - 6.5
    A[sa] = 0; B[sb] = 0
    A = A.astype(np.float32); B = B.astype(np.float32)
    cost = (A ** 2).sum(1)[:, None] + (B ** 2).sum(1)[None, :] - 2 * (A @ B.T)  # |a-b|^2 without N*M*d memory
    cost = np.sqrt(np.maximum(cost, 0)).astype(np.float32)
    M = cost.shape[1]
    real_of = _dtw(cost)
    f = lambda ts: float(np.interp(ts / HOP, np.arange(M), real_of)) * HOP
    out = [{"text": tok, "start": round(f(s), 3), "end": round(f(e), 3)} for tok, (s, e) in zip(toks, bounds)]
    # pass 2: pin punctuation to real pauses, then re-run DTW inside each anchored stretch
    P, first, last = _pauses(audio)
    anchors = _match_anchors(out, P)
    a, S = 0, first
    for k, (ps, pe) in anchors + [(len(toks) - 1, (last, last))]:
        i0, i1 = int(round(S / HOP)), int(round(ps / HOP)) + 1
        j0, j1 = int(bounds[a][0] / HOP), int(np.ceil(bounds[k][1] / HOP)) + 1
        sub = cost[i0:i1, j0:j1]
        if sub.shape[0] >= 2 and sub.shape[1] >= 2 and sub.shape[1] <= 3 * sub.shape[0]:
            r = _dtw(sub) + i0
            g = lambda ts: float(np.interp(ts / HOP - j0, np.arange(sub.shape[1]), r)) * HOP
            for q in range(a, k + 1):
                out[q]["start"] = round(g(bounds[q][0]), 3); out[q]["end"] = round(g(bounds[q][1]), 3)
            out[a]["start"] = round(max(out[a]["start"], S), 3); out[k]["end"] = round(ps, 3)
        a, S = k + 1, pe
    # a real pause never sits inside a word: move the word to the side of the pause that holds most of it
    for ps, pe in P:
        for k, wd in enumerate(out):
            if wd["start"] + 0.05 < ps and pe < wd["end"] - 0.05:
                if wd["end"] - pe > ps - wd["start"]:   # mostly after the pause: the word starts when speech resumes
                    wd["start"] = round(pe, 3)
                    if k and out[k - 1]["end"] > ps:
                        out[k - 1]["end"] = round(ps, 3)
                else:                                   # mostly before: it ends where the pause begins
                    wd["end"] = round(ps, 3)
                    if k + 1 < len(out) and out[k + 1]["start"] < pe:
                        out[k + 1]["start"] = round(pe, 3)
                break
    for k in range(1, len(out)):  # monotonic, no zero-length words
        out[k]["start"] = max(out[k]["start"], out[k - 1]["start"] + 0.04)
        out[k - 1]["end"] = max(out[k - 1]["end"], out[k - 1]["start"] + 0.04)
    return out


def _dtw(cost):
    """Monotonic DTW from (0,0) to (N-1,M-1); per real frame the synthetic track may hold or advance
    1-3 frames. Returns, for every synthetic frame, the matching real frame (float)."""
    N, M = cost.shape
    INF = np.float32(1e30)
    D = np.full(M, INF, np.float32)
    D[0] = cost[0, 0]
    back = np.zeros((N, M), np.int8)  # 0: (i-1,j)  1: (i-1,j-1)  2: (i-1,j-2)  3: (i-1,j-3)
    ar = np.arange(M)
    for i in range(1, N):
        cands = np.stack([D,
                          np.concatenate([[INF], D[:-1]]),
                          np.concatenate([[INF, INF], D[:-2]]),
                          np.concatenate([[INF, INF, INF], D[:-3]])])
        k = cands.argmin(0)
        D = cands[k, ar] + cost[i]
        back[i] = k
    j = M - 1
    real_of = np.zeros(M)
    hit = np.zeros(M, bool)
    for i in range(N - 1, -1, -1):
        real_of[j] = i; hit[j] = True
        j = max(0, j - int(back[i, j]))
    js = np.where(hit)[0]
    return np.interp(ar, js, real_of[js])


def _match_anchors(words, P):
    """Sequence-align punctuation words to detected pauses (DP; either side may be skipped)."""
    K = [k for k, w in enumerate(words) if re.search(r"[.,:;!?…—]$", w["text"]) and k < len(words) - 1]
    n, m = len(K), len(P)
    INF = 1e9
    C = np.full((n + 1, m + 1), INF); C[0, :] = np.arange(m + 1) * 0.25; C[:, 0] = np.arange(n + 1) * 0.35
    B = np.zeros((n + 1, m + 1), int)
    for i in range(1, n + 1):
        t = words[K[i - 1]]["end"]
        strong = re.search(r"[.:!?]$", words[K[i - 1]]["text"]) is not None
        for j in range(1, m + 1):
            d = abs(t - P[j - 1][0])
            match = C[i - 1, j - 1] + (d if d < 1.8 else INF)
            skip_p = C[i - 1, j] + (0.8 if strong else 0.3)   # punctuation spoken without a pause
            skip_q = C[i, j - 1] + 0.25                        # a breath pause without punctuation
            C[i, j], B[i, j] = min((match, 0), (skip_p, 1), (skip_q, 2))
    anchors, i, j = [], n, m
    while i > 0 and j > 0:
        if B[i, j] == 0:
            anchors.append((K[i - 1], P[j - 1])); i -= 1; j -= 1
        elif B[i, j] == 1:
            i -= 1
        else:
            j -= 1
    return anchors[::-1]


def _pauses(audio, min_gap=0.12):
    e, dur = env(audio)
    speech = np.percentile(e, 90)
    thr = max(speech - 28, np.percentile(e, 10) + 6)
    v = e > thr
    idx = np.where(v)[0]
    if not len(idx):
        return [], 0.0, dur
    first, last = idx[0] * 0.01, (idx[-1] + 1) * 0.01
    P, i = [], idx[0]
    while i <= idx[-1]:
        if not v[i]:
            j = i
            while j < len(v) and not v[j]:
                j += 1
            if (j - i) * 0.01 >= min_gap:
                P.append((i * 0.01, j * 0.01))
            i = j
        else:
            i += 1
    return P, first, last


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["fix", "align", "dtw"])
    ap.add_argument("--script", required=True)
    ap.add_argument("--audio")
    ap.add_argument("--whisper")
    ap.add_argument("--lang", default="en")
    ap.add_argument("-o", "--out", required=True)
    a = ap.parse_args()
    script = open(a.script, encoding="utf-8").read()
    res = (align(script, a.audio) if a.mode == "align" else
           dtw_align(script, a.audio, a.lang) if a.mode == "dtw" else fix(script, a.whisper))
    json.dump(res, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(f"{len(res)} words -> {a.out}  ({res[0]['start']:.2f}s .. {res[-1]['end']:.2f}s)")
