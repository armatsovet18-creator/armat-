#!/usr/bin/env node
// Garage Doodle builder: edit.json + words.json  ->  HyperFrames project (index.html + compositions/*).
// Every number here is the measured grammar of the 5 reference shorts (see EDITING_BIBLE.md).
// usage: node toolkit/build.mjs <video_dir>
//   <video_dir>/edit.json   the edit plan (schema: toolkit/EDIT_SCHEMA.md)
//   <video_dir>/words.json  [{text,start,end}] word timings of the voiceover
//   <video_dir>/assets/...  voiceover, images, sfx, music (paths in edit.json are relative to <video_dir>)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(process.argv[2] || ".");
const W = 1080, H = 1920, FPS = 30;
const r3 = (x) => Math.round(x * 1000) / 1000;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const edit = JSON.parse(fs.readFileSync(path.join(DIR, "edit.json"), "utf8"));
const words = JSON.parse(fs.readFileSync(path.join(DIR, edit.words || "words.json"), "utf8"))
  .map((w, i) => ({ ...w, i, text: String(w.text).trim() }))
  .filter((w) => w.text && !/^[♪�\[\(]/.test(w.text));

// ---------------------------------------------------------------- style tokens (from refs)
const C = {
  yellow: "#FFDD33", blue: "#1EC8FA", green: "#96F028", red: "#F83434", crimson: "#C8102E",
  white: "#FFFFFF", orange: "#FF9A1F", ink: "#0B0B0B", grey: "#BDBDBD",
  ...(edit.style?.colors || {}),
};
const SIZE = { xxl: 150, xl: 124, l: 100, m: 80, s: 62, xs: 48 }; // px font-size at 1080x1920
const TOP = edit.style?.headlineTop ?? 200;    // top of the headline stack
const HERO = { top: 430, bottom: 940, cx: 540 }; // hero image zone
const CAP_Y = edit.style?.captionY ?? 1000;     // centre of the one-word red caption
const MAXW = 980;                                 // widest a text line may be
const CHARW = 0.66;                               // Luckiest Guy average uppercase advance (em)

// deterministic RNG
let seed = edit.seed ?? 1337;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

// ---------------------------------------------------------------- time resolution
const norm = (s) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}%£$€]+/gu, "");
let cursor = 0;
function at(spec, fallback, advance = false) {
  if (spec === undefined || spec === null) return fallback;
  if (typeof spec === "number") return spec;
  let s = String(spec).trim(), off = 0;
  // "phrase +0.2" / "phrase -0.1" shifts; "#12" = word index; "t:12.5" = absolute seconds
  const m = s.match(/^(.*\S)\s+([+-]\d+(?:\.\d+)?)s?$/);
  if (m) { s = m[1].trim(); off = parseFloat(m[2]); }
  if (/^#\d+$/.test(s)) { const w = words[+s.slice(1)]; return w.start + off; }
  if (/^t:\d+(\.\d+)?$/.test(s)) return parseFloat(s.slice(2)) + off;
  const toks = s.split(/\s+/).map(norm).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    if (words[i].start + 1e-6 < cursor) continue;
    let ok = true;
    for (let k = 0; k < toks.length; k++) if (!words[i + k] || norm(words[i + k].text) !== toks[k]) { ok = false; break; }
    if (ok) { if (advance) cursor = words[i].start; return words[i].start + off; }
  }
  throw new Error(`edit.json: phrase not found after ${cursor.toFixed(2)}s: "${spec}"`);
}

// ---------------------------------------------------------------- audio facts
const PY = path.join(HERE, "scripts", "analyze_audio.py");
const voPath = path.join(DIR, edit.audio.voiceover);
const vo = JSON.parse(execFileSync("python3", [PY, "vo", voPath, "15"], { maxBuffer: 1 << 26 }).toString());
const DUR = r3(edit.duration ?? vo.duration); // the full voiceover, never cut
if ((words.at(-1)?.end ?? 0) > DUR + 0.05) console.warn(`words end at ${words.at(-1).end}s, after the voiceover (${DUR}s)`);

// SFX library, in order of preference:
//   1) this video's own sounds (assets/sfx or edit.audio.sfxDir), 2) the shared sound-design library
//   toolkit/library/sfx (the user's packs, imported once with classify_sfx.py import), 3) the generated kit.
// Every file is classified by name (EN/RU/DE) or by its sound, and gets its own volume so that its hit
// lands at a fixed level under the voice (TARGET, dB vs the voice's typical speech level).
const KINDS = ["whoosh", "swish", "pop", "click", "type", "impact", "ding", "riser", "shift", "engine"];
const CLS = path.join(HERE, "scripts", "classify_sfx.py");
const classify = (paths) => paths.length ? JSON.parse(execFileSync("python3", [CLS, "classify", ...paths], { maxBuffer: 1 << 26 }).toString()) : [];
function sfxLibrary() {
  const lib = Object.fromEntries(KINDS.map((k) => [k, []]));
  const info = {}; // rel path -> {kind, peak, duration, peak_rms_db}
  const add = (rel, r) => { if (KINDS.includes(r.kind) && !lib[r.kind].includes(rel)) { lib[r.kind].push(rel); info[rel] = r; } };
  // 1) the video's own sounds
  const own = path.join(DIR, edit.audio.sfxDir || "assets/sfx");
  if (fs.existsSync(own)) for (const r of classify([own])) if (r.kind) add(path.relative(DIR, r.file), r);
  // 2) the shared library: top up every kind to 4 takes, a seeded pick so each video sounds a little different
  const libRoot = path.join(HERE, "library", "sfx"), idx = path.join(libRoot, "index.json");
  if (fs.existsSync(idx) && edit.audio.library !== false) {
    const entries = JSON.parse(fs.readFileSync(idx, "utf8"));
    for (const k of KINDS) {
      const pool = entries.filter((e) => e.kind === k).sort((x, y) => x.path.localeCompare(y.path));
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      for (const e of pool.slice(0, Math.max(0, 4 - lib[k].length))) {
        const rel = path.join("assets", "sfx-lib", e.path);
        fs.mkdirSync(path.dirname(path.join(DIR, rel)), { recursive: true });
        fs.copyFileSync(path.join(libRoot, e.path), path.join(DIR, rel)); // media must live inside the project
        add(rel, e);
      }
    }
  }
  // 3) the generated kit for whatever is still missing
  const kit = "assets/sfx-kit";
  if (fs.existsSync(path.join(DIR, kit))) {
    const need = KINDS.filter((k) => !lib[k].length && ["whoosh", "swish", "pop", "click", "impact"].includes(k));
    const files = fs.readdirSync(path.join(DIR, kit)).filter((f) => need.includes(f.replace(/_\d+\.wav$/, ""))).sort();
    for (const r of classify(files.map((f) => path.join(DIR, kit, f)))) add(path.relative(DIR, r.file), { ...r, kind: path.basename(r.file).replace(/_\d+\.wav$/, "") });
  }
  if (!lib.swish.length) lib.swish = lib.whoosh;
  if (!lib.type.length) lib.type = lib.click;
  if (!lib.shift.length) lib.shift = lib.whoosh;
  return { lib, info };
}
const { lib: LIB, info: SFXINFO } = sfxLibrary();
// timing: the exact peak (5 ms) and the full file length; the classifier's numbers are for kind and level only
const allSfx = [...new Set(Object.values(LIB).flat())];
const PEAKS = allSfx.length ? JSON.parse(execFileSync("python3", [PY, "peaks", ...allSfx.map((f) => path.join(DIR, f))]).toString()) : {};
const peakOf = (f) => ({ peak_rms_db: SFXINFO[f]?.peak_rms_db ?? -20, ...(PEAKS[path.join(DIR, f)] || { peak: 0, duration: 0.5 }) });
// where each kind's hit sits relative to the voice's typical level (measured on the C43 mix)
const TARGET = { whoosh: -9, swish: -12, pop: -7.5, click: -11, type: -15, impact: 1, ding: -6, riser: -7, shift: -6, engine: -5, ...(edit.audio.sfxTarget || {}) };
const volumeOf = (f, kind) => {
  if (edit.audio.sfxVolume?.[kind] !== undefined) return edit.audio.sfxVolume[kind]; // explicit override
  const v = Math.pow(10, (vo.speech_db + TARGET[kind] + (edit.audio.sfxGain ?? 0) - peakOf(f).peak_rms_db) / 20);
  return r3(Math.min(2.5, Math.max(0.02, v)));
};
const sfxCues = []; // {t, kind}
const rot = {};
function cue(kind, t, force = false) {
  if (!kind || kind === "none" || !LIB[kind]?.length) return;
  const gap = kind === "impact" || force ? 0.12 : 0.32; // never pile sounds on top of each other
  if (sfxCues.some((c) => Math.abs(c.t - t) < gap && (c.kind === kind || kind !== "impact"))) return;
  sfxCues.push({ t, kind });
}

// ---------------------------------------------------------------- image geometry
// Images are drawn with object-fit: contain inside their box, so the picture's real rect on the canvas
// is known at build time. Annotations (box, arrow, lens, tag) can then be pinned to a point of the
// picture itself ("img": fractions of the image) instead of hand-measured canvas pixels.
const sizeCache = {};
function imgSize(src) {
  if (!sizeCache[src]) {
    const [w, h] = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", path.join(DIR, src)]).toString().trim().split(",").map(Number);
    sizeCache[src] = { w, h };
  }
  return sizeCache[src];
}
function containRect(src, left, top, bw, bh) {
  const s = imgSize(src); const k = Math.min(bw / s.w, bh / s.h);
  return { x: left + (bw - s.w * k) / 2, y: top + (bh - s.h * k) / 2, w: s.w * k, h: s.h * k, src };
}
const ptOn = (rect, fx, fy) => [Math.round(rect.x + fx * rect.w), Math.round(rect.y + fy * rect.h)];

// ---------------------------------------------------------------- text helpers
const fitSize = (text, size) => Math.min(size, Math.floor(MAXW / Math.max(1, [...text].length * CHARW)));
function textSpan(id, text, color, fs, cls = "") {
  const sw = Math.max(6, Math.round(fs * 0.17));
  return `<div id="${id}" class="t ${cls}" style="font-size:${fs}px;color:${color};-webkit-text-stroke:${sw}px #0b0b0b;text-shadow:0 ${Math.round(fs * 0.075)}px 0 #0b0b0b">${text}</div>`;
}

// ---------------------------------------------------------------- camera shake (seeded, decaying; ends exactly at rest)
function shake(sel, T, dur = 0.24, amp = 16, rot = 1.2, out = stageJS) {
  const n = Math.max(3, Math.round(dur / 0.033)), kf = [];
  for (let k = 0; k < n; k++) { const d = 1 - k / n; kf.push({ x: r3((rnd() * 2 - 1) * amp * d), y: r3((rnd() * 2 - 1) * amp * 0.7 * d), rotation: r3((rnd() * 2 - 1) * rot * d), duration: 0.033, ease: "none" }); }
  kf.push({ x: 0, y: 0, rotation: 0, duration: 0.05, ease: "power1.out" });
  out.push(`tl.to("${sel}",{keyframes:${JSON.stringify(kf)}},${r3(T)});`);
}

