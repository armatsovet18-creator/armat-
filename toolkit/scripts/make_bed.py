#!/usr/bin/env python3
"""Original dark documentary music bed for «Чёрная хроника» — a stand-in until the user sends a track.

Measured on the reference mix: a continuous bed that never drops out (in the voice's pauses it sits only
~10 dB under the speech, K-weighted), no strong beat, heavy sub-bass (20 % of the whole mix's energy is
below 60 Hz). Layer gains are fitted to the reference's spectrum in the voice gaps.
So: a sub drone on the chord roots, a slow minor pad (detuned saws, low-passed, breathing), a soft
heartbeat kick, a faint ticking pulse and air, all in a synthetic room. Deterministic (seeded), numpy only.

  make_bed.py <out.wav|.m4a|.mp3> --dur 60 [--seed 3] [--key D] [--bpm 92] [--prog minor|tense|rise]

The builder sets the level by itself (analyze_audio.py level; edit.audio.musicRel, default -7 dB, which
puts the bed ~10 dB under the speech in the voice's pauses, like the reference).
"""
import math, os, subprocess, sys, tempfile, wave
import numpy as np

a = sys.argv[1:]
out = a[0]
opt = lambda k, d=None: a[a.index(k) + 1] if k in a else d
DUR = float(opt("--dur", "60")); SEED = int(opt("--seed", "3")); BPM = float(opt("--bpm", "92"))
KEY = opt("--key", "D"); PROG = opt("--prog", "minor")
SR = 44100
rng = np.random.default_rng(SEED)
N = int((DUR + 2.5) * SR)                       # + tail for the reverb; trimmed at the end
t = np.arange(N) / SR
NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}
root = NOTE[KEY]
hz = lambda midi: 440.0 * 2 ** ((midi - 69) / 12)
# chord = (root offset in semitones, minor/major); the progressions documentary beds lean on
PROGS = {"minor": [(0, "m"), (-4, "M"), (3, "M"), (-2, "M")],     # i - VI - III - VII
         "tense": [(0, "m"), (1, "M"), (0, "m"), (-2, "M")],      # i - bII - i - VII (phrygian unease)
         "rise":  [(0, "m"), (-4, "M"), (-2, "M"), (0, "m")]}     # i - VI - VII - i
chords = PROGS.get(PROG, PROGS["minor"])
bar = 4 * 60 / BPM
seg = 2 * bar                                    # two bars per chord
nseg = int(math.ceil((DUR + 2.5) / seg))


def fft_filter(x, lo=None, hi=None, slope=2.0):
    """zero-phase band filter by FFT magnitude (smooth Butterworth-like curves)"""
    n = 1 << (len(x) - 1).bit_length()
    X = np.fft.rfft(x, n); f = np.fft.rfftfreq(n, 1 / SR); g = np.ones_like(f)
    if hi: g *= 1 / np.sqrt(1 + (f / hi) ** (2 * slope))
    if lo: g *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** (2 * slope))
    return np.fft.irfft(X * g, n)[:len(x)]


def saw(freq, phase0=0.0):
    return 2 * ((t * freq + phase0) % 1.0) - 1


def env_segments(att, rel):
    """per-chord crossfading envelopes: list of arrays, one per segment"""
    envs = []
    for k in range(nseg):
        s0, s1 = k * seg, (k + 1) * seg
        e = np.clip((t - s0 + att / 2) / att, 0, 1) * np.clip((s1 + rel / 2 - t) / rel, 0, 1)
        envs.append(e ** 1.5)
    return envs


envs = env_segments(1.6, 1.6)
layers = {}                                      # name -> (L, R), each mixed later at a fitted gain

