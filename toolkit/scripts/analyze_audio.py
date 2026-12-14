#!/usr/bin/env python3
"""Audio facts the generator needs, as JSON on stdout.

  analyze_audio.py vo <voiceover>            -> {"duration", "fps", "speech_db", "env": [dB per 1/fps s]}
  analyze_audio.py peaks <file> [<file>...]  -> {"<file>": {"duration", "peak"}}  (seconds from file start)
  analyze_audio.py pauses <voiceover>        -> {"pauses": [[start, end], ...]}  (>=120 ms of silence)
  analyze_audio.py level <file> [from] [dur]  -> {"level_db", "p75_db"}  K-weighted median / p75 of 400 ms windows
  analyze_audio.py bed <mix>                  -> {"speech_db", "pause_floor", "gap_to_speech", "silent"}
                                                 K-weighted: how far under the voice the music bed sits

Only ffmpeg + numpy. Deterministic.
"""
import json, subprocess, sys
import numpy as np

SR = 16000


# ITU-R BS.1770 K-weighting (high shelf +4 dB, 38 Hz high-pass): loudness as heard, so a sub-heavy bed
# and a bright track at the same reading sound equally loud under the voice
KW = 'highshelf=f=1681:g=4:t=q:w=0.707,highpass=f=38:t=q:w=0.5'


def load(path, sr=SR, kw=False):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(sr)] + (['-af', KW] if kw else [])
                         + ['-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def env_db(x, hop):
    n = max(1, len(x) // hop)
    x = x[:n * hop].reshape(n, hop)
    return 20 * np.log10(np.sqrt((x ** 2).mean(1)) + 1e-9)


def cmd_vo(path, fps=15):
    x = load(path)
    hop = SR // fps
    e = env_db(x, hop)
    # typical speech level: 75th percentile of 400 ms RMS windows (hop 200 ms) -- the reference the SFX are levelled to
    w, h = int(0.4 * SR), int(0.2 * SR)
    wins = [20 * np.log10(np.sqrt((x[i:i + w] ** 2).mean()) + 1e-9) for i in range(0, max(1, len(x) - w), h)]
    speech = float(np.percentile(wins, 75)) if wins else -20.0
    print(json.dumps({"duration": round(len(x) / SR, 3), "fps": fps, "speech_db": round(speech, 1),
                      "env": [round(float(v), 1) for v in e]}))


def cmd_peaks(paths):
    out = {}
    for p in paths:
        x = load(p)
        e = env_db(x, SR // 200)  # 5 ms
        out[p] = {"duration": round(len(x) / SR, 3), "peak": round(float(np.argmax(e)) / 200, 3)}
    print(json.dumps(out))


def cmd_pauses(path, min_gap=0.12):
    x = load(path)
    e = env_db(x, SR // 100)  # 10 ms
    speech = np.percentile(e, 90)
    thr = max(speech - 30, np.percentile(e, 10) + 6)
    quiet = e < thr
    pauses, i = [], 0
    while i < len(quiet):
        if quiet[i]:
            j = i
            while j < len(quiet) and quiet[j]:
                j += 1
            if (j - i) / 100 >= min_gap:
                pauses.append([round(i / 100, 2), round(j / 100, 2)])
            i = j
        else:
            i += 1
    print(json.dumps({"duration": round(len(x) / SR, 3), "threshold_db": round(float(thr), 1), "pauses": pauses}))


def win_db(x, w=0.4, h=0.2):
    w, h = int(w * SR), int(h * SR)
    return np.array([20 * np.log10(np.sqrt((x[i:i + w] ** 2).mean()) + 1e-9) for i in range(0, max(1, len(x) - w), h)])


def cmd_level(path, start=0.0, dur=None):
    x = load(path, kw=True)
    a = int(float(start) * SR)
    x = x[a:a + int(float(dur) * SR)] if dur else x[a:]
    wins = win_db(x)
    print(json.dumps({"level_db": round(float(np.median(wins)), 1), "p75_db": round(float(np.percentile(wins, 75)), 1)}))


def cmd_bed(path):
    """How the music bed sits under the voice (K-weighted). Reference (STYLE_CHRONICLE.md §6): pause_floor
    (median level inside >=200 ms pauses vs speech p75 of 400 ms) and gap_to_speech (p5 vs p90 of 50 ms)."""
    x = load(path, kw=True)
    e = env_db(x, SR // 20)
    k = np.arange(len(e))
    e = e[(k > 10) & (k < len(e) - 20)]  # skip fade-in/out
    speech = float(np.percentile(win_db(x), 75))
    thr, floors, i = np.percentile(e, 10) + 3, [], 0
    while i < len(e):
        if e[i] < thr:
            j = i
            while j < len(e) and e[j] < thr:
                j += 1
            if j - i >= 4:
                floors.append(float(np.median(e[i:j])))
            i = j
        else:
            i += 1
    sp, gap = float(np.percentile(e, 90)), float(np.percentile(e, 5))
    print(json.dumps({"speech_db": round(speech, 1), "pause_floor": round(float(np.median(floors)) - speech, 1) if floors else None,
                      "pauses": len(floors), "gap_to_speech": round(gap - sp, 1), "silent": round(float((e < -60).mean()), 3)}))


if __name__ == '__main__':
    c = sys.argv[1]
    if c == 'vo':
        cmd_vo(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 15)
    elif c == 'peaks':
        cmd_peaks(sys.argv[2:])
    elif c == 'pauses':
        cmd_pauses(sys.argv[2])
    elif c == 'level':
        cmd_level(*sys.argv[2:5])
    elif c == 'bed':
        cmd_bed(sys.argv[2])
    else:
        sys.exit(__doc__)