// ---------------------------------------------------------------- film clips (Bible §7, «Клипы из фильмов»)
// A clip is cut from the source film with ffmpeg at build time: trimmed, sped up/slowed down, cropped to its
// exact box (card / full / blur), re-encoded to H.264 30 fps with dense keyframes (Chromium seeks it frame-exactly,
// any source codec/container works), muted. Its own sound, if wanted, is a separate normalised WAV.
// Results are cached in assets/clips/ by a hash of the source and the parameters.
const clipHTML = [], clipJS = [], clipAudio = [], clipSpans = [];
const tc = (v) => {
  if (typeof v === "number") return v;
  const parts = String(v).trim().replace(",", ".").split(":").map(Number);
  if (!parts.length || parts.some(Number.isNaN)) throw new Error(`clip: bad timecode "${v}" (use 01:12:30.5, 12:30 or seconds)`);
  return parts.reduce((a, x) => a * 60 + x, 0);
};
const probeCache = {};
function probe(rel) {
  if (!probeCache[rel]) {
    const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:stream_side_data=rotation:format=duration", "-of", "json", path.join(DIR, rel)]).toString());
    const v = j.streams.find((s) => s.codec_type === "video");
    if (!v) throw new Error(`clip: no video stream in ${rel}`);
    const rot = Math.abs(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0) % 180 === 90;
    probeCache[rel] = { w: rot ? v.height : v.width, h: rot ? v.width : v.height, dur: parseFloat(j.format.duration), audio: j.streams.some((s) => s.codec_type === "audio") };
  }
  return probeCache[rel];
}
const atempo = (k) => { const f = []; let x = k; while (x > 2) { f.push("atempo=2"); x /= 2; } while (x < 0.5) { f.push("atempo=0.5"); x /= 0.5; } f.push(`atempo=${r3(x)}`); return f.join(","); };
const even = (x) => Math.max(2, Math.round(x / 2) * 2);
function ff(args) { execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] }); }
// c: the clip spec, T: start on the voice timeline, playDur: seconds of moving picture, returns geometry + files
function prepClip(c, playDur) {
  const src = c.src; if (!src || !fs.existsSync(path.join(DIR, src))) throw new Error(`clip: file not found: ${src}`);
  const info = probe(src), speed = c.speed ?? 1, from = tc(c.from ?? 0);
  let srcLen = playDur * speed;
  if (from >= info.dur) throw new Error(`clip: from=${c.from} is past the end of ${src} (${info.dur.toFixed(1)}s)`);
  if (from + srcLen > info.dur) { console.warn(`clip ${src}: only ${(info.dur - from).toFixed(2)}s left after ${c.from}; shortened`); srcLen = info.dur - from; playDur = srcLen / speed; }
  const fit = c.fit || "card", [fx, fy] = c.focus || [0.5, 0.5], z = Math.max(1, c.zoom ?? 1), hold = c.hold ?? 0;
  const cy = c.cy ?? (fit === "blur" ? 760 : (HERO.top + HERO.bottom) / 2);
  let w, h, rect, vf;
  const pre = [`setpts=(PTS-STARTPTS)/${speed}`, "fps=30"];
  if (z > 1) pre.push(`crop=iw/${z}:ih/${z}:(iw-iw/${z})*${fx}:(ih-ih/${z})*${fy}`);
  const grade = c.grade === "punch" ? ",eq=contrast=1.08:saturation=1.15:brightness=0.02" : c.grade === "bw" ? ",hue=s=0,eq=contrast=1.15" : "";
  const cover = (W2, H2) => `scale=${W2}:${H2}:force_original_aspect_ratio=increase,crop=${W2}:${H2}:(iw-${W2})*${fx}:(ih-${H2})*${fy},setsar=1`;
  if (fit === "blur") {
    // the whole film frame, sharp, over a blurred and darkened copy of itself filling 9:16
    const k = Math.min(W / info.w, (c.maxH ?? 1300) / info.h) * (c.scale ?? 1);
    const gw = even(info.w * k), gh = even(info.h * k);
    w = W; h = H; rect = { x: (W - gw) / 2, y: Math.round(cy - gh / 2), w: gw, h: gh };
    vf = `[0:v]${pre.join(",")}${grade},split[a][b];[a]${cover(W, H)},gblur=sigma=38,eq=brightness=-0.12:saturation=0.85[bg];[b]scale=${gw}:${gh},setsar=1[fg];[bg][fg]overlay=${rect.x}:${rect.y}`;
  } else {
    [w, h] = fit === "full" ? [W, H] : (c.box || [920, 518]).map(even);
    rect = fit === "full" ? { x: 0, y: 0, w, h } : { x: Math.round((c.cx ?? HERO.cx) - w / 2), y: Math.round(cy - h / 2), w, h };
    vf = `[0:v]${pre.join(",")}${grade},${cover(w, h)}`;
  }
  if (hold > 0) vf += `,tpad=stop_mode=clone:stop_duration=${r3(hold)}`; // freeze-frame at the end
  vf += "[v]";
  const st = fs.statSync(path.join(DIR, src));
  const key = crypto.createHash("sha1").update(JSON.stringify([src, st.size, st.mtimeMs, from, speed, r3(srcLen), fit, w, h, fx, fy, z, hold, rect, grade, 2])).digest("hex").slice(0, 10);
  const base = path.join("assets", "clips", `${path.basename(src).replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").slice(0, 40)}-${key}`);
  fs.mkdirSync(path.join(DIR, "assets", "clips"), { recursive: true });
  const total = r3(playDur + hold);
  const mp4 = `${base}.mp4`, poster = `${base}.jpg`;
  if (!fs.existsSync(path.join(DIR, mp4))) {
    ff(["-ss", String(from), "-t", String(r3(srcLen + 0.1)), "-i", path.join(DIR, src), "-filter_complex", vf, "-map", "[v]", "-an", "-t", String(total),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-g", "10", "-movflags", "+faststart", path.join(DIR, mp4)]);
    // the frame under the freeze (or the last one): lenses and boxes on a clip read it
    ff(["-sseof", "-0.05", "-i", path.join(DIR, mp4), "-frames:v", "1", "-q:v", "3", path.join(DIR, poster)]);
  }
  let wav = null;
  if (c.sound) {
    if (!info.audio) console.warn(`clip ${src}: no audio stream, sound ignored`);
    else {
      wav = `${base}.wav`;
      if (!fs.existsSync(path.join(DIR, wav)))
        ff(["-ss", String(from), "-t", String(r3(srcLen)), "-i", path.join(DIR, src), "-vn", "-af", `${atempo(speed)},loudnorm=I=-24:TP=-2:LRA=11`, "-ar", "48000", "-ac", "2", path.join(DIR, wav)]);
    }
  }
  return { mp4, poster, wav, w, h, rect, fit, total: r3(total), play: r3(playDur) };
}
let clipN = 0;
// builds one clip into the clips composition; returns {rect,end} so the page can hide its hero and pin annotations
function addClip(c, T, tEnd) {
  const id = `cl${++clipN}`;
  const speed = c.speed ?? 1, hold = c.hold ?? 0;
  let play;
  if (c.until !== undefined) play = at(c.until) - T - hold;
  else if (c.to !== undefined) play = (tc(c.to) - tc(c.from ?? 0)) / speed;
  else play = tEnd - T - hold;
  play = Math.min(play, DUR - T - hold);
  if (!(play > 0.1)) throw new Error(`clip ${c.src}: no time to play (${play?.toFixed?.(2)}s) at ${T.toFixed(2)}s`);
  const P = prepClip(c, play);
  const E = r3(T + P.total);
  const fit = P.fit, r = P.rect;
  const outer = fit === "card" ? `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px` : `left:0;top:0;width:${W}px;height:${H}px`;
  const frame = fit === "card" && c.frame !== false ? " card" : "";
  const rot = fit === "card" ? (c.rot ?? -1.5) : 0;
  clipHTML.push(`<div class="vclip" id="${id}" style="${outer}"><div class="vframe${frame}" style="--rot:${rot}deg"><div class="vpush" id="${id}-p"><video id="${id}-v" class="clip" data-start="${r3(T)}" data-duration="${P.total}" data-track-index="1" muted playsinline src="${esc(P.mp4)}"></video></div></div></div>`);
  let enter = c.enter || (fit === "card" ? "pop" : "cut");
  if (T < 0.05 && enter === "pop") enter = "popin";
  const EN = {
    pop: `tl.fromTo("#${id}",{opacity:0,scale:0.55,rotation:-4},{opacity:1,scale:1,rotation:0,duration:0.26,ease:"back.out(1.8)"},${r3(T)});`,
    popin: `tl.fromTo("#${id}",{opacity:1,scale:0.85},{opacity:1,scale:1,duration:0.26,ease:"back.out(2.2)",immediateRender:false},${r3(T)});`,
    zoom: `tl.fromTo("#${id}",{opacity:0,scale:1.45},{opacity:1,scale:1,duration:0.22,ease:"power3.out"},${r3(T)});`,
    zoomBlur: `tl.fromTo("#${id}",{opacity:0,scale:1.6,filter:"blur(18px)"},{opacity:1,scale:1,filter:"blur(0px)",duration:0.3,ease:"power3.out"},${r3(T)});`,
    slideR: `tl.fromTo("#${id}",{opacity:1,x:1200,filter:"blur(14px)"},{x:0,filter:"blur(0px)",duration:0.26,ease:"power3.out",immediateRender:false},${r3(T)});`,
    slideL: `tl.fromTo("#${id}",{opacity:1,x:-1200,filter:"blur(14px)"},{x:0,filter:"blur(0px)",duration:0.26,ease:"power3.out",immediateRender:false},${r3(T)});`,
    drop: `tl.fromTo("#${id}",{opacity:1,y:-900,rotation:-6},{y:0,rotation:0,duration:0.34,ease:"back.out(1.5)",immediateRender:false},${r3(T)});`,
    cut: `tl.set("#${id}",{opacity:1},${r3(T)});`,
  };
  clipJS.push(EN[enter] || EN.pop);
  clipJS.push(`tl.set("#${id}",{opacity:0},${E});`);
  if (c.push !== false) clipJS.push(`tl.fromTo("#${id}-p",{scale:1},{scale:${c.push ?? 1.04},duration:${r3(P.play)},ease:"sine.inOut"},${r3(T)});`);
  if (c.flash) { // a white flash covering the cut (film -> studio and back)
    const fid = `${id}-fl`; clipHTML.push(`<div class="vflash" id="${fid}"></div>`);
    clipJS.push(`tl.fromTo("#${fid}",{opacity:0.95},{opacity:0,duration:0.16,ease:"power2.out",immediateRender:false},${r3(T)});tl.set("#${fid}",{opacity:0},${r3(T + 0.17)});`);
  }
  const kind = { pop: "pop", popin: "pop", cut: "whoosh" }[enter] || "whoosh";
  cue(c.sfx ?? kind, T);
  if (hold > 0) { // freeze-frame: the picture stops on the beat and the frame takes a hit
    const tf = r3(T + P.play);
    cue(c.holdSfx ?? "impact", tf, true);
    if (c.holdShake !== false) shake(`#${id}`, tf, 0.2, 14, 1, clipJS);
    if (c.holdZoom !== false) clipJS.push(`tl.fromTo("#${id}-p",{scale:${c.push === false ? 1 : c.push ?? 1.04}},{scale:${r3((c.push === false ? 1 : c.push ?? 1.04) * 1.08)},duration:0.18,ease:"power3.out",immediateRender:false},${tf});`);
  }
  if (P.wav) {
    const vol = typeof c.sound === "number" ? c.sound : 1; // true ≈ 8 dB under the voice (a bed); 2 ≈ level with it
    clipAudio.push(`<audio id="${id}-a" class="clip" data-start="${r3(T)}" data-duration="${r3(P.play)}" data-track-index="14" data-volume="${vol}" data-fade-in="0.04" data-fade-out="0.12" src="${esc(P.wav)}"></audio>`);
  }
  const hideNarr = c.narrator ?? (fit === "card" ? "keep" : "hidden");
  if (hideNarr === "hidden") clipSpans.push({ t: r3(T), e: E });
  return { id, rect: { ...P.rect, src: P.poster }, end: E };
}

// ---------------------------------------------------------------- stage build
const pages = [];
const stageCSS = [], stageHTML = [], stageJS = [];
let uid = 0; const nid = (p) => `${p}${++uid}`;

const pagesIn = edit.pages || [];
const pageStarts = pagesIn.map((p, i) => r3(Math.max(0, at(p.at, i === 0 ? 0 : undefined, true) - (p.lead ?? 0.04))));
if (pageStarts[0] > 0.001) pageStarts[0] = 0; // frame 0 is never empty
let prevHeroSrc = null;
const shots = []; // narrator shots {t, shot}

pagesIn.forEach((p, pi) => {
  const t0 = pageStarts[pi];
  cursor = Math.max(0, t0 - 0.1); // phrases inside a page are searched from the page start
  const t1 = pi + 1 < pagesIn.length ? pageStarts[pi + 1] : DUR;
  const dur = r3(t1 - t0);
  const pid = `pg${pi + 1}`;
  const L = (t) => r3(Math.max(0, t - t0)); // local time inside the page
  const inner = [];
  if (p.shot) shots.push({ t: t0, shot: p.shot });
  let firstSfxDone = false;

  // ---------- headline lines (stacked from TOP)
  let y = TOP;
  const lineEls = [];
  const pageLines = []; // every line of the page in order of creation (for strike-through)
  const heroGeo = [];   // {t, rect, id} of every hero of the page (for annotations pinned to the picture)
  const heroAt = (T) => [...heroGeo].sort((a, b) => a.t - b.t).reverse().find((h) => h.t <= T + 0.02 && !(h.until <= T)) || heroGeo[0];
  const addLine = (ln, tAbs, idx) => {
    const size = SIZE[ln.size || (idx === 0 ? "l" : "m")] || ln.size;
    const fs = fitSize(ln.text, size);
    const id = `${pid}-l${idx}`;
    const color = C[ln.color || (idx === 0 ? "yellow" : "yellow")] || ln.color;
    let reveal = ln.reveal || (idx === 0 ? "type" : "shine");
    if (reveal === "roll") reveal = "pop"; // the number wheel was removed at the user's request
    const top = ln.y ?? y;
    y = top + fs * 1.08;
    const txt = esc(ln.text.toUpperCase());
    let html;
    if (reveal === "type") {
      const chars = [...txt.replace(/&amp;/g, "&")].map((ch, k) => `<span class="ch" id="${id}-c${k}">${ch === " " ? "&nbsp;" : esc(ch)}</span>`).join("");
      html = textSpan(id, chars + `<span class="cur" id="${id}-cur">|</span>`, color, fs);
    } else if (reveal === "shine") {
      html = textSpan(id, txt + `<span class="shine" id="${id}-sh" aria-hidden="true">${txt}</span>`, color, fs, "rel");
    } else html = textSpan(id, txt, color, fs);
    inner.push(`<div class="line" id="${id}-w" style="top:${Math.round(top)}px" data-layout-allow-safe-zone>${html}</div>`);
    const lt = L(tAbs);
    const n = [...ln.text].length;
    if (reveal === "type") {
      const cps = Math.min(0.05, 0.55 / Math.max(1, n)); // ~0.05 s per char, whole word <= 0.55 s
      stageJS.push(`tl.set("#${id}-w",{opacity:1},${t0 + lt});`);
      [...ln.text].forEach((_, k) => stageJS.push(`tl.set("#${id}-c${k}",{display:"inline"},${r3(t0 + lt + k * cps)});`));
      const tEnd = lt + n * cps;
      for (let b = 0; b < 6; b++) stageJS.push(`tl.set("#${id}-cur",{opacity:${b % 2 ? 0 : 1}},${r3(t0 + lt + (b === 0 ? 0 : tEnd + (b - 1) * 0.27))});`);
      stageJS.push(`tl.set("#${id}-cur",{opacity:0},${r3(t0 + tEnd + 1.4)});`);
      cue(ln.sfx ?? (idx === 0 ? null : "type"), tAbs);
    } else if (reveal === "shine") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:0.92},{opacity:1,scale:1,duration:0.12,ease:"power2.out"},${r3(t0 + lt)});`);
      stageJS.push(`tl.fromTo("#${id}-sh",{backgroundPosition:"130% 0"},{backgroundPosition:"-30% 0",duration:0.6,ease:"power1.inOut"},${r3(t0 + lt + 0.08)});`);
      cue(ln.sfx ?? "swish", tAbs);
    } else if (reveal === "stamp") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:1.75,rotation:-5},{opacity:1,scale:1,rotation:0,duration:0.2,ease:"power4.out"},${r3(t0 + lt)});`);
      stageJS.push(`tl.fromTo("#${id}-w",{x:-10},{x:0,duration:0.18,ease:"elastic.out(1,0.3)"},${r3(t0 + lt + 0.2)});`);
      cue(ln.sfx ?? "impact", tAbs, true);
      if (ln.shake !== false) shake(`#${pid}-cam`, r3(t0 + lt + 0.17), 0.2, 18, 1.4); // headline slam: the frame takes the hit
    } else if (reveal === "pop") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:0.4},{opacity:1,scale:1,duration:0.24,ease:"back.out(2.2)"},${r3(t0 + lt)});`);
      cue(ln.sfx ?? "pop", tAbs);
    } else if (reveal === "count") {
      const m = ln.text.match(/^([^\d]*)([\d,.]+)(.*)$/);
      stageJS.push(`tl.set("#${id}-w",{opacity:1},${r3(t0 + lt)});`);
      if (m) {
        const target = parseFloat(m[2].replace(/,/g, "")); const dec = (m[2].split(".")[1] || "").length; const comma = m[2].includes(",");
        stageJS.push(`(function(){const el=document.querySelector("#${id}");const o={v:0};tl.to(o,{v:${target},duration:0.7,ease:"power2.out",onUpdate:()=>{let s=o.v.toFixed(${dec});${comma ? 's=Number(s).toLocaleString("en-US");' : ""}el.textContent=${JSON.stringify(m[1].toUpperCase())}+s+${JSON.stringify(m[3].toUpperCase())};}},${r3(t0 + lt)});})();`);
      }
      cue(ln.sfx ?? "click", tAbs);
    } else {
      stageJS.push(`tl.set("#${id}-w",{opacity:1},${r3(t0 + lt)});`);
    }
    lineEls.push({ id, t: tAbs });
    pageLines.push({ id, t: tAbs, top, fs, n: [...ln.text].length });
  };
  const lines = p.lines || (p.title ? [{ text: p.title }] : []);
  lines.forEach((ln, k) => addLine(ln, at(ln.at, t0 + 0.02 + k * 0.28), k));
  if (lines.length) firstSfxDone = firstSfxDone || false;

  // ---------- hero (image, multi-image grid, or diagram) + timed swaps
  const heroes = [];
  if (p.hero) heroes.push({ ...p.hero, t: t0 });
  for (const it of p.add || []) if (it.hero) heroes.push({ ...it.hero, t: at(it.at) });
  heroes.forEach((h, hi) => {
    const id = `${pid}-h${hi}`;
    const fit = h.fit || "car"; // car: wide 980x420 · engine: 640x520 · logo: 300x300 · tall: 520x520 · full: 1000x520
    let box = h.box || { car: [980, 440], engine: [700, 520], logo: [320, 300], part: [520, 460], tall: [560, 520], full: [1020, 520] }[fit] || [980, 440];
    const cy = h.cy ?? (fit === "logo" ? 300 : (HERO.top + HERO.bottom) / 2);
    const cx = h.cx ?? HERO.cx;
    let left = Math.round(cx - box[0] / 2), top = Math.round(cy - box[1] / 2);
    const rect = containRect(h.src, left, top, box[0], box[1]);
    if (h.card) { // a photo with its own background: framed print, box hugs the picture
      box = [Math.round(rect.w), Math.round(rect.h)]; left = Math.round(rect.x); top = Math.round(rect.y);
    }
    heroGeo.push({ t: h.t, rect, id });
    const lt = L(h.t);
    const same = hi === 0 && prevHeroSrc === h.src && !h.enter;
    let enter = same ? "cut" : (h.enter || (fit === "logo" ? "drop" : "pop"));
    const T = r3(t0 + lt);
    if (T < 0.05 && enter === "pop") enter = "popin"; // frame 0 is the thumbnail: the hero is already there
    const until = heroes[hi + 1] ? heroes[hi + 1].t : t1;
    const moving = ["drive", "driveR", "whip", "whipR", "slideR", "slideL"].includes(enter);
    const dir = ["drive", "whip", "slideL"].includes(enter) ? 1 : -1; // +1: arrives from the left, travels right
    const enterDur = { drive: 0.42, driveR: 0.42, whip: 0.3, whipR: 0.3, slideR: 0.26, slideL: 0.26 }[enter] || 0.24;
    // --- car extras drawn inside the picture's own box (they follow push/squat): wheels, light sweep
    const ox = rect.x - left, oy = rect.y - top; // picture offset inside the hero box
    let extra = "";
    (h.wheels || []).forEach(([fx, fy, fr], k) => {
      const r = fr * rect.w, wx = ox + fx * rect.w, wy = oy + fy * rect.h;
      extra += `<div class="wheel" id="${id}-w${k}" style="left:${r3(wx - r)}px;top:${r3(wy - r)}px;width:${r3(2 * r)}px;height:${r3(2 * r)}px;background-image:url('${esc(h.src)}');background-size:${r3(rect.w)}px ${r3(rect.h)}px;background-position:${r3(-(fx * rect.w - r))}px ${r3(-(fy * rect.h - r))}px"></div>`;
    });
    if (h.sweep) extra += `<div class="sweep" style="left:${r3(ox)}px;top:${r3(oy)}px;width:${r3(rect.w)}px;height:${r3(rect.h)}px;-webkit-mask-image:url('${esc(h.src)}');mask-image:url('${esc(h.src)}')"><i id="${id}-sw"></i></div>`;
    const whipF = enter.startsWith("whip") ? `<svg width="0" height="0" style="position:absolute"><filter id="${id}-wf" x="-50%" y="-10%" width="200%" height="120%"><feGaussianBlur id="${id}-wb" stdDeviation="0 0"/></filter></svg>` : "";
    // --- speed lines behind the car while it travels in
    if (moving && h.lines !== false && fit !== "logo") {
      for (let k = 0; k < 7; k++) {
        const ly = r3(rect.y + rect.h * (0.15 + 0.7 * rnd())), lw = Math.round(260 + 340 * rnd()), lh = Math.round(5 + 6 * rnd());
        const sx = dir > 0 ? -lw - 80 : W + 80, ex = dir > 0 ? cx + 120 * rnd() : cx - lw - 120 * rnd();
        const sid = nid(`${pid}-sl`);
        inner.push(`<i class="streak" id="${sid}" style="top:${ly}px;width:${lw}px;height:${lh}px;background:linear-gradient(${dir > 0 ? "to left" : "to right"},rgba(40,40,40,.55),rgba(40,40,40,0))"></i>`);
        const d0 = r3(T + 0.03 * k);
        stageJS.push(`tl.fromTo("#${sid}",{x:${Math.round(sx)},opacity:0.9},{x:${Math.round(ex)},opacity:0,duration:${r3(enterDur + 0.25)},ease:"power2.out"},${d0});`);
      }
    }
    inner.push(`${whipF}<div class="hero${h.card ? " card" : ""}" id="${id}" style="left:${left}px;top:${top}px;width:${box[0]}px;height:${box[1]}px${whipF ? `;filter:url(#${id}-wf)` : ""}"><div class="push" id="${id}-p"><img id="${id}-img" src="${esc(h.src)}" alt=""/>${extra}</div></div>`);
    const E = {
      pop: `tl.fromTo("#${id}",{opacity:0,scale:0.55},{opacity:1,scale:1,duration:0.24,ease:"back.out(1.9)"},${T});`,
      popin: `tl.fromTo("#${id}",{opacity:1,scale:0.82},{opacity:1,scale:1,duration:0.26,ease:"back.out(2.2)"},${T});`,
      zoom: `tl.fromTo("#${id}",{opacity:0,scale:1.45},{opacity:1,scale:1,duration:0.22,ease:"power3.out"},${T});`,
      zoomBlur: `tl.fromTo("#${id}",{opacity:0,scale:1.75,filter:"blur(18px)"},{opacity:1,scale:1,filter:"blur(0px)",duration:0.32,ease:"power3.out"},${T});`,
      slideR: `tl.fromTo("#${id}",{opacity:1,x:1150,filter:"blur(14px)"},{x:0,filter:"blur(0px)",duration:0.26,ease:"power3.out"},${T});`,
      slideL: `tl.fromTo("#${id}",{opacity:1,x:-1150,filter:"blur(14px)"},{x:0,filter:"blur(0px)",duration:0.26,ease:"power3.out"},${T});`,
      drive: `tl.fromTo("#${id}",{opacity:1,x:-1250,scaleX:1.25,filter:"blur(22px)"},{x:0,scaleX:1,filter:"blur(0px)",duration:0.42,ease:"expo.out"},${T});`,
      driveR: `tl.fromTo("#${id}",{opacity:1,x:1250,scaleX:1.25,filter:"blur(22px)"},{x:0,scaleX:1,filter:"blur(0px)",duration:0.42,ease:"expo.out"},${T});`,
      whip: `tl.fromTo("#${id}",{opacity:1,x:-1300},{x:0,duration:0.3,ease:"power4.out"},${T});tl.fromTo("#${id}-wb",{attr:{stdDeviation:"60 0"}},{attr:{stdDeviation:"0 0"},duration:0.3,ease:"power3.out"},${T});`,
      whipR: `tl.fromTo("#${id}",{opacity:1,x:1300},{x:0,duration:0.3,ease:"power4.out"},${T});tl.fromTo("#${id}-wb",{attr:{stdDeviation:"60 0"}},{attr:{stdDeviation:"0 0"},duration:0.3,ease:"power3.out"},${T});`,
      drop: `tl.fromTo("#${id}",{opacity:1,y:-700},{y:0,duration:0.34,ease:"back.out(1.5)"},${T});`,
      rise: `tl.fromTo("#${id}",{opacity:1,y:700},{y:0,duration:0.3,ease:"power3.out"},${T});`,
      cut: `tl.set("#${id}",{opacity:1},${T});`,
    };
    stageJS.push(E[enter] || E.pop);
    const land = r3(T + enterDur * 0.85);
    // --- squat: the body dips toward the direction of travel as it stops, then settles (suspension)
    if (moving && h.squat !== false && fit !== "logo") {
      const a = r3(1.8 * dir);
      stageJS.push(`tl.fromTo("#${id}-p",{rotation:0},{rotation:${a},duration:0.1,ease:"power2.out",immediateRender:false},${land});`);
      stageJS.push(`tl.fromTo("#${id}-p",{rotation:${a}},{rotation:0,duration:0.55,ease:"elastic.out(1,0.35)",immediateRender:false},${r3(land + 0.1)});`);
    }
    // --- dust kicked up where the car stops (trailing side, at the tyres)
    if (moving && h.dust && fit !== "logo") {
      for (let k = 0; k < 6; k++) {
        const did = nid(`${pid}-du`), rr = Math.round(40 + 50 * rnd());
        const dx = rect.x + rect.w * (dir > 0 ? 0.08 + 0.3 * rnd() : 0.62 + 0.3 * rnd()), dy = rect.y + rect.h * (0.86 + 0.08 * rnd());
        inner.push(`<i class="dust" id="${did}" style="left:${Math.round(dx - rr)}px;top:${Math.round(dy - rr)}px;width:${2 * rr}px;height:${2 * rr}px"></i>`);
        stageJS.push(`tl.fromTo("#${did}",{opacity:0.75,scale:0.3,x:0,y:0},{opacity:0,scale:${r3(1.4 + rnd())},x:${Math.round(-dir * (60 + 120 * rnd()))},y:${Math.round(-20 - 40 * rnd())},duration:${r3(0.7 + 0.3 * rnd())},ease:"power2.out"},${r3(land + 0.02 * k)});`);
      }
    }
    // --- wheels spin while the car travels in and roll to a stop (or keep rolling)
    (h.wheels || []).forEach((_, k) => {
      const spin = (h.spin ?? 900) * dir;
      if (h.rolling) stageJS.push(`tl.fromTo("#${id}-w${k}",{rotation:0},{rotation:${r3(spin * Math.max(0.3, until - T) / 0.6)},duration:${r3(Math.max(0.3, until - T))},ease:"none"},${T});`);
      else stageJS.push(`tl.fromTo("#${id}-w${k}",{rotation:0},{rotation:${spin},duration:${r3(enterDur + 0.35)},ease:"power3.out"},${T});`);
    });
    // --- a round picture that turns (a wheel, a gauge): total degrees over its time on screen
    if (h.turn) stageJS.push(`tl.fromTo("#${id}-img",{rotation:0},{rotation:${h.turn},duration:${r3(Math.max(0.3, until - T))},ease:"${h.turnEase || "power2.out"}"},${T});`);
    // --- light sweeping over the body (masked by the picture itself)
    if (h.sweep) {
      const ts = h.sweep === true ? r3(T + enterDur + 0.15) : r3(at(h.sweep));
      stageJS.push(`tl.fromTo("#${id}-sw",{xPercent:-110},{xPercent:380,duration:0.75,ease:"power1.inOut"},${ts});`);
      cue(h.sweepSfx ?? "swish", ts);
    }
    // --- engine idle: a fine tremble of the whole car (after it has arrived)
    if (h.idle) {
      const s0 = r3(enter === "cut" ? T : T + enterDur + 0.1), n = Math.max(2, Math.floor((until - s0) / 0.05));
      const kf = Array.from({ length: n }, () => ({ x: r3((rnd() - 0.5) * 2.4), y: r3((rnd() - 0.5) * 2.4), duration: 0.05, ease: "none" }));
      kf.push({ x: 0, y: 0, duration: 0.05, ease: "none" });
      stageJS.push(`tl.to("#${id}-img",{keyframes:${JSON.stringify(kf)}},${s0});`);
      if (h.idleSfx !== false) cue("engine", s0);
    }
    // micro-push keeps every still alive (2.5-4 %), never on logos
    if (fit !== "logo" && h.push !== false)
      stageJS.push(`tl.fromTo("#${id}-p",{scale:1},{scale:${h.push ?? 1.035},duration:${r3(Math.max(0.3, until - h.t))},ease:"sine.inOut"},${T});`);
    if (h.pan) stageJS.push(`tl.fromTo("#${id}-p",{x:${-h.pan}},{x:${h.pan},duration:${r3(Math.max(0.3, until - h.t))},ease:"sine.inOut"},${T});`);
    if (heroes[hi + 1] && !heroes[hi + 1].keep) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(heroes[hi + 1].t)});`);
    const kind = { pop: "pop", popin: "pop", zoom: "whoosh", zoomBlur: "whoosh", slideR: "whoosh", slideL: "whoosh", drive: "whoosh", driveR: "whoosh", whip: "whoosh", whipR: "whoosh", drop: "whoosh", rise: "whoosh" }[enter];
    cue(h.sfx ?? kind, h.t);
    if (moving && h.shake) shake(`#${pid}-cam`, land, 0.22, 10, 0.6);
    if (hi === 0 || !h.keep) prevHeroSrc = h.src;
  });
  if (!heroes.length) prevHeroSrc = null;
  // ---------- film clips: replace the hero while they play (the hero under them is hidden, then comes back)
  const clipAt = (c, T) => {
    const k = addClip(c, T, t1);
    heroGeo.push({ t: T, rect: k.rect, id: k.id, until: k.end });
    let hi = -1; heroes.forEach((h, j) => { if (h.t <= T + 0.02) hi = j; });
    if (hi >= 0) {
      stageJS.push(`tl.set("#${pid}-h${hi}",{opacity:0},${r3(T)});`);
      const next = heroes[hi + 1] ? heroes[hi + 1].t : t1;
      if (k.end < next - 0.05) stageJS.push(`tl.set("#${pid}-h${hi}",{opacity:1},${k.end});`);
    }
    if (c.shot) shots.push({ t: T, shot: c.shot });
  };
  // an annotation pinned to a clip (no explicit until) leaves with the clip
  const clipOff = (id, T) => { const h = heroAt(T); if (h?.until) stageJS.push(`tl.set("#${id}",{opacity:0},${h.until});`); };
  if (p.clip) { clipAt(p.clip, r3(at(p.clip.at, t0))); prevHeroSrc = null; }

  // ---------- secondary logo above the hero (brand intro)
  if (p.logo) {
    const id = `${pid}-logo`;
    inner.push(`<div class="hero" id="${id}" style="left:${540 - 170}px;top:${p.logo.top ?? 170}px;width:340px;height:240px"><img src="${esc(p.logo.src)}" alt=""/></div>`);
    const T = r3(at(p.logo.at, t0));
    stageJS.push(`tl.fromTo("#${id}",{opacity:1,y:-520,rotation:-8},{y:0,rotation:0,duration:0.36,ease:"back.out(1.6)"},${T});`);
    if (p.logo.until) { const U = r3(at(p.logo.until)); stageJS.push(`tl.to("#${id}",{y:-420,opacity:0,duration:0.16,ease:"power3.in"},${r3(U - 0.16)});`); }
    cue(p.logo.sfx ?? "whoosh", T);
  }

  // ---------- page diagram (drawn before the add-items so they layer on top of it)
  if (p.diagram) {
    const D = buildDiagram(p.diagram, `${pid}-dg`, r3(t0 + 0.02), t0, t1);
    inner.push(D.html); stageJS.push(...D.js); cue(p.diagram.sfx ?? "pop", t0);
  }
  // ---------- add items
  for (const it of p.add || []) {
    if (it.hero) continue;
    const T = r3(at(it.at, t0));
    if (it.clip) { clipAt(it.clip, T); continue; }
    if (it.line) {
      if (it.line.replace) lineEls.splice(0).forEach((le) => stageJS.push(`tl.set("#${le.id}-w",{opacity:0},${T});`)), (y = TOP);
      addLine(it.line, T, lineEls.length + 10 * (inner.length + 1));
    } else if (it.part) {
      // a part/accessory flying onto the hero (engine upgrades, icons): x,y = centre on canvas
      const id = nid(`${pid}-pt`); const pw = it.part.w ?? 300, ph = it.part.h ?? pw;
      inner.push(`<div class="part" id="${id}" style="left:${Math.round((it.part.x ?? 540) - pw / 2)}px;top:${Math.round((it.part.y ?? 690) - ph / 2)}px;width:${pw}px;height:${ph}px"><img src="${esc(it.part.src)}" alt=""/></div>`);
      const d = it.part.from || "top";
      const from = { top: "y:-900", bottom: "y:900", left: "x:-900", right: "x:900", pop: "scale:0.2" }[d] || "y:-900";
      const rotEnd = it.part.rot ?? 0;
      // starts invisible: a fromTo renders its start state before its time, and a "pop" start is on screen
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,${from},rotation:${d === "pop" ? rotEnd : rotEnd - 12}},{opacity:1,x:0,y:0,scale:1,rotation:${rotEnd},duration:0.32,ease:"back.out(1.4)"},${T});`);
      if (it.part.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(it.part.until))});`);
      cue(it.sfx ?? (d === "pop" ? "pop" : "whoosh"), T);
      if (it.part.label) {
        const lid = nid(`${pid}-pl`);
        inner.push(`<div class="lab" id="${lid}" style="left:${Math.round((it.part.x ?? 540) - 200)}px;top:${Math.round((it.part.y ?? 690) + pw / 2 - 10)}px;width:400px">${textSpan(lid + "t", esc(it.part.label.toUpperCase()), C[it.part.labelColor || "green"], 40)}</div>`);
        stageJS.push(`tl.fromTo("#${lid}",{opacity:0,y:12},{opacity:1,y:0,duration:0.16,ease:"power2.out"},${r3(T + 0.18)});`);
      }
    } else if (it.box) {
      // highlight rectangle (yellow outline) drawn on: x,y,w,h on canvas, or img:[fx0,fy0,fx1,fy1] on the hero picture
      const id = nid(`${pid}-bx`); const b = { ...it.box };
      if (b.img) {
        const r = heroAt(T).rect, pad = b.pad ?? 10;
        const [x0, y0] = ptOn(r, b.img[0], b.img[1]), [x1, y1] = ptOn(r, b.img[2], b.img[3]);
        Object.assign(b, { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad });
      }
      inner.push(`<svg class="ov" id="${id}" style="left:${b.x}px;top:${b.y}px" width="${b.w}" height="${b.h}" viewBox="0 0 ${b.w} ${b.h}"><rect x="5" y="5" width="${b.w - 10}" height="${b.h - 10}" rx="10" fill="none" stroke="${C[b.color || "yellow"]}" stroke-width="9" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" id="${id}-r"/></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-r",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.35,ease:"power2.inOut"},${T});`);
      if (b.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(b.until))});`);
      else if (b.img) clipOff(id, T);
      cue(it.sfx ?? "click", T);
    } else if (it.arrow) {
      // pointer line from (x1,y1) to (x2,y2) with head, optional label at the tail; to:[fx,fy] pins the head to the hero picture
      const id = nid(`${pid}-ar`); const a = { ...it.arrow }; const col = C[a.color || "blue"];
      if (a.to) { [a.x2, a.y2] = ptOn(heroAt(T).rect, a.to[0], a.to[1]); }
      const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), hl = 34;
      const hx1 = a.x2 - hl * Math.cos(ang - 0.5), hy1 = a.y2 - hl * Math.sin(ang - 0.5), hx2 = a.x2 - hl * Math.cos(ang + 0.5), hy2 = a.y2 - hl * Math.sin(ang + 0.5);
      inner.push(`<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-p" d="M${a.x1} ${a.y1} L${a.x2} ${a.y2}" stroke="${col}" stroke-width="10" stroke-linecap="round" fill="none" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><path id="${id}-h" d="M${hx1} ${hy1} L${a.x2} ${a.y2} L${hx2} ${hy2}" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0"/></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-p",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.25,ease:"power2.out"},${T});tl.set("#${id}-h",{opacity:1},${r3(T + 0.22)});`);
      if (a.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(a.until))});`);
      else if (a.to) clipOff(id, T);
      if (a.label) { const lid = nid(`${pid}-al`); inner.push(`<div class="lab" id="${lid}" style="left:${a.x1 - 200}px;top:${a.y1 - 70}px;width:400px">${textSpan(lid + "t", esc(a.label.toUpperCase()), col, 40)}</div>`); stageJS.push(`tl.fromTo("#${lid}",{opacity:0},{opacity:1,duration:0.12},${r3(T + 0.1)});`); }
      cue(it.sfx ?? "click", T);
    } else if (it.bar) {
      // progress bar under the hero (0-60 times, durations): fills over `dur`
      const id = nid(`${pid}-bar`); const b = it.bar; const by = b.y ?? HERO.bottom - 6;
      inner.push(`<div class="bar" id="${id}" style="top:${by}px;left:${540 - (b.w ?? 860) / 2}px;width:${b.w ?? 860}px"><div class="fill" id="${id}-f" style="background:${C[b.color || "green"]}"></div></div>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-f",{scaleX:0},{scaleX:1,duration:${b.dur ?? 1.2},ease:"${b.ease || "power1.in"}"},${T});`);
      cue(it.sfx ?? "whoosh", T);
    } else if (it.wave) {
      // sound-wave bars (engine / exhaust sound)
      const id = nid(`${pid}-wv`); const n = 28; const wy = it.wave.y ?? 380;
      const bars = Array.from({ length: n }, (_, k) => `<i id="${id}-b${k}" style="left:${k * 22}px"></i>`).join("");
      inner.push(`<div class="wave" id="${id}" style="top:${wy}px;left:${540 - (n * 22) / 2}px;width:${n * 22}px">${bars}</div>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});`);
      const until = it.wave.until ? at(it.wave.until) : t1;
      for (let k = 0; k < n; k++) {
        const steps = Math.max(2, Math.round((until - T) / 0.12));
        const vals = Array.from({ length: steps }, () => r3(0.2 + rnd() * 0.8 * Math.sin(Math.PI * (k + 0.5) / n)));
        stageJS.push(`tl.to("#${id}-b${k}",{keyframes:${JSON.stringify(vals.map((v) => ({ scaleY: v, duration: 0.12, ease: "sine.inOut" })))}},${T});`);
      }
    } else if (it.diagram) {
      const D = buildDiagram(it.diagram, `${pid}-d${uid++}`, T, t0, t1);
      inner.push(D.html); stageJS.push(...D.js);
      cue(it.sfx ?? "pop", T);
    } else if (it.tag) {
      // small label at a canvas point (x,y) or pinned to the hero picture (img:[fx,fy]); pops in
      const id = nid(`${pid}-tg`); const g = it.tag; const col = C[g.color || "red"] || g.color;
      let [x, y2] = g.img ? ptOn(heroAt(T).rect, g.img[0], g.img[1]) : [g.x ?? 540, g.y ?? 690];
      x += g.dx ?? 0; y2 += g.dy ?? 0;
      const fs = fitSize(g.text, g.size ?? 46);
      inner.push(`<div class="lab" id="${id}" style="left:${Math.round(x - 300)}px;top:${Math.round(y2 - fs * 0.6)}px;width:600px">${textSpan(id + "t", esc(g.text.toUpperCase()), col, fs)}</div>`);
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,scale:0.3,rotation:${g.rot ?? 0}},{opacity:1,scale:1,rotation:${g.rot ?? 0},duration:0.22,ease:"back.out(2.4)"},${T});`);
      if (g.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(g.until))});`);
      else if (g.img) clipOff(id, T);
      cue(it.sfx ?? "pop", T);
    } else if (it.strike) {
      // red hand-drawn strike-through over a headline line of this page (line index in order of creation)
      const id = nid(`${pid}-st`); const s = it.strike; const ln = pageLines[s.line ?? pageLines.length - 1];
      const half = Math.min(500, (ln.n * CHARW * ln.fs) / 2 + 24), yy = ln.top + ln.fs * 0.5;
      inner.push(`<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-p" d="M${540 - half} ${yy + 10} L${540 + half} ${yy - 12}" stroke="${C[s.color || "red"]}" stroke-width="${Math.round(ln.fs * 0.16)}" stroke-linecap="round" fill="none" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-p",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.24,ease:"power2.out"},${T});`);
      cue(it.sfx ?? "swish", T);
    } else if (it.lens) {
      // magnifier: a round window at (x,y) showing the hero picture zoomed on point (fx,fy); optional pointer
      const id = nid(`${pid}-ln`); const l = it.lens; const hg = heroAt(T); const r = l.r ?? 190;
      const src = l.src ?? hg.rect.src; const zw = hg.rect.w * (l.zoom ?? 2.6), zh = hg.rect.h * (l.zoom ?? 2.6);
      const [px, py] = ptOn(hg.rect, l.fx, l.fy);
      const lx = l.x ?? 540, ly = l.y ?? 690;
      if (l.pointer !== false) {
        inner.push(`<svg class="ov full" id="${id}-pt" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><circle cx="${px}" cy="${py}" r="14" fill="none" stroke="#0b0b0b" stroke-width="7"/><path id="${id}-pl" d="M${px} ${py} L${lx} ${ly}" stroke="#0b0b0b" stroke-width="7" stroke-linecap="round" fill="none" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`);
        stageJS.push(`tl.set("#${id}-pt",{opacity:1},${T});tl.fromTo("#${id}-pl",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.18,ease:"power2.out"},${T});`);
      }
      inner.push(`<div class="lens" id="${id}" style="left:${lx - r}px;top:${ly - r}px;width:${2 * r}px;height:${2 * r}px"><img src="${esc(src)}" alt="" style="width:${Math.round(zw)}px;height:${Math.round(zh)}px;left:${Math.round(r - l.fx * zw)}px;top:${Math.round(r - l.fy * zh)}px"/></div>`);
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,scale:0.2},{opacity:1,scale:1,duration:0.3,ease:"back.out(1.8)"},${r3(T + 0.1)});`);
      if (l.until) stageJS.push(`tl.set(["#${id}","#${id}-pt"],{opacity:0},${r3(at(l.until))});`);
      else { clipOff(id, T); clipOff(`${id}-pt`, T); }
      cue(it.sfx ?? "whoosh", T);
    } else if (it.shake) {
      const k = it.shake === true ? {} : it.shake;
      shake(`#${pid}-cam`, T, k.dur ?? 0.24, k.amp ?? 16, k.rot ?? 1.2);
      if (it.sfx) cue(it.sfx, T);
    } else if (it.hide) {
      for (const sel of [].concat(it.hide)) stageJS.push(`tl.set("${sel}",{opacity:0},${T});`);
    }
    if (it.shot) shots.push({ t: T, shot: it.shot });
  }
  // an explicit sound for the page cut (heroes/diagrams already cue their own)
  if (p.sfx) cue(p.sfx, t0);
  stageJS.push(`tl.set("#${pid}-cam",{x:0,y:0,rotation:0},${t0});`);
  stageHTML.push(`<div class="clip page" id="${pid}" data-start="${t0}" data-duration="${dur}" data-track-index="1" data-layout-allow-overlap data-layout-allow-overflow><div class="cam" id="${pid}-cam">${inner.join("")}</div></div>`);
  pages.push({ pid, t0, t1 });
});