# 1) sub drone: chord root around 36-49 Hz + a touch of octave, slowly breathing, softly saturated
sub = np.zeros(N)
for k, e in enumerate(envs):
    off, _ = chords[k % len(chords)]
    m = 24 + root + off
    while hz(m) < 34: m += 12
    while hz(m) > 52: m -= 12
    f0 = hz(m)
    sub += e * (np.sin(2 * np.pi * f0 * t) + 0.25 * np.sin(2 * np.pi * 2 * f0 * t + 0.3))
sub *= 0.75 + 0.25 * np.sin(2 * np.pi * t / (bar * 4) - 1.2)
sub = np.tanh(1.4 * sub) / np.tanh(1.4)
layers["sub"] = (sub, sub)

# 2) pad: triads in octave 3, four detuned saws per note, a low-pass that slowly opens and closes
def pad(octave_shift, lo, hi_dark, hi_bright, voices=(-9, -3, 4, 10)):
    pl = np.zeros(N); pr = np.zeros(N)
    for k, e in enumerate(envs):
        off, q = chords[k % len(chords)]
        base = 48 + root + off + octave_shift
        while base > 52 + root + octave_shift: base -= 12
        for j, m in enumerate([base, base + (3 if q == "m" else 4), base + 7, base + 12]):
            for v, det in enumerate(voices):
                s_ = saw(hz(m) * 2 ** (det / 1200), rng.random()) * e
                (pl if v % 2 == 0 else pr)[:] += s_ * (0.7 if j == 3 else 1.0)
    dl, dr = fft_filter(pl, lo=lo, hi=hi_dark), fft_filter(pr, lo=lo, hi=hi_dark)
    bl, br = fft_filter(pl, lo=lo, hi=hi_bright), fft_filter(pr, lo=lo, hi=hi_bright)
    return dl * (1 - lfo) + bl * lfo, dr * (1 - lfo) + br * lfo
lfo = 0.5 - 0.5 * np.cos(2 * np.pi * t / (seg * 2))       # opens and closes every two chords
layers["pad"] = pad(0, 70, 500, 1400)
# shimmer: the same chords two octaves up, band 1-4 kHz, swelling — the "strings air" of the bed
sh_l, sh_r = pad(24, 900, 2500, 4500, voices=(-6, 6))
layers["shimmer"] = (sh_l * (0.4 + 0.6 * lfo), sh_r * (0.4 + 0.6 * lfo))

# 3) heartbeat: soft sub kick on beat 1 and the "and" of 2, a ghost on beat 3 — a pulse, not a beat
beat = 60 / BPM
kick = np.zeros(N)
klen = int(0.6 * SR); kt = np.arange(klen) / SR
kf = 42 + 55 * np.exp(-kt / 0.035)
kwave = np.sin(2 * np.pi * np.cumsum(kf) / SR) * np.exp(-kt / 0.22)
for b in np.arange(bar * 2, DUR, bar):                     # enters after two bars
    for off, g in ((0, 1.0), (1.5 * beat, 0.55), (2 * beat, 0.3)):
        i = int((b + off) * SR)
        if i + klen < N: kick[i:i + klen] += g * kwave
layers["kick"] = (kick, kick)

# 4) ticking: filtered noise clicks on eighth notes, accent on beats — documentary tension
tick = np.zeros(N); tl = int(0.03 * SR)
nb = rng.standard_normal(tl) * np.exp(-np.arange(tl) / (0.006 * SR))
for i_, b in enumerate(np.arange(bar * 4, DUR, beat / 2)):  # enters after four bars
    i = int(b * SR)
    if i + tl < N: tick[i:i + tl] += nb * (1.0 if i_ % 2 == 0 else 0.45)
tick = fft_filter(tick, lo=2500, hi=7000)
layers["tick"] = (tick, np.roll(tick, int(0.004 * SR)))

# 5) air: noise band that swells with the pad
air = fft_filter(rng.standard_normal(N), lo=2500, hi=6500) * (0.3 + 0.7 * lfo)
layers["air"] = (air, np.roll(air, 333))