// ---------------------------------------------------------------- diagrams (drawn, flat, thick black outlines)
function buildDiagram(d, id, T, t0, t1) {
  const js = []; const R3 = r3; const cy = d.cy ?? 690;
  const tAt = (s, f) => R3(at(s, f));
  if (d.type === "nodes") {
    // rows of labelled circles linked by a line (gearbox shafts, steps, timelines). rows: [["C1","1","3","5"],["C2","2","4","6"]]
    const rows = d.rows; const gapX = d.gapX ?? 190, gapY = d.gapY ?? 160, r = d.r ?? 52;
    const nCol = Math.max(...rows.map((x) => x.length)); const x0 = 540 - ((nCol - 1) * gapX) / 2; const y0 = cy - ((rows.length - 1) * gapY) / 2;
    let s = `<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    rows.forEach((row, ri) => {
      const yy = y0 + ri * gapY;
      s += `<line id="${id}-ln${ri}" x1="${x0}" y1="${yy}" x2="${x0 + (row.length - 1) * gapX}" y2="${yy}" stroke="#9a9a9a" stroke-width="12"/>`;
      row.forEach((lab, ci) => {
        const xx = x0 + ci * gapX;
        s += `<g id="${id}-n${ri}-${ci}"><circle cx="${xx}" cy="${yy}" r="${r}" fill="#b9b9b9" stroke="#0b0b0b" stroke-width="10"/><text x="${xx}" y="${yy + r * 0.36}" text-anchor="middle" class="svgt" font-size="${r * 0.95}" fill="#FFDD33" stroke="#0b0b0b" stroke-width="7" paint-order="stroke">${esc(lab)}</text></g>`;
      });
    });
    s += `<rect id="${id}-sel" x="-200" y="-200" width="${r * 2 + 30}" height="${r * 2 + 30}" rx="12" fill="none" stroke="#FFDD33" stroke-width="9" opacity="0"/></svg>`;
    js.push(`tl.fromTo("#${id}",{opacity:0,scale:0.85,transformOrigin:"540px ${cy}px"},{opacity:1,scale:1,duration:0.22,ease:"back.out(1.7)"},${T});`);
    for (const st of d.steps || []) {
      const ts = tAt(st.at, T); const col = C[st.color || "blue"];
      if (st.row !== undefined) {
        js.push(`tl.set("#${id}-ln${st.row}",{attr:{stroke:"${col}"}},${ts});`);
        rows[st.row].forEach((_, ci) => js.push(`tl.set("#${id}-n${st.row}-${ci} circle",{attr:{fill:"${col}"}},${R3(ts + ci * 0.06)});`));
      }
      if (st.reset !== undefined) {
        js.push(`tl.set("#${id}-ln${st.reset}",{attr:{stroke:"#9a9a9a"}},${ts});`);
        rows[st.reset].forEach((_, ci) => js.push(`tl.set("#${id}-n${st.reset}-${ci} circle",{attr:{fill:"#b9b9b9"}},${ts});`));
      }
      if (st.select) {
        const [ri, ci] = st.select; const xx = x0 + ci * gapX - r - 15, yy = y0 + ri * gapY - r - 15;
        js.push(`tl.set("#${id}-sel",{attr:{x:${xx},y:${yy}},opacity:1},${ts});`);
      }
      cue(st.sfx ?? "click", ts);
    }
    return { html: s, js };
  }
  if (d.type === "awd") {
    // drivetrain: two axles, centre box, front/rear split labels
    const f = d.front ?? 50, r = d.rear ?? 50; const top = cy - 190, bot = cy + 150;
    const wheel = (x, y) => `<rect x="${x - 34}" y="${y - 62}" width="68" height="124" rx="16" fill="#3a3a3a" stroke="#0b0b0b" stroke-width="8"/><path d="M${x - 20} ${y - 40} h40 M${x - 20} ${y - 14} h40 M${x - 20} ${y + 12} h40 M${x - 20} ${y + 38} h40" stroke="#888" stroke-width="5"/>`;
    let s = `<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    s += `<line x1="340" y1="${top}" x2="740" y2="${top}" stroke="#3a3a3a" stroke-width="18"/><line x1="340" y1="${bot}" x2="740" y2="${bot}" stroke="#3a3a3a" stroke-width="18"/>`;
    s += `<line id="${id}-fs" x1="540" y1="${top}" x2="540" y2="${cy - 50}" stroke="${C.blue}" stroke-width="16" stroke-dasharray="14 10"/>`;
    s += `<line id="${id}-rs" x1="540" y1="${cy + 50}" x2="540" y2="${bot}" stroke="${C.green}" stroke-width="16"/>`;
    s += wheel(320, top) + wheel(760, top) + wheel(320, bot) + wheel(760, bot);
    s += `<rect x="455" y="${cy - 50}" width="170" height="100" rx="14" fill="#9c9c9c" stroke="#0b0b0b" stroke-width="8"/><text x="540" y="${cy + 14}" text-anchor="middle" class="svgt" font-size="36" fill="#FFDD33" stroke="#0b0b0b" stroke-width="6" paint-order="stroke">${esc((d.label || "TORQUE").toUpperCase())}</text>`;
    s += `<text id="${id}-ft" x="540" y="${top - 82}" text-anchor="middle" class="svgt" font-size="48" fill="${C.blue}" stroke="#0b0b0b" stroke-width="8" paint-order="stroke" opacity="0">${f}% ${esc(d.frontLabel || "FRONT")}</text>`;
    s += `<text id="${id}-rt" x="540" y="${bot + 118}" text-anchor="middle" class="svgt" font-size="48" fill="${C.green}" stroke="#0b0b0b" stroke-width="8" paint-order="stroke" opacity="0">${r}% ${esc(d.rearLabel || "REAR")}</text></svg>`;
    js.push(`tl.fromTo("#${id}",{opacity:0,scale:0.8,transformOrigin:"540px ${cy}px"},{opacity:1,scale:1,duration:0.24,ease:"back.out(1.7)"},${T});`);
    const ts = tAt(d.splitAt, R3(T + 0.6));
    js.push(`tl.set("#${id}-ft",{opacity:1},${ts});tl.set("#${id}-rt",{opacity:1},${R3(ts + 0.25)});`);
    js.push(`tl.fromTo("#${id}-fs",{strokeDashoffset:0},{strokeDashoffset:-120,duration:${R3(Math.max(0.5, t1 - T))},ease:"none"},${T});`);
    cue("click", ts);
    return { html: s, js };
  }
  if (d.type === "slots") {
    // numbered boxes in a row (gear count, ratings); steps light one box
    const n = d.count ?? 6, bw = 108, gap = 22, x0 = 540 - (n * bw + (n - 1) * gap) / 2, yy = d.y ?? cy - bw / 2;
    let s = `<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    for (let k = 0; k < n; k++) s += `<g><rect id="${id}-s${k}" x="${x0 + k * (bw + gap)}" y="${yy}" width="${bw}" height="${bw}" rx="14" fill="#3a3a3a" stroke="#0b0b0b" stroke-width="8"/><text x="${x0 + k * (bw + gap) + bw / 2}" y="${yy + bw * 0.7}" text-anchor="middle" class="svgt" font-size="64" fill="#fff" stroke="#0b0b0b" stroke-width="6" paint-order="stroke">${(d.labels || [])[k] ?? k + 1}</text></g>`;
    s += `</svg>`;
    js.push(`tl.fromTo("#${id}",{opacity:0,y:30},{opacity:1,y:0,duration:0.2,ease:"power3.out"},${T});`);
    let last = null;
    for (const st of d.steps || []) {
      const ts = tAt(st.at, T);
      if (last !== null && !st.keep) js.push(`tl.set("#${id}-s${last}",{attr:{fill:"#3a3a3a"}},${ts});`);
      js.push(`tl.set("#${id}-s${st.idx}",{attr:{fill:"${C[st.color || "green"]}"}},${ts});`); last = st.idx;
      cue(st.sfx ?? "click", ts);
    }
    return { html: s, js };
  }
  if (d.type === "vs") {
    // two columns compared: [{title, sub, value, color, img}] ; values reveal at valueAt
    const cols = d.cols; let html = `<div class="ov full" id="${id}">`;
    cols.forEach((c, k) => {
      const cx = k === 0 ? 290 : 790;
      html += `<div class="vscol" id="${id}-c${k}" style="left:${cx - 240}px;top:${cy - 250}px">`;
      html += textSpan(`${id}-t${k}`, esc(c.title.toUpperCase()), C[c.color || "yellow"], fitSize(c.title, 84));
      if (c.sub) html += textSpan(`${id}-u${k}`, esc(c.sub.toUpperCase()), C[c.subColor || "blue"], 46);
      if (c.img) html += `<div class="vsimg"><img src="${esc(c.img)}" alt=""/></div>`;
      if (c.value) html += `<div class="vsval" id="${id}-v${k}">${textSpan(`${id}-vt${k}`, esc(c.value.toUpperCase()), C[c.valueColor || "blue"], fitSize(c.value, 80))}</div>`;
      html += `</div>`;
    });
    html += `</div>`;
    js.push(`tl.set("#${id}",{opacity:1},${T});`);
    cols.forEach((c, k) => {
      js.push(`tl.fromTo("#${id}-c${k}",{opacity:0,x:${k ? 160 : -160}},{opacity:1,x:0,duration:0.22,ease:"power3.out"},${R3(T + k * 0.18)});`);
      if (c.value) { const tv = tAt(c.valueAt ?? d.valueAt, R3(T + 0.5 + k * 0.2)); js.push(`tl.fromTo("#${id}-v${k}",{opacity:0,scale:0.4},{opacity:1,scale:1,duration:0.2,ease:"back.out(2)"},${tv});`); cue("pop", tv); }
    });
    return { html, js };
  }
  if (d.type === "grid") {
    // 2-4 images with labels (platform siblings, rivals): items:[{src,label,at}]
    const it = d.items; const n = it.length; const pos = n === 2 ? [[290, cy], [790, cy]] : n === 3 ? [[290, cy - 120], [790, cy - 120], [540, cy + 150]] : [[290, cy - 130], [790, cy - 130], [290, cy + 150], [790, cy + 150]];
    const [gw, gh] = d.size || [470, 250];
    let html = `<div class="ov full" id="${id}">`;
    it.forEach((g, k) => {
      const rc = containRect(g.src, 0, 0, gw, gh); // explicit picture size, so a card frame hugs the picture
      html += `<div class="gcell" id="${id}-g${k}" style="left:${pos[k][0] - gw / 2 - 5}px;top:${pos[k][1] - gh / 2 - 15}px;width:${gw + 10}px"><div class="gimg${g.card ? " card" : ""}" style="width:${gw}px;height:${gh}px"><img src="${esc(g.src)}" alt="" style="width:${Math.round(rc.w)}px;height:${Math.round(rc.h)}px"/></div>${g.label ? textSpan(`${id}-gl${k}`, esc(g.label.toUpperCase()), C[g.color || "yellow"], fitSize(g.label, g.labelSize ?? 44)) : ""}</div>`;
    });
    html += `</div>`;
    js.push(`tl.set("#${id}",{opacity:1},${T});`);
    it.forEach((g, k) => { const tg = tAt(g.at, R3(T + k * 0.3)); js.push(`tl.fromTo("#${id}-g${k}",{opacity:0,scale:0.5},{opacity:1,scale:1,duration:0.22,ease:"back.out(1.8)"},${tg});`); if (k) cue("pop", tg); });
    return { html, js };
  }
  if (d.type === "relation") {
    // A  ->  B (owner -> brand, old -> new)
    const a = d.a, b = d.b; let html = `<div class="ov full" id="${id}">`;
    const [gw, gh] = d.size || [400, 180];
    const ax = Math.max(gw / 2 + 20, 270), bx = 1080 - ax; // picture centres
    const x1 = ax + gw / 2 + 12, x2 = bx - gw / 2 - 12;      // arrow between them
    const cell = (cid, g, cx) => { const rc = containRect(g.src, 0, 0, gw, gh);
      return `<div class="gcell" id="${cid}" style="left:${cx - gw / 2 - 5}px;top:${cy - gh / 2}px;width:${gw + 10}px"><div class="gimg${g.card ? " card" : ""}" style="width:${gw}px;height:${gh}px"><img src="${esc(g.src)}" alt="" style="width:${Math.round(rc.w)}px;height:${Math.round(rc.h)}px"/></div>${g.label ? textSpan(cid + "l", esc(g.label.toUpperCase()), C[g.color || "yellow"], fitSize(g.label, 44)) : ""}</div>`; };
    html += cell(`${id}-a`, a, ax);
    html += `<svg class="abs full" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-ar" d="M${x1} ${cy} L${x2} ${cy}" stroke="${C[d.color || "green"]}" stroke-width="14" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" opacity="0"/><path id="${id}-ah" d="M${x2 - 30} ${cy - 26} L${x2 + 4} ${cy} L${x2 - 30} ${cy + 26}" stroke="${C[d.color || "green"]}" stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0"/></svg>`;
    html += cell(`${id}-b`, b, bx) + `</div>`;
    const tb = tAt(d.bAt, R3(T + 0.45));
    js.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-a",{opacity:0,x:-200},{opacity:1,x:0,duration:0.22,ease:"power3.out"},${T});`);
    js.push(`tl.set("#${id}-ar",{opacity:1},${R3(tb - 0.2)});tl.fromTo("#${id}-ar",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.2},${R3(tb - 0.2)});tl.set("#${id}-ah",{opacity:1},${tb});`);
    js.push(`tl.fromTo("#${id}-b",{opacity:0,x:200},{opacity:1,x:0,duration:0.22,ease:"power3.out"},${tb});`);
    cue("whoosh", tb);
    return { html, js };
  }
  if (d.type === "cyl") {
    // engine banks: banks:[n,n] circles in columns; colours per bank; angle label optional
    const banks = d.banks || [3, 3]; const cols = d.colors || ["blue", "green"]; const r = d.r ?? 40; const SP = Math.min(100, 440 / Math.max(...banks));
    const gap = d.gap ?? 150, vee = d.vee ?? 0, span = Math.max(...banks) * SP;
    let s = `<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    if (vee) {
      // V engine seen from the front: two banks splayed +-vee degrees from a common crankcase
      const by = cy + span / 2 + 30;
      s += `<path d="M${540 - gap / 2 - 70} ${by - 10} Q540 ${by + 150} ${540 + gap / 2 + 70} ${by - 10} Z" fill="#7d7d7d" stroke="#0b0b0b" stroke-width="10"/>`;
    } else if (d.block !== false) s += `<rect x="${540 - banks.length * gap / 2 - 30}" y="${cy - span / 2 - 40 + (d.stagger ? 10 : 0)}" width="${banks.length * gap + 60}" height="${span + 80}" rx="26" fill="#8f8f8f" stroke="#0b0b0b" stroke-width="10"/>`;
    banks.forEach((n, bi) => {
      const x = 540 - ((banks.length - 1) * gap) / 2 + bi * gap;
      const ang = vee ? (bi === 0 ? -vee : vee) : 0;
      s += `<g transform="rotate(${ang} ${x} ${cy + span / 2 + 30})">`;
      if (vee) s += `<rect x="${x - r - 26}" y="${cy - span / 2 - 30}" width="${2 * r + 52}" height="${span + 60}" rx="22" fill="#9a9a9a" stroke="#0b0b0b" stroke-width="10"/>`;
      for (let k = 0; k < n; k++) { const yy = cy - ((n - 1) * SP) / 2 + k * SP + (d.stagger ? (bi % 2 ? 30 : -10) : 0); s += `<circle id="${id}-c${bi}-${k}" cx="${x}" cy="${yy}" r="${r}" fill="${C[cols[bi % cols.length]]}" stroke="#0b0b0b" stroke-width="9"/>`; }
      s += `</g>`;
    });
    if (d.label) s += `<text x="540" y="${vee ? cy + span / 2 + 78 : cy + span / 2 + 95}" text-anchor="middle" class="svgt" font-size="54" fill="${C.yellow}" stroke="#0b0b0b" stroke-width="9" paint-order="stroke">${esc(d.label.toUpperCase())}</text>`;
    s += `</svg>`;
    js.push(`tl.set("#${id}",{opacity:1},${T});`);
    let k2 = 0; banks.forEach((n, bi) => { for (let k = 0; k < n; k++) js.push(`tl.fromTo("#${id}-c${bi}-${k}",{scale:0,transformOrigin:"50% 50%"},{scale:1,duration:0.16,ease:"back.out(2.4)"},${R3(T + 0.05 * k2++)});`); });
    return { html: s, js };
  }
  if (d.type === "flow") {
    // in -> component -> out arrows (intercooler, intake): red in, blue out, centre image optional
    let html = `<div class="ov full" id="${id}">`;
    if (d.src) html += `<div class="gcell" id="${id}-m" style="left:300px;top:${cy - 90}px"><div class="gimg sm"><img src="${esc(d.src)}" alt=""/></div></div>`;
    html += `<svg class="abs full" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-i" d="M40 ${cy} L270 ${cy}" stroke="${C.red}" stroke-width="12" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><path id="${id}-o" d="M810 ${cy} L1040 ${cy}" stroke="${C.blue}" stroke-width="12" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg></div>`;
    js.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-i",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.35},${T});tl.fromTo("#${id}-o",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.35},${R3(T + 0.4)});`);
    if (d.src) js.push(`tl.fromTo("#${id}-m",{opacity:0,scale:0.6},{opacity:1,scale:1,duration:0.2,ease:"back.out(2)"},${T});`);
    return { html, js };
  }
  throw new Error(`unknown diagram type: ${d.type}`);
}

// ---------------------------------------------------------------- captions (one red word, measured style)
const UNIT = /^(hp|bhp|ps|kw|kg|lbs?|lb-ft|nm|rpm|mph|km\/h|kph|sec|seconds?|s|l|litres?|liters?|%|cc|v6|v8|v10|v12|bar|psi|л\.?с\.?|кг|нм|км\/ч|об\/мин|сек(унд[аы]?)?|л)$/i;
const capGroups = [];
for (let i = 0; i < words.length; i++) {
  const w = words[i];
  let text = w.text.replace(/^[^\p{L}\p{N}£$€]+|[^\p{L}\p{N}%+?!]+$/gu, "");
  let end = w.end, j = i;
  // number + unit -> one caption ("332 LB-FT", "5.2 SECONDS")
  if (/\d/.test(text) && words[i + 1] && UNIT.test(words[i + 1].text.replace(/[^\p{L}\p{N}%\/-]+/gu, "")) && words[i + 1].start - w.end < 0.25) {
    text += " " + words[i + 1].text.replace(/[^\p{L}\p{N}%\/-]+$/gu, ""); end = words[i + 1].end; j = i + 1;
  }
  if (!text) continue;
  capGroups.push({ text: text.toUpperCase(), start: w.start, end }); i = j;
}
const capHTML = [], capJS = [];
for (let k = capGroups.length - 1; k >= 0; k--) if (capGroups[k].start >= DUR - 0.1) capGroups.splice(k, 1);
capGroups.forEach((g, k) => {
  const next = capGroups[k + 1];
  const start = r3(Math.max(0.05, g.start - 0.02));
  let stop = next ? Math.min(next.start - 0.02, g.end + 0.6) : Math.min(DUR, g.end + 0.6);
  if (next && next.start - g.end < 0.6) stop = next.start - 0.02; // continuous speech: hold until the next word
  const dur = r3(Math.max(0.08, stop - start));
  const fs = fitSize(g.text, 92);
  const id = `cw${k}`;
  capHTML.push(`<div class="clip cap" id="${id}" data-start="${start}" data-duration="${dur}" data-track-index="2"><div class="capin" id="${id}-i">${textSpan(id + "-t", esc(g.text), C.red, fs)}</div></div>`);
  capJS.push(`tl.fromTo("#${id}-i",{scale:1.14},{scale:1,duration:0.08,ease:"power2.out"},${start});`);
});