# room: stereo decorrelated exponential IR (2.6 s), darkened; everything but sub and kick goes through it
ir_len = int(2.6 * SR); it = np.arange(ir_len) / SR
def ir():
    x = rng.standard_normal(ir_len) * np.exp(-it / 0.55)
    return fft_filter(x, hi=3500) * 0.02
def conv(x, h):
    n_ = 1 << (len(x) + len(h) - 1).bit_length()
    return np.fft.irfft(np.fft.rfft(x, n_) * np.fft.rfft(h, n_), n_)[:len(x)]
irl, irr = ir(), ir()
for name in ("pad", "shimmer", "tick", "air"):
    l_, r_ = layers[name]
    layers[name] = (l_ + 0.9 * conv(l_, irl), r_ + 0.9 * conv(r_, irr))

# fit the layer gains to the reference bed's spectrum (measured in its voice gaps), non-negative LSQ
BANDS = [(20, 60), (60, 150), (150, 400), (400, 1000), (1000, 3000), (3000, 8000)]
TARGET = np.array([0.354, 0.121, 0.205, 0.109, 0.107, 0.061])
CAP = {"tick": 0.04, "air": 0.5}                 # textures stay textures, whatever the fit wants
def band_energy(x):
    seg_ = x[: (len(x) // 4096) * 4096].reshape(-1, 4096) * np.hanning(4096)
    P = (np.abs(np.fft.rfft(seg_, axis=1)) ** 2).sum(0); f = np.fft.rfftfreq(4096, 1 / SR)
    return np.array([P[(f >= lo) & (f < hi)].sum() for lo, hi in BANDS])
names = list(layers)
A = np.stack([band_energy(layers[k][0] + layers[k][1]) for k in names], 1)   # bands x layers
A = A / A.sum(0, keepdims=True)                                              # each layer: unit energy
Wt = 1 / TARGET                                                              # relative error per band
w = np.ones(len(names)) / len(names)
for _ in range(3000):                                                        # multiplicative NNLS updates
    Aw = (A * Wt[:, None]); bw = TARGET * Wt
    w *= (Aw.T @ bw) / np.maximum(Aw.T @ (Aw @ w), 1e-12)
    for k, c in CAP.items():
        i = names.index(k); w[i] = min(w[i], c * w.sum())
share = (A @ w) / (A @ w).sum()
print("layer energy:", {k: round(float(v / w.sum()), 3) for k, v in zip(names, w)})
print("bands  fit:", np.round(share, 3), " target:", TARGET)
L = np.zeros(N); R = np.zeros(N)
for k, wk in zip(names, w):
    l_, r_ = layers[k]
    e_ = np.sqrt(((l_ + r_) ** 2).mean())
    g_ = np.sqrt(wk) / max(e_, 1e-12)
    L += g_ * l_; R += g_ * r_

# master: trim, fades, normalise to -18 dBFS RMS, safety limiter
n = int(DUR * SR)
L, R = L[:n], R[:n]
fade = np.ones(n); fi, fo = int(1.0 * SR), int(1.5 * SR)
fade[:fi] = np.linspace(0, 1, fi) ** 2; fade[-fo:] = np.linspace(1, 0, fo) ** 2
L *= fade; R *= fade
rms = np.sqrt((L ** 2 + R ** 2).mean() / 2)
g = 10 ** (-18 / 20) / max(rms, 1e-9)
L, R = np.tanh(L * g * 1.1) / 1.1, np.tanh(R * g * 1.1) / 1.1
pcm = (np.clip(np.stack([L, R], 1), -1, 1) * 32767 * 0.95).astype("<i2")
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
wav = out if out.lower().endswith(".wav") else tempfile.mktemp(suffix=".wav")
with wave.open(wav, "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
if wav != out:  # compressed copy for the project (a minute of WAV is 10 MB)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "aac" if out.lower().endswith(".m4a") else "libmp3lame",
                    "-b:a", "192k", out], check=True)
    os.remove(wav)
print(out)