// ---------------------------------------------------------------- narrator (shots, mouth from VO envelope, blinks, gestures)
// default narrator: the user's own host character (preset JSON next to the image), else the doodle SVG
const NARR_PRESET = path.join(DIR, "assets/narrator/hero_mechanic.json");
const narr = edit.narrator || (fs.existsSync(NARR_PRESET) ? JSON.parse(fs.readFileSync(NARR_PRESET, "utf8")) : { type: "svg" });
const SHOT = {
  // x,y = translation of the 600x1100 narrator box (its top-left at 240,1010 in wide), s = scale, r = rotation
  wide: { x: 0, y: 0, s: 0.78, r: 0 },
  medium: { x: 0, y: 70, s: 1.12, r: 0 },
  intro: { x: -70, y: 60, s: 1.55, r: -9 },
  close: { x: 150, y: 130, s: 2.5, r: -26 },
  hidden: { x: 0, y: 1200, s: 0.78, r: 0 },
  ...(edit.narratorShots || {}),
};
if (!shots.length || shots[0].t > 0.01) shots.unshift({ t: 0, shot: "intro" });
// full-frame clips cover the studio: the narrator ducks out for the clip and comes back in the shot he'd have had
for (const sp of clipSpans) {
  const before = shots.filter((s) => s.t <= sp.e + 0.001 && !s.clip).sort((a, b) => a.t - b.t).at(-1);
  for (let k = shots.length - 1; k >= 0; k--) if (shots[k].t > sp.t && shots[k].t < sp.e && !shots[k].clip) shots.splice(k, 1);
  shots.push({ t: sp.t, shot: "hidden", clip: true });
  if (sp.e < DUR - 0.05) shots.push({ t: sp.e, shot: before?.shot || "wide", clip: true, silent: true });
}
const narJS = [];
shots.sort((a, b) => a.t - b.t).forEach((s) => {
  const v = SHOT[s.shot] || SHOT.wide;
  narJS.push(`tl.set("#nar-cam",{x:${v.x},y:${v.y},scale:${v.s},rotation:${v.r}},${r3(s.t)});`);
  if (s.shot === "close" && !s.silent && narr.type !== "none") cue("whoosh", s.t); // a punch-in is a camera move: it sounds
});
// subtle idle sway (acting, not a pulse): +-1.2 deg every ~2.4 s, seeded
for (let t = 0; t < DUR; t += 2.4) narJS.push(`tl.to("#nar-body",{rotation:${r3((rnd() - 0.5) * 2.4)},duration:2.4,ease:"sine.inOut"},${r3(t)});`);
let mouthHTML = "";
if (narr.type !== "none") {
  const e = vo.env; const step = 1 / vo.fps;
  const hi = Math.max(...e.slice().sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(e.length * 0.1))));
  let state = "closed";
  e.forEach((db, k) => {
    const rel = db - hi;
    const ns = rel > -9 ? "wide" : rel > -22 ? "open" : "closed";
    if (ns !== state) {
      narJS.push(`tl.set(["#n-mouth-closed","#n-mouth-open","#n-mouth-wide"],{opacity:0},${r3(k * step)});tl.set("#n-mouth-${ns}",{opacity:1},${r3(k * step)});`);
      state = ns;
    }
  });
  for (let t = 1.7 + rnd() * 2; t < DUR; t += 2.6 + rnd() * 2.2) narJS.push(`tl.set("#n-eyes-open",{opacity:0},${r3(t)});tl.set("#n-eyes-shut",{opacity:1},${r3(t)});tl.set("#n-eyes-open",{opacity:1},${r3(t + 0.13)});tl.set("#n-eyes-shut",{opacity:0},${r3(t + 0.13)});`);
  if (narr.type === "svg") {
    // gestures: change arm pose on some page cuts
    pages.forEach((p, k) => {
      if (k === 0) return;
      const pose = rnd();
      const lu = pose < 0.35, rh = pose > 0.55;
      narJS.push(`tl.set("#n-arm-l-down",{opacity:${lu ? 0 : 1}},${p.t0});tl.set("#n-arm-l-up",{opacity:${lu ? 1 : 0}},${p.t0});tl.set("#n-arm-r-down",{opacity:${rh ? 0 : 1}},${p.t0});tl.set("#n-arm-r-hip",{opacity:${rh ? 1 : 0}},${p.t0});`);
    });
  } else {
    // a still character can't change pose: it reacts to every cut with a small squash-and-settle instead
    narJS.push(`tl.set("#nar-react",{scaleY:1,y:0},0);`);
    pages.forEach((p, k) => {
      if (k === 0) return;
      narJS.push(`tl.fromTo("#nar-react",{scaleY:0.965,y:10},{scaleY:1,y:0,duration:0.26,ease:"back.out(2.6)",immediateRender:false},${p.t0});`);
    });
  }
}
let narratorInner = "";
if (narr.type === "svg") narratorInner = fs.readFileSync(path.join(DIR, narr.src || "assets/narrator/narrator.svg"), "utf8").replace(/<\?xml[^>]*>/, "");
else if (narr.type === "image") {
  // the user's own character (a still cut-out). If `face` is given (image pixels), a drawn mouth and
  // eyelids are laid over the face so the still character talks and blinks with the voiceover.
  const s = imgSize(narr.src); const k = Math.min(600 / s.w, 1100 / s.h);
  const ox = (600 - s.w * k) / 2, oy = 1100 - s.h * k;
  const P = (x, y) => [r3(ox + x * k), r3(oy + y * k)];
  let ov = "";
  const f = narr.face;
  if (f) {
    const skin = f.skin || "#f4f4f4", ink = f.ink || "#111", sw = r3(Math.max(2.5, (f.line ?? 6) * k));
    const [mx, my] = P(f.mouth[0], f.mouth[1]); const mw = f.mouth[2] * k / 2; // half width
    const patch = `<ellipse cx="${mx}" cy="${my}" rx="${r3(mw * 1.25)}" ry="${r3(mw * 0.5)}" fill="${skin}"/>`;
    const mouth = (depth, teeth) => `${patch}<path d="M${r3(mx - mw * 0.78)} ${r3(my - mw * 0.12)} Q${mx} ${r3(my - mw * 0.24)} ${r3(mx + mw * 0.78)} ${r3(my - mw * 0.16)} Q${r3(mx + mw * 0.55)} ${r3(my + depth)} ${mx} ${r3(my + depth)} Q${r3(mx - mw * 0.6)} ${r3(my + depth)} ${r3(mx - mw * 0.78)} ${r3(my - mw * 0.12)} Z" fill="#2b2b2b" stroke="${ink}" stroke-width="${sw}" stroke-linejoin="round"/>` +
      (teeth ? `<path d="M${r3(mx - mw * 0.55)} ${r3(my - mw * 0.1)} L${r3(mx + mw * 0.55)} ${r3(my - mw * 0.13)}" stroke="#fff" stroke-width="${r3(sw * 1.3)}" stroke-linecap="round"/>` : "") +
      `<path d="M${r3(mx - mw * 0.32)} ${r3(my + depth * 0.72)} Q${mx} ${r3(my + depth * 0.4)} ${r3(mx + mw * 0.32)} ${r3(my + depth * 0.72)}" stroke="#e46a6a" stroke-width="${r3(sw * 1.2)}" fill="none" stroke-linecap="round"/>`;
    const lids = (f.eyes || []).map(([x, y, r]) => { const [ex, ey] = P(x, y); const rr = r * k; return `<circle cx="${ex}" cy="${ey}" r="${r3(rr * 1.35)}" fill="${skin}"/><path d="M${r3(ex - rr * 1.2)} ${ey} Q${ex} ${r3(ey + rr * 0.9)} ${r3(ex + rr * 1.2)} ${ey}" stroke="${ink}" stroke-width="${sw}" fill="none" stroke-linecap="round"/>`; }).join("");
    ov = `<svg viewBox="0 0 600 1100" width="600" height="1100" style="position:absolute;left:0;top:0;overflow:visible">` +
      `<g id="n-mouth-closed"></g><g id="n-mouth-open" opacity="0">${mouth(mw * 0.42, false)}</g><g id="n-mouth-wide" opacity="0">${mouth(mw * 0.7, true)}</g>` +
      `<g id="n-eyes-open"></g><g id="n-eyes-shut" opacity="0">${lids}</g></svg>`;
  }
  narratorInner = `<div id="nar-react" style="position:absolute;inset:0;transform-origin:50% 100%"><img src="${esc(narr.src)}" style="position:absolute;left:0;top:0;width:600px;height:1100px;object-fit:contain;object-position:bottom" alt=""/>${ov}</div>`;
}
else if (narr.type === "video") narratorInner = `<video id="nar-vid" class="clip" data-start="0" data-duration="${DUR}" muted playsinline src="${esc(narr.src)}" style="width:600px;height:1100px;object-fit:contain"></video>`;

// ---------------------------------------------------------------- write files
const FONT = `@font-face{font-family:"Garage";src:url("assets/fonts/luckiestguy-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC,U+2122;}
@font-face{font-family:"Garage";src:url("assets/fonts/rubik900-cyrillic.woff2") format("woff2");unicode-range:U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;}
@font-face{font-family:"GarageAlt";src:url("assets/fonts/rubik900-latin.woff2") format("woff2");}`;
const TEXTCSS = `.t{font-family:"Garage","GarageAlt",sans-serif;line-height:1;white-space:nowrap;letter-spacing:0.01em;paint-order:stroke fill;text-transform:uppercase;display:inline-block}
.svgt{font-family:"Garage","GarageAlt",sans-serif}`;

function sceneFile(id, css, html, js, extra = "") {
  return `<template>
  <style>
    ${FONT}
    #root{position:absolute;inset:0;overflow:hidden}
    ${TEXTCSS}
    ${css}
  </style>
  <div id="root" data-composition-id="${id}" data-width="${W}" data-height="${H}" data-layout-allow-overflow>
${html}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
${js.map((l) => "    " + l).join("\n")}
    ${extra}
    window.__timelines["${id}"] = tl;
  </script>
</template>
`;
}
fs.mkdirSync(path.join(DIR, "compositions"), { recursive: true });
const stageCss = `.page{position:absolute;inset:0}.cam{position:absolute;inset:0;transform-origin:50% 45%}
.streak{position:absolute;left:0;border-radius:6px;opacity:0;display:block}
.dust{position:absolute;border-radius:50%;background:radial-gradient(circle,rgba(150,145,135,.85) 0%,rgba(150,145,135,.45) 45%,rgba(150,145,135,0) 72%);opacity:0;display:block}
.wheel{position:absolute;border-radius:50%;background-repeat:no-repeat}
.sweep{position:absolute;overflow:hidden;-webkit-mask-size:100% 100%;mask-size:100% 100%;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;pointer-events:none}
.sweep i{position:absolute;top:-20%;left:0;width:28%;height:140%;background:linear-gradient(100deg,rgba(255,255,255,0) 0%,rgba(255,255,255,.85) 50%,rgba(255,255,255,0) 100%);display:block}
.line{position:absolute;left:0;width:${W}px;text-align:center;opacity:0}
.line .t.rel{position:relative}
.ch{display:none}.cur{opacity:0;margin-left:0.04em}
.shine{position:absolute;left:0;top:0;color:transparent;-webkit-text-stroke:0!important;text-shadow:none!important;background:linear-gradient(105deg,transparent 42%,rgba(255,255,255,.95) 50%,transparent 58%);background-size:260% 100%;background-position:130% 0;-webkit-background-clip:text;background-clip:text}
.hero,.part{position:absolute;opacity:0;display:flex;align-items:center;justify-content:center}
.push{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;transform-origin:50% 85%}
.hero img,.part img{width:100%;height:100%;object-fit:contain;filter:drop-shadow(0 18px 14px rgba(0,0,0,.28))}
.hero.card img,.gimg.card img{object-fit:cover;filter:none;outline:12px solid #fff;box-shadow:0 0 0 17px #0b0b0b,0 26px 30px 8px rgba(0,0,0,.32);transform:rotate(-1.5deg)}
.lens{position:absolute;border-radius:50%;overflow:hidden;border:10px solid #0b0b0b;box-shadow:0 0 0 9px #fff,0 18px 26px 6px rgba(0,0,0,.35);background:#fff;opacity:0}
.lens img{position:absolute;max-width:none;max-height:none}
.lab{position:absolute;text-align:center;opacity:0}
.abs{position:absolute;overflow:visible}.abs.full{left:0;top:0;width:${W}px;height:${H}px}
.ov{position:absolute;opacity:0;overflow:visible}.ov.full{left:0;top:0;width:${W}px;height:${H}px}
.bar{position:absolute;height:16px;border-radius:8px;background:rgba(40,40,40,.55);opacity:0;overflow:hidden}
.bar .fill{width:100%;height:100%;transform-origin:0 50%;border-radius:8px}
.wave{position:absolute;height:110px;opacity:0}.wave i{position:absolute;bottom:0;width:12px;height:110px;border-radius:6px;background:${C.blue};transform-origin:50% 50%;top:0}
.vscol{position:absolute;width:480px;display:flex;flex-direction:column;align-items:center;gap:10px;opacity:0}
.vsimg{width:440px;height:260px;display:flex;align-items:center;justify-content:center}.vsimg img{max-width:100%;max-height:100%;object-fit:contain}
.vsval{margin-top:6px}
.gcell{position:absolute;width:480px;display:flex;flex-direction:column;align-items:center;gap:6px}
.gimg{width:470px;height:250px;display:flex;align-items:center;justify-content:center}.gimg.sm{width:400px;height:180px}
.gimg img{max-width:100%;max-height:100%;object-fit:contain;filter:drop-shadow(0 12px 10px rgba(0,0,0,.25))}`;
fs.writeFileSync(path.join(DIR, "compositions/stage.html"), sceneFile("stage", stageCss, stageHTML.join("\n"), stageJS));
fs.writeFileSync(path.join(DIR, "compositions/captions.html"), sceneFile("captions",
  `.cap{position:absolute;left:0;top:${CAP_Y - 60}px;width:${W}px;height:120px}.capin{width:100%;height:100%;display:flex;align-items:center;justify-content:center}`,
  capHTML.join("\n"), capJS));
fs.writeFileSync(path.join(DIR, "compositions/narrator.html"), sceneFile("narrator",
  `#nar-cam{position:absolute;left:240px;top:1010px;width:600px;height:1100px;transform-origin:50% 8%}#nar-body{position:relative;width:100%;height:100%;transform-origin:50% 95%}#nar-body svg{width:600px;height:1100px}`,
  `    <div id="nar-cam"><div id="nar-body">${narratorInner}</div></div>`, narJS));

if (clipHTML.length) fs.writeFileSync(path.join(DIR, "compositions/clips.html"), sceneFile("clips",
  `.vclip{position:absolute;opacity:0}.vframe{position:absolute;inset:0;overflow:hidden;transform:rotate(var(--rot))}
.vframe.card{outline:12px solid #fff;box-shadow:0 0 0 17px #0b0b0b,0 26px 30px 8px rgba(0,0,0,.32)}
.vpush{position:absolute;inset:0;transform-origin:50% 50%}.vpush video{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover}
.vflash{position:absolute;left:0;top:0;width:${W}px;height:${H}px;background:#fff;opacity:0}`,
  clipHTML.join("\n"), clipJS));
else if (fs.existsSync(path.join(DIR, "compositions/clips.html"))) fs.rmSync(path.join(DIR, "compositions/clips.html"));

// audio
const audioTags = [...clipAudio];
audioTags.push(`<audio id="vo" class="clip" data-start="0" data-duration="${DUR}" data-track-index="10" data-volume="${edit.audio.voVolume ?? 1}" src="${esc(edit.audio.voiceover)}"></audio>`);
if (!edit.audio.music && edit.audio.music !== false) {
  const m = fs.existsSync(path.join(DIR, "assets")) && fs.readdirSync(path.join(DIR, "assets")).find((f) => /^music\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f));
  if (m) edit.audio.music = `assets/${m}`;
}
if (edit.audio.music) {
  const mv = edit.audio.musicVolume ?? 0.1;
  audioTags.push(`<audio id="music" class="clip" data-start="0" data-duration="${DUR}" data-track-index="11" data-volume="${mv}" data-fade-in="0.3" data-fade-out="1.2" data-media-start="${edit.audio.musicStart ?? 0}" src="${esc(edit.audio.music)}"></audio>`);
}
// budget: refs carry 14-21 effects a minute, spread evenly (an effect every ~3 s, never a pile-up).
// 1) impacts always; 2) scene-level whooshes up to 60 % of the budget; 3) the rest of the budget goes,
// one by one, into the currently longest silent gap (best-priority cue nearest the gap's middle).
const PRIO = { impact: 6, riser: 5, whoosh: 4, shift: 4, ding: 4, engine: 3, pop: 3, swish: 2, click: 1, type: 0 };
const budget = Math.round((edit.audio.sfxPerMin ?? 19) * DUR / 60);
const kept = [];
const spaced = (c) => !kept.some((k) => Math.abs(k.t - c.t) < 0.9);
const byPrio = [...sfxCues].sort((a, b) => (PRIO[b.kind] - PRIO[a.kind]) || (a.t - b.t));
for (const c of byPrio) if (c.kind === "impact") kept.push(c);
const opener = byPrio.find((c) => c.t < 0.5); if (opener && spaced(opener)) kept.push(opener); // the hook's first frame sounds
for (const c of byPrio) if (PRIO[c.kind] >= 4 && c.kind !== "impact" && kept.length < budget * 0.6 && spaced(c)) kept.push(c);
const blocked = new Set();
while (kept.length < budget) {
  // the film's edges are not cues: a cue may sit right at 0 s or at the very end
  const ts = [-1, ...kept.map((c) => c.t).sort((x, y) => x - y), DUR + 1];
  const len = ([x, y]) => Math.min(y, DUR) - Math.max(x, 0);
  const gaps = ts.slice(1).map((t, g) => [ts[g], t]).filter(([x, y]) => !blocked.has(`${x}|${y}`)).sort((g1, g2) => len(g2) - len(g1));
  if (!gaps.length || len(gaps[0]) < 1.8) break;
  const [x, y] = gaps[0], mid = (Math.max(x, 0) + Math.min(y, DUR)) / 2;
  const cand = sfxCues.filter((c) => !kept.includes(c) && c.t > x + 0.9 && c.t < y - 0.9)
    .sort((c1, c2) => (PRIO[c2.kind] - PRIO[c1.kind]) || (Math.abs(c1.t - mid) - Math.abs(c2.t - mid)));
  if (cand.length) kept.push(cand[0]); else blocked.add(`${x}|${y}`);
}
sfxCues.length = 0; sfxCues.push(...kept);
const firstImpact = sfxCues.filter((c) => c.kind === "impact").sort((a, b) => a.t - b.t)[0];
const riserFile = LIB.riser.find((f) => !f.includes("sfx-kit"));
if (firstImpact && riserFile && edit.audio.riser !== false) sfxCues.push({ t: firstImpact.t, kind: "riser" }); // its peak lands on the hit
sfxCues.sort((a, b) => a.t - b.t).forEach((c, k) => {
  const list = LIB[c.kind]; rot[c.kind] = ((rot[c.kind] ?? -1) + 1) % list.length; const f = list[rot[c.kind]];
  const pk = peakOf(f);
  const st = r3(Math.max(0, c.t + 1 / FPS - pk.peak)); // peak lands one frame after the picture
  audioTags.push(`<audio id="sfx${k}" class="clip" data-start="${st}" data-duration="${r3(Math.min(pk.duration, DUR - st))}" data-track-index="${12 + (k % 2)}" data-volume="${volumeOf(f, c.kind)}" src="${esc(f)}"></audio>`);
});

const vars = [
  { id: "color-yellow", type: "color", label: "Title yellow", default: C.yellow },
  { id: "color-red", type: "color", label: "Caption red", default: C.red },
];
const index = `<!doctype html>
<html lang="en" data-resolution="portrait" data-composition-variables='${JSON.stringify(vars)}'>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:${W}px;height:${H}px;overflow:hidden;background:#e6e6e6}
      #bg{position:absolute;left:0;top:0;width:${W}px;height:${H}px;object-fit:cover}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${DUR}" data-width="${W}" data-height="${H}">
      <img id="bg" class="clip" data-start="0" data-duration="${DUR}" data-track-index="0" src="${esc(edit.style?.background || "assets/bg/studio-grey.png")}" style="z-index:1" alt="" />
      <div id="narrator" data-composition-id="narrator" data-composition-src="compositions/narrator.html" data-start="0" data-duration="${DUR}" data-track-index="3" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index:2"${narr.type === "none" ? " data-hidden" : ""}></div>
      <div id="stage" data-composition-id="stage" data-composition-src="compositions/stage.html" data-start="0" data-duration="${DUR}" data-track-index="1" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index:4"></div>${clipHTML.length ? `
      <div id="clips" data-composition-id="clips" data-composition-src="compositions/clips.html" data-start="0" data-duration="${DUR}" data-track-index="4" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index:3"></div>` : ""}
      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${DUR}" data-track-index="2" data-track-kind="captions" data-width="${W}" data-height="${H}" style="z-index:5"></div>
      ${audioTags.join("\n      ")}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
fs.writeFileSync(path.join(DIR, "index.html"), index);
const report = { duration: DUR, pages: pages.length, clips: clipN, captions: capGroups.length, sfx: sfxCues.length, sfxPerMin: r3(sfxCues.length / (DUR / 60)), avgPage: r3(DUR / Math.max(1, pages.length)) };
fs.writeFileSync(path.join(DIR, "build-report.json"), JSON.stringify({ ...report, cues: sfxCues }, null, 2));
console.log(JSON.stringify(report));
