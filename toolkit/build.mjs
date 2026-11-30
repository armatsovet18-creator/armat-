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
    for (let k = 0; k < toks.length; k++) {
      const wd = words[i + k]; if (!wd) { ok = false; break; }
      const wn = norm(wd.text);
      // a hyphenated word may be named by its first part: "4MOTION" finds "4MOTION-Allradantrieb"
      const hy = wd.text.includes("-") && wn.startsWith(toks[k]) && norm(wd.text.split("-")[0]) === toks[k];
      if (wn !== toks[k] && !hy) { ok = false; break; }
    }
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
const TARGET = { whoosh: -9, swish: -12, pop: -7.5, click: -11, type: -15, impact: -2, ding: -6, riser: -7, shift: -6, engine: -5, ...(edit.audio.sfxTarget || {}) };
const volumeOf = (f, kind) => {
  if (edit.audio.sfxVolume?.[kind] !== undefined) return edit.audio.sfxVolume[kind]; // explicit override
  const v = Math.pow(10, (vo.speech_db + TARGET[kind] + (edit.audio.sfxGain ?? 0) - peakOf(f).peak_rms_db) / 20);
  return r3(Math.min(2.5, Math.max(0.02, v)));
};
const sfxCues = []; // {t, kind}
const rot = {};
function cue(kind, t, force = false, must = false) {
  if (!kind || kind === "none" || !LIB[kind]?.length) return;
  const gap = kind === "impact" || force ? 0.12 : 0.32; // never pile sounds on top of each other
  const near = sfxCues.findIndex((c) => Math.abs(c.t - t) < gap && (c.kind === kind || kind !== "impact"));
  if (near >= 0) {
    if (must && !sfxCues[near].must) sfxCues[near] = { t, kind, must }; // an explicit sound wins over an automatic one
    return;
  }
  sfxCues.push({ t, kind, must });
}
// spec = the author's explicit "sfx" (always kept), def = the automatic sound for that kind of event
const cueA = (spec, def, t) => (spec !== undefined && spec !== null ? cue(spec, t, false, spec !== "none") : cue(def, t));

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
function shake(sel, T, dur = 0.24, amp = 16, rot = 1.2) {
  const n = Math.max(3, Math.round(dur / 0.033)), kf = [];
  for (let k = 0; k < n; k++) { const d = 1 - k / n; kf.push({ x: r3((rnd() * 2 - 1) * amp * d), y: r3((rnd() * 2 - 1) * amp * 0.7 * d), rotation: r3((rnd() * 2 - 1) * rot * d), duration: 0.033, ease: "none" }); }
  kf.push({ x: 0, y: 0, rotation: 0, duration: 0.05, ease: "power1.out" });
  stageJS.push(`tl.to("${sel}",{keyframes:${JSON.stringify(kf)}},${r3(T)});`);
}

// ---------------------------------------------------------------- narrator shots (shared by the stage: pointing needs them)
// default narrator: the user's own host character (preset JSON next to the image), else the doodle SVG
const NARR_PRESET = path.join(DIR, "assets/narrator/hero_mechanic.json");
const narr = edit.narrator || (fs.existsSync(NARR_PRESET) ? JSON.parse(fs.readFileSync(NARR_PRESET, "utf8")) : { type: "svg" });
const SHOT = {
  // x,y = translation of the 600x1100 narrator box (its top-left at 240,1010 in wide), s = scale, r = rotation
  wide: { x: 0, y: 0, s: 0.78, r: 0 },
  medium: { x: 0, y: 70, s: 1.12, r: 0 },
  intro: { x: -70, y: 60, s: 1.55, r: -9 },
  close: { x: 150, y: 130, s: 2.5, r: -26 },
  left: { x: -340, y: 155, s: 0.62, r: 3 },   // small, bottom-left: the picture gets the frame
  right: { x: 340, y: 155, s: 0.62, r: -3 },
  peek: { x: 308, y: 440, s: 1.3, r: -14 },   // head peeking in from the bottom-right corner
  hidden: { x: 0, y: 1200, s: 0.78, r: 0 },
  ...(edit.narratorShots || {}),
};
const reacts = []; // {t, type, dir}
function shotAt(t, list) { let cur = "intro"; for (const s of [...list].sort((a, b) => a.t - b.t)) if (s.t <= t + 1e-6) cur = s.shot; return SHOT[cur] || SHOT.wide; }
// a point of the narrator box (600x1100) on the canvas for a given shot (origin 50% 8% = box (300,88) = canvas (540,1098))
function narPoint(v, bx, by) {
  const a = (v.r * Math.PI) / 180, dx = (bx - 300) * v.s, dy = (by - 88) * v.s;
  return [540 + dx * Math.cos(a) - dy * Math.sin(a) + v.x, 1098 + dx * Math.sin(a) + dy * Math.cos(a) + v.y];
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
  if (p.shot) shots.push({ t: t0, shot: p.shot, cut: p.cut ?? true });
  if (p.react) reacts.push({ t: t0 + 0.05, type: p.react, dir: p.reactDir });
  let firstSfxDone = false;

  // ---------- headline lines (stacked from TOP)
  let y = TOP;
  const lineEls = [];
  const pageLines = []; // every line of the page in order of creation (for strike-through)
  const heroGeo = [];   // {t, rect, id} of every hero of the page (for annotations pinned to the picture)
  const heroAt = (T) => {
    const hg = [...heroGeo].reverse().find((h) => h.t <= T + 0.02) || heroGeo[0];
    if (!hg || !hg.cams) return hg;
    const st = [...hg.cams].reverse().find((c) => c.t <= T + 0.02)?.st || hg.cams[0].st;
    const r = hg.rect; // camera: box point p -> (st.x + z*p) inside the box
    return { ...hg, rect: { ...r, x: hg.left + st.x + st.scale * (r.x - hg.left), y: hg.top + st.y + st.scale * (r.y - hg.top), w: r.w * st.scale, h: r.h * st.scale } };
  };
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
    } else if (reveal === "words") {
      // kinetic type: every word lands when it is spoken; [bracketed] words are the key words: bigger, own colour, slammed in
      const es = ln.emScale ?? 1.45, emCol = C[ln.emColor || "red"] || ln.emColor;
      const toks = []; ln.text.replace(/\[([^\]]+)\]|(\S+)/g, (m, em, plain) => { toks.push({ t: em ?? plain, em: em !== undefined }); return m; });
      const eff = toks.reduce((a, tk) => a + ([...tk.t].length + 1) * (tk.em ? es : 1), -1);
      const fsW = Math.min(size, Math.floor(MAXW / Math.max(1, eff * CHARW)));
      const spans = toks.map((tk, k) => {
        const f = tk.em ? fsW * es : fsW;
        return `<span class="w" id="${id}-k${k}" style="font-size:${r3(f)}px;${tk.em ? `color:${emCol};` : ""}-webkit-text-stroke:${Math.max(6, Math.round(f * 0.17))}px #0b0b0b;text-shadow:0 ${Math.round(f * 0.075)}px 0 #0b0b0b">${esc(tk.t.toUpperCase())}</span>`;
      }).join("");
      html = `<div id="${id}" class="t wline" style="color:${color};font-size:${r3(fsW)}px">${spans}</div>`; // gap = 0.22 em of the base size
      ln._words = { toks, es, fsW };
      y = top + fsW * (toks.some((tk) => tk.em) ? es : 1) * 1.04;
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
      cueA(ln.sfx, (idx === 0 ? null : "type"), tAbs);
    } else if (reveal === "shine") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:0.92},{opacity:1,scale:1,duration:0.12,ease:"power2.out"},${r3(t0 + lt)});`);
      stageJS.push(`tl.fromTo("#${id}-sh",{backgroundPosition:"130% 0"},{backgroundPosition:"-30% 0",duration:0.6,ease:"power1.inOut"},${r3(t0 + lt + 0.08)});`);
      cueA(ln.sfx, "swish", tAbs);
    } else if (reveal === "stamp") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:1.75,rotation:-5},{opacity:1,scale:1,rotation:0,duration:0.2,ease:"power4.out"},${r3(t0 + lt)});`);
      stageJS.push(`tl.fromTo("#${id}-w",{x:-10},{x:0,duration:0.18,ease:"elastic.out(1,0.3)"},${r3(t0 + lt + 0.2)});`);
      cueA(ln.sfx, "impact", tAbs, true);
      if (ln.shake !== false) shake(`#${pid}-cam`, r3(t0 + lt + 0.17), 0.2, 18, 1.4); // headline slam: the frame takes the hit
    } else if (reveal === "pop") {
      stageJS.push(`tl.fromTo("#${id}-w",{opacity:0,scale:0.4},{opacity:1,scale:1,duration:0.24,ease:"back.out(2.2)"},${r3(t0 + lt)});`);
      cueA(ln.sfx, "pop", tAbs);
    } else if (reveal === "words") {
      const { toks } = ln._words; let j = words.findIndex((wd) => wd.start >= tAbs - 0.06); if (j < 0) j = words.length;
      let prevT = r3(t0 + lt); const times = [];
      for (const tk of toks) {
        const nt = norm(tk.t); let hit = -1;
        if (nt) for (let q = j; q < Math.min(words.length, j + 7); q++) {
          const wn = norm(words[q].text);
          if (wn === nt || wn.startsWith(nt) || (nt.length > 3 && nt.startsWith(wn))) { hit = q; break; }
        }
        const tw = hit >= 0 ? r3(Math.max(prevT, words[hit].start - 0.02)) : r3(prevT + (nt ? 0.12 : 0.04));
        if (hit >= 0) j = hit + 1;
        times.push(tw); prevT = tw;
      }
      stageJS.push(`tl.set("#${id}-w",{opacity:1},${times[0]});`);
      toks.forEach((tk, k) => {
        if (tk.em) {
          stageJS.push(`tl.fromTo("#${id}-k${k}",{opacity:0,scale:1.9,rotation:-7},{opacity:1,scale:1,rotation:0,duration:0.2,ease:"power4.out"},${times[k]});`);
          cueA(ln.sfx, "pop", times[k]);
        } else stageJS.push(`tl.fromTo("#${id}-k${k}",{opacity:0,y:24,scale:0.7,filter:"blur(6px)"},{opacity:1,y:0,scale:1,filter:"blur(0px)",duration:0.16,ease:"back.out(2)"},${times[k]});`);
      });
    } else if (reveal === "count") {
      const m = ln.text.match(/^([^\d]*)([\d,.]+)(.*)$/);
      stageJS.push(`tl.set("#${id}-w",{opacity:1},${r3(t0 + lt)});`);
      if (m) {
        const target = parseFloat(m[2].replace(/,/g, "")); const dec = (m[2].split(".")[1] || "").length; const comma = m[2].includes(",");
        stageJS.push(`(function(){const el=document.querySelector("#${id}");const o={v:0};tl.to(o,{v:${target},duration:0.7,ease:"power2.out",onUpdate:()=>{let s=o.v.toFixed(${dec});${comma ? 's=Number(s).toLocaleString("en-US");' : ""}el.textContent=${JSON.stringify(m[1].toUpperCase())}+s+${JSON.stringify(m[3].toUpperCase())};}},${r3(t0 + lt)});})();`);
      }
      cueA(ln.sfx, "click", tAbs);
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
    const exType = typeof h.exit === "string" ? h.exit : h.exit?.type;
    const whipF = (enter.startsWith("whip") || (exType || "").startsWith("whip")) ? `<svg width="0" height="0" style="position:absolute"><filter id="${id}-wf" x="-50%" y="-10%" width="200%" height="120%"><feGaussianBlur id="${id}-wb" stdDeviation="0 0"/></filter></svg>` : "";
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
    // the picture's rect as the camera keyframes show it at time t (the move is assumed finished)
    const camRectAt = (t) => {
      if (!h.cam) return rect;
      let k = h.cam[0];
      for (const kk of h.cam.slice(1)) { const tk = kk.at !== undefined ? at(kk.at) : T; if (tk + (kk.dur ?? 0.6) <= t + 0.02) k = kk; }
      const z = k.z ?? 1, px = ox + (k.fx ?? 0.5) * rect.w, py = oy + (k.fy ?? 0.5) * rect.h;
      const cxx = box[0] / 2 + (k.dx ?? 0) - z * px, cyy = box[1] / 2 + (k.dy ?? 0) - z * py;
      return { x: left + cxx + z * ox, y: top + cyy + z * oy, w: rect.w * z, h: rect.h * z };
    };
    // --- driving in place (the reference loop): road streams past, body bobs, dust at the rear tyre, air arcs
    const drv = h.driving ? (h.driving === true ? {} : h.driving) : null;
    let drvArcs = "";
    if (drv) {
      const d0 = r3(drv.at ? at(drv.at) : T + (enter === "cut" ? 0.02 : enterDur)), d1 = r3(drv.until ? at(drv.until) : until - 0.04);
      const rect0 = rect; { const rr = camRectAt(d0); rect.x = rr.x; rect.y = rr.y; rect.w = rr.w; rect.h = rr.h; } // place effects where the car is on screen
      const fdir = drv.dir ?? 1; // the way the car faces: +1 right, -1 left; the road streams the other way
      for (let ts = d0; ts < d1 - 0.2; ts += drv.every ?? 0.09) {
        const lw = Math.round(140 + 300 * rnd()), lh = Math.round(4 + 6 * rnd());
        const ly = r3(rect.y + rect.h * (0.18 + 0.78 * rnd()));
        const sx = fdir > 0 ? rect.x + rect.w * (0.45 + 0.5 * rnd()) : rect.x + rect.w * (0.05 + 0.5 * rnd()) - lw;
        const ex = fdir > 0 ? -lw - 60 : W + 60;
        const sid = nid(`${pid}-ds`);
        inner.push(`<i class="streak" id="${sid}" style="top:${ly}px;width:${lw}px;height:${lh}px;background:linear-gradient(${fdir > 0 ? "to right" : "to left"},rgba(35,35,35,.6),rgba(35,35,35,0))"></i>`);
        const dd = r3(0.32 + 0.22 * rnd());
        stageJS.push(`tl.fromTo("#${sid}",{x:${Math.round(sx)},opacity:0},{keyframes:[{x:${Math.round(sx + (ex - sx) * 0.25)},opacity:0.85,duration:${r3(dd * 0.25)},ease:"none"},{x:${Math.round(ex)},opacity:0,duration:${r3(dd * 0.75)},ease:"none"}]},${r3(ts)});`);
      }
      const [rfx, rfy] = drv.rear || (fdir > 0 ? [0.2, 0.9] : [0.8, 0.9]);
      for (let ts = d0; ts < d1 - 0.3; ts += drv.dustEvery ?? 0.28) {
        const did = nid(`${pid}-dd`), rr = Math.round(28 + 34 * rnd());
        const dx = rect.x + rfx * rect.w, dy = rect.y + rfy * rect.h;
        inner.push(`<i class="dust" id="${did}" style="left:${Math.round(dx - rr)}px;top:${Math.round(dy - rr)}px;width:${2 * rr}px;height:${2 * rr}px"></i>`);
        stageJS.push(`tl.fromTo("#${did}",{opacity:0.7,scale:0.35,x:0,y:0},{opacity:0,scale:${r3(1.3 + rnd())},x:${Math.round(-fdir * (110 + 140 * rnd()))},y:${Math.round(-15 - 35 * rnd())},duration:${r3(0.6 + 0.3 * rnd())},ease:"power2.out"},${r3(ts)});`);
      }
      const nb = Math.max(1, Math.floor((d1 - d0) / 0.2));
      stageJS.push(`tl.fromTo("#${id}-p",{y:0},{y:${-(drv.bob ?? 5)},duration:0.1,ease:"sine.inOut",yoyo:true,repeat:${nb * 2 - 1},immediateRender:false},${d0});`);
      stageJS.push(`tl.fromTo("#${id}-t",{rotation:0},{rotation:${r3(0.5 * fdir)},duration:0.17,ease:"sine.inOut",yoyo:true,repeat:${Math.max(1, Math.floor((d1 - d0) / 0.17) - 1) | 1},immediateRender:false},${d0});`);
      if (drv.arcs !== false) for (let ts = d0 + 0.15, k = 0; ts < d1 - 0.5; ts += drv.arcEvery ?? 0.85, k++) {
        const aid = nid(`${pid}-arc`), up = 0.08 + 0.12 * rnd();
        const x0 = rect.x + rect.w * (fdir > 0 ? 0.02 : 0.98), x1 = rect.x + rect.w * (fdir > 0 ? 0.98 : 0.02);
        const y0 = rect.y + rect.h * (0.62 + 0.2 * rnd()), y1 = rect.y + rect.h * (0.45 + 0.2 * rnd());
        const d = `M${r3(x0)} ${r3(y0)} Q${r3((x0 + x1) / 2)} ${r3(rect.y - rect.h * up)} ${r3(x1)} ${r3(y1)}`;
        drvArcs += `<svg class="ov full" id="${aid}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path d="${d}" stroke="#0b0b0b" stroke-width="13" fill="none" stroke-linecap="round" pathLength="1" stroke-dasharray="0.35 1" stroke-dashoffset="0.35" opacity="0.55"/><path d="${d}" stroke="${C.yellow}" stroke-width="7" fill="none" stroke-linecap="round" pathLength="1" stroke-dasharray="0.35 1" stroke-dashoffset="0.35"/></svg>`;
        stageJS.push(`tl.set("#${aid}",{opacity:1},${r3(ts)});tl.fromTo("#${aid} path",{strokeDashoffset:0.35},{strokeDashoffset:-1,duration:0.42,ease:"power1.in"},${r3(ts)});tl.set("#${aid}",{opacity:0},${r3(ts + 0.43)});`);
      }
      cueA(drv.sfx, "whoosh", d0);
      if (LIB.engine?.length && drv.engine !== false) cue("engine", d0 + 0.05);
      const r0 = containRect(h.src, left, top, box[0], box[1]); rect.x = r0.x; rect.y = r0.y; rect.w = r0.w; rect.h = r0.h; // restore
    }
    const isCard = !!h.card, clip = isCard || h.clip;
    // layers: hero (enter/exit) > push (micro-push, squat, bob) > tilt (3D tilt, pitch) > frame (card print, clip) > camera > picture
    inner.push(`${whipF}<div class="hero" id="${id}" style="left:${left}px;top:${top}px;width:${box[0]}px;height:${box[1]}px${whipF ? `;filter:url(#${id}-wf)` : ""}"><div class="push" id="${id}-p"><div class="tiltw" id="${id}-t"><div class="frame${isCard ? " card" : ""}${clip ? " clip" : ""}" id="${id}-f"${isCard ? " data-layout-allow-occlusion" : ""}><div class="camw" id="${id}-c"><img id="${id}-img" src="${esc(h.src)}" alt=""${isCard ? " data-layout-allow-occlusion" : ""}/>${extra}</div></div></div></div></div>${drvArcs}`);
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
      // drop/rise start on screen: their visibility is a separate set, so the waiting element is never seen early
      drop: `tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}",{y:-700},{y:0,duration:0.34,ease:"back.out(1.5)"},${T});`,
      rise: `tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}",{y:700},{y:0,duration:0.3,ease:"power3.out"},${T});`,
      cut: `tl.set("#${id}",{opacity:1},${T});`,
    };
    stageJS.push(E[enter] || E.pop);
    const land = r3(T + enterDur * 0.85);
    // --- camera over the picture: keyframes [{at, fx, fy, z, dur, ease}]; (fx,fy) of the picture is brought to the box centre at zoom z
    if (h.cam) {
      const camState = (k) => { const z = k.z ?? 1, px = ox + (k.fx ?? 0.5) * rect.w, py = oy + (k.fy ?? 0.5) * rect.h;
        return { x: r3(box[0] / 2 + (k.dx ?? 0) - z * px), y: r3(box[1] / 2 + (k.dy ?? 0) - z * py), scale: z }; };
      let prev = camState(h.cam[0]);
      stageJS.push(`tl.set("#${id}-c",{...${JSON.stringify(prev)},transformOrigin:"0 0"},${T});`);
      const hg = heroGeo[heroGeo.length - 1]; hg.cams = [{ t: T, st: prev }]; hg.left = left; hg.top = top;
      h.cam.slice(1).forEach((k) => {
        const tk = r3(k.at !== undefined ? at(k.at) : T), st = camState(k), dur = k.dur ?? 0.6;
        stageJS.push(`tl.fromTo("#${id}-c",${JSON.stringify(prev)},{...${JSON.stringify(st)},duration:${dur},ease:"${k.ease || "power2.inOut"}",immediateRender:false},${tk});`);
        hg.cams.push({ t: tk + dur, st });
        if (k.sfx) cue(k.sfx, tk, false, true);
        prev = st;
      });
    }
    // --- 3D tilt of the print while the photo slides the other way inside it (parallax)
    if (h.tilt) {
      const tt = h.tilt === true ? {} : h.tilt, a = tt.ry ?? 9, bx = tt.rx ?? 4, pan = tt.pan ?? 28, d = r3(Math.max(0.4, until - T));
      stageJS.push(`tl.fromTo("#${id}-t",{rotationY:${-a},rotationX:${bx},transformPerspective:1100},{rotationY:${a},rotationX:${-bx},duration:${d},ease:"sine.inOut"},${T});`);
      if (!h.idle) stageJS.push(`tl.fromTo("#${id}-img",{x:${pan},scale:1.08},{x:${-pan},scale:1.08,duration:${d},ease:"sine.inOut"},${T});`);
    }
    // --- leaving within the page: the car drives off, whips out, punches through, flies up, fades
    if (h.exit) {
      const ex = typeof h.exit === "string" ? { type: h.exit } : h.exit, te = r3(ex.at ? at(ex.at) : until - 0.32);
      const xd = (ex.dir ?? 1) * 1350;
      const X = {
        driveOff: `tl.fromTo("#${id}",{x:0,scaleX:1,filter:"blur(0px)"},{x:${xd},scaleX:1.25,filter:"blur(18px)",duration:0.34,ease:"power3.in",immediateRender:false},${te});`,
        whipOut: `tl.fromTo("#${id}",{x:0},{x:${xd},duration:0.24,ease:"power3.in",immediateRender:false},${te});` + (whipF ? `tl.fromTo("#${id}-wb",{attr:{stdDeviation:"0 0"}},{attr:{stdDeviation:"60 0"},duration:0.24,ease:"power3.in",immediateRender:false},${te});` : ""),
        zoomOut: `tl.fromTo("#${id}",{scale:1,opacity:1,filter:"blur(0px)"},{scale:2.2,opacity:0,filter:"blur(14px)",duration:0.26,ease:"power3.in",immediateRender:false},${te});`,
        up: `tl.fromTo("#${id}",{y:0},{y:-1100,duration:0.3,ease:"power3.in",immediateRender:false},${te});`,
        fade: `tl.fromTo("#${id}",{opacity:1},{opacity:0,duration:0.2,ease:"power1.in",immediateRender:false},${te});`,
      };
      stageJS.push(X[ex.type] || X.fade);
      if (ex.type === "driveOff") for (let k = 0; k < 6; k++) {
        const did = nid(`${pid}-xo`), rr = Math.round(40 + 45 * rnd()), rc = camRectAt(te);
        const dx = rc.x + rc.w * (xd > 0 ? 0.1 + 0.25 * rnd() : 0.65 + 0.25 * rnd()), dy = rc.y + rc.h * (0.86 + 0.08 * rnd());
        inner.push(`<i class="dust" id="${did}" style="left:${Math.round(dx - rr)}px;top:${Math.round(dy - rr)}px;width:${2 * rr}px;height:${2 * rr}px"></i>`);
        stageJS.push(`tl.fromTo("#${did}",{opacity:0.8,scale:0.4,x:0},{opacity:0,scale:${r3(1.5 + rnd())},x:${Math.round(-Math.sign(xd) * (80 + 120 * rnd()))},duration:0.8,ease:"power2.out"},${r3(te + 0.03 * k)});`);
      }
      cueA(ex.sfx, "whoosh", te);
    }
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
      cueA(h.sweepSfx, "swish", ts);
    }
    // --- engine idle: a fine tremble of the whole car (after it has arrived)
    if (h.idle) {
      const s0 = r3(h.idle.at ? at(h.idle.at) : (enter === "cut" ? T : T + enterDur + 0.1)), n = Math.max(2, Math.floor((until - s0) / 0.05));
      const kf = Array.from({ length: n }, () => ({ x: r3((rnd() - 0.5) * 2.4), y: r3((rnd() - 0.5) * 2.4), duration: 0.05, ease: "none" }));
      kf.push({ x: 0, y: 0, duration: 0.05, ease: "none" });
      stageJS.push(`tl.to("#${id}-img",{keyframes:${JSON.stringify(kf)}},${s0});`);
      if (h.idleSfx !== false) cue("engine", s0);
    }
    // micro-push keeps every still alive (2.5-4 %), never on logos
    if (fit !== "logo" && h.push !== false && !h.cam)
      stageJS.push(`tl.fromTo("#${id}-p",{scale:1},{scale:${h.push ?? 1.035},duration:${r3(Math.max(0.3, until - h.t))},ease:"sine.inOut"},${T});`);
    if (h.pan && !h.cam) stageJS.push(`tl.fromTo("#${id}-p",{x:${-h.pan}},{x:${h.pan},duration:${r3(Math.max(0.3, until - h.t))},ease:"sine.inOut"},${T});`);
    if (heroes[hi + 1] && !heroes[hi + 1].keep) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(heroes[hi + 1].t)});`);
    const kind = { pop: "pop", popin: "pop", zoom: "whoosh", zoomBlur: "whoosh", slideR: "whoosh", slideL: "whoosh", drive: "whoosh", driveR: "whoosh", whip: "whoosh", whipR: "whoosh", drop: "whoosh", rise: "whoosh" }[enter];
    cueA(h.sfx, kind, h.t);
    if (moving && h.shake) shake(`#${pid}-cam`, land, 0.22, 10, 0.6);
    if (hi === 0 || !h.keep) prevHeroSrc = h.src;
  });
  if (!heroes.length) prevHeroSrc = null;

  // ---------- secondary logo above the hero (brand intro)
  if (p.logo) {
    const id = `${pid}-logo`;
    inner.push(`<div class="hero" id="${id}" style="left:${540 - 170}px;top:${p.logo.top ?? 170}px;width:340px;height:240px"><img src="${esc(p.logo.src)}" alt=""/></div>`);
    const T = r3(at(p.logo.at, t0));
    stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}",{y:-520,rotation:-8},{y:0,rotation:0,duration:0.36,ease:"back.out(1.6)"},${T});`);
    if (p.logo.until) { const U = r3(at(p.logo.until)); stageJS.push(`tl.to("#${id}",{y:-420,opacity:0,duration:0.16,ease:"power3.in"},${r3(U - 0.16)});`); }
    cueA(p.logo.sfx, "whoosh", T);
  }

  // ---------- page diagram (drawn before the add-items so they layer on top of it)
  if (p.diagram) {
    const D = buildDiagram(p.diagram, `${pid}-dg`, r3(t0 + 0.02), t0, t1);
    inner.push(D.html); stageJS.push(...D.js); cueA(p.diagram.sfx, "pop", t0);
  }
  // ---------- add items
  for (const it of p.add || []) {
    if (it.hero) continue;
    const T = r3(at(it.at, t0));
    if (it.line) {
      if (it.line.replace) lineEls.splice(0).forEach((le) => stageJS.push(`tl.set("#${le.id}-w",{opacity:0},${T});`)), (y = TOP);
      addLine(it.line, T, lineEls.length + 10 * (inner.length + 1));
    } else if (it.part) {
      // a part/accessory flying onto the hero (engine upgrades, icons): x,y = centre on canvas
      const id = nid(`${pid}-pt`); const pw = it.part.w ?? 300, ph = it.part.h ?? pw;
      if (it.part.img) { const [px, py] = ptOn(heroAt(T).rect, it.part.img[0], it.part.img[1]); it.part.x = px; it.part.y = py; } // pinned to the picture (a sign on the roof)
      inner.push(`<div class="part" id="${id}" style="left:${Math.round((it.part.x ?? 540) - pw / 2)}px;top:${Math.round((it.part.y ?? 690) - ph / 2)}px;width:${pw}px;height:${ph}px"><img src="${esc(it.part.src)}" alt=""/></div>`);
      const d = it.part.from || "top";
      const from = { top: "y:-900", bottom: "y:900", left: "x:-900", right: "x:900", pop: "scale:0.2" }[d] || "y:-900";
      const rotEnd = it.part.rot ?? 0;
      // starts invisible: a fromTo renders its start state before its time, and a "pop" start is on screen
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,${from},rotation:${d === "pop" ? rotEnd : rotEnd - 12}},{opacity:1,x:0,y:0,scale:1,rotation:${rotEnd},duration:0.32,ease:"back.out(1.4)"},${T});`);
      if (it.part.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(it.part.until))});`);
      if (it.part.suck) {
        const ts = r3(at(it.part.suck)), [qx, qy] = it.part.to || [540, 700];
        stageJS.push(`tl.fromTo("#${id}",{x:0,y:0,scale:1,opacity:1},{x:${Math.round(qx - (it.part.x ?? 540))},y:${Math.round(qy - (it.part.y ?? 690))},scale:0.08,opacity:0,rotation:${rotEnd + 40},duration:0.36,ease:"power3.in",immediateRender:false},${r3(ts + (it.part.delay ?? 0))});`);
      }
      cueA(it.sfx, (d === "pop" ? "pop" : "whoosh"), T);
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
      cueA(it.sfx, "click", T);
    } else if (it.arrow) {
      // pointer line from (x1,y1) to (x2,y2) with head, optional label at the tail; to:[fx,fy] pins the head to the hero picture
      const id = nid(`${pid}-ar`); const a = { ...it.arrow }; const col = C[a.color || "blue"];
      if (a.to) { [a.x2, a.y2] = ptOn(heroAt(T).rect, a.to[0], a.to[1]); }
      const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), hl = 34;
      const hx1 = a.x2 - hl * Math.cos(ang - 0.5), hy1 = a.y2 - hl * Math.sin(ang - 0.5), hx2 = a.x2 - hl * Math.cos(ang + 0.5), hy2 = a.y2 - hl * Math.sin(ang + 0.5);
      inner.push(`<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-p" d="M${a.x1} ${a.y1} L${a.x2} ${a.y2}" stroke="${col}" stroke-width="10" stroke-linecap="round" fill="none" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><path id="${id}-h" d="M${hx1} ${hy1} L${a.x2} ${a.y2} L${hx2} ${hy2}" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0"/></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-p",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.25,ease:"power2.out"},${T});tl.set("#${id}-h",{opacity:1},${r3(T + 0.22)});`);
      if (a.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(a.until))});`);
      if (a.label) { const lid = nid(`${pid}-al`); inner.push(`<div class="lab" id="${lid}" style="left:${a.x1 - 200}px;top:${a.y1 - 70}px;width:400px">${textSpan(lid + "t", esc(a.label.toUpperCase()), col, 40)}</div>`); stageJS.push(`tl.fromTo("#${lid}",{opacity:0},{opacity:1,duration:0.12},${r3(T + 0.1)});`); }
      cueA(it.sfx, "click", T);
    } else if (it.bar) {
      // progress bar under the hero (0-60 times, durations): fills over `dur`
      const id = nid(`${pid}-bar`); const b = it.bar; const by = b.y ?? HERO.bottom - 6;
      inner.push(`<div class="bar" id="${id}" style="top:${by}px;left:${540 - (b.w ?? 860) / 2}px;width:${b.w ?? 860}px"><div class="fill" id="${id}-f" style="background:${C[b.color || "green"]}"></div></div>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-f",{scaleX:0},{scaleX:1,duration:${b.dur ?? 1.2},ease:"${b.ease || "power1.in"}"},${T});`);
      cueA(it.sfx, "whoosh", T);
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
      cueA(it.sfx, "pop", T);
    } else if (it.tag) {
      // small label at a canvas point (x,y) or pinned to the hero picture (img:[fx,fy]); pops in
      const id = nid(`${pid}-tg`); const g = it.tag; const col = C[g.color || "red"] || g.color;
      let [x, y2] = g.img ? ptOn(heroAt(T).rect, g.img[0], g.img[1]) : [g.x ?? 540, g.y ?? 690];
      x += g.dx ?? 0; y2 += g.dy ?? 0;
      const fs = fitSize(g.text, g.size ?? 46);
      // tags are meant to sit on top of pictures: mark the layering as intentional for the layout audit
      inner.push(`<div class="lab" id="${id}" data-layout-allow-occlusion style="left:${Math.round(x - 300)}px;top:${Math.round(y2 - fs * 0.6)}px;width:600px">${textSpan(id + "t", esc(g.text.toUpperCase()), col, fs)}</div>`);
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,scale:0.3,rotation:${g.rot ?? 0}},{opacity:1,scale:1,rotation:${g.rot ?? 0},duration:0.22,ease:"back.out(2.4)"},${T});`);
      if (g.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(g.until))});`);
      cueA(it.sfx, "pop", T);
    } else if (it.strike) {
      // red hand-drawn strike-through over a headline line of this page (line index in order of creation)
      const id = nid(`${pid}-st`); const s = it.strike; const ln = pageLines[s.line ?? pageLines.length - 1];
      const half = Math.min(500, (ln.n * CHARW * ln.fs) / 2 + 24), yy = ln.top + ln.fs * 0.5;
      inner.push(`<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-p" d="M${540 - half} ${yy + 10} L${540 + half} ${yy - 12}" stroke="${C[s.color || "red"]}" stroke-width="${Math.round(ln.fs * 0.16)}" stroke-linecap="round" fill="none" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-p",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.24,ease:"power2.out"},${T});`);
      cueA(it.sfx, "swish", T);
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
      cueA(it.sfx, "whoosh", T);
    } else if (it.subscribe) {
      // call to action: a sticker button pops in, a cartoon hand slides in and taps it, the button flips to "done"
      const c = it.subscribe; const id = nid(`${pid}-cta`); const bx = c.x ?? 540, by = c.y ?? 870;
      const txt = esc((c.text || "Abonnieren").toUpperCase()), done = esc((c.done || "Abonniert").toUpperCase());
      const fsz = Math.min(76, Math.floor(470 / Math.max(1, [...(c.text || "Abonnieren")].length * CHARW)));
      const bell = `<svg viewBox="0 0 60 60" width="62" height="62"><g id="${id}-bell" style="transform-origin:30px 8px"><path d="M30 6c-11 0-17 9-17 19v10l-6 8h46l-6-8V25C47 15 41 6 30 6z" fill="#fff" stroke="#0b0b0b" stroke-width="5" stroke-linejoin="round"/><circle cx="30" cy="50" r="6" fill="#fff" stroke="#0b0b0b" stroke-width="5"/></g></svg>`;
      inner.push(`<div class="cta" id="${id}" style="left:${bx - 330}px;top:${by - 75}px"><div class="cta-b" id="${id}-b"><div class="cta-on" id="${id}-on">${bell}<span class="t" style="font-size:${fsz}px;color:#fff;-webkit-text-stroke:${Math.round(fsz * 0.14)}px #0b0b0b">${txt}</span></div><div class="cta-off" id="${id}-off"><span class="t" style="font-size:${fsz}px;color:#fff;-webkit-text-stroke:${Math.round(fsz * 0.14)}px #0b0b0b">${done}</span></div></div>` +
        `<svg class="cta-hand" id="${id}-h" viewBox="0 0 120 150" width="150" height="188"><path d="M40 10c0-8 14-8 14 0v52c3-6 14-6 15 2 3-6 14-5 15 3 4-5 14-3 14 6v34c0 22-12 36-34 36s-34-10-42-26L8 92c-4-8 6-15 13-8l19 20V10z" fill="#fff" stroke="#0b0b0b" stroke-width="7" stroke-linejoin="round"/><path d="M54 64v22M69 66v20M84 69v18" stroke="#0b0b0b" stroke-width="5" stroke-linecap="round"/></svg></div>`);
      const tc = r3(at(c.click, T + 1.0));
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,scale:0.3},{opacity:1,scale:1,duration:0.28,ease:"back.out(2)"},${T});`);
      stageJS.push(`tl.fromTo("#${id}-h",{x:420,y:260,opacity:1},{x:0,y:0,duration:0.38,ease:"power3.out"},${r3(Math.max(T + 0.2, tc - 0.42))});`);
      stageJS.push(`tl.fromTo("#${id}-b",{scale:1},{scale:0.9,duration:0.07,ease:"power2.in",immediateRender:false},${tc});tl.fromTo("#${id}-b",{scale:0.9},{scale:1,duration:0.25,ease:"back.out(3)",immediateRender:false},${r3(tc + 0.07)});`);
      stageJS.push(`tl.fromTo("#${id}-h",{scale:1},{scale:0.88,duration:0.07,yoyo:true,repeat:1,ease:"power1.inOut",immediateRender:false},${tc});`);
      stageJS.push(`tl.set("#${id}-on",{opacity:0},${r3(tc + 0.05)});tl.set("#${id}-off",{opacity:1},${r3(tc + 0.05)});`);
      stageJS.push(`tl.fromTo("#${id}-h",{x:0,y:0,opacity:1},{x:360,y:300,opacity:0,duration:0.35,ease:"power2.in",immediateRender:false},${r3(tc + 0.5)});`);
      stageJS.push(`tl.fromTo("#${id}-bell",{rotation:0},{keyframes:[{rotation:-22,duration:0.08},{rotation:18,duration:0.08},{rotation:-12,duration:0.08},{rotation:0,duration:0.1}]},${r3(T + 0.3)});`);
      if (c.until) stageJS.push(`tl.to("#${id}",{opacity:0,scale:0.6,duration:0.15,ease:"power2.in"},${r3(at(c.until) - 0.15)});`);
      cueA(it.sfx, "pop", T); cue("click", tc, true, true); // the click on the button always sounds
    } else if (it.bubble) {
      // speech / thought bubble with dark text (comments, what people think)
      const b = it.bubble; const id = nid(`${pid}-bb`); const bw = b.w ?? 640, bh = b.h ?? 170;
      const bx = (b.x ?? 540) - bw / 2, by = (b.y ?? 400) - bh / 2; const tail = b.tail ?? "left";
      const fsz = Math.min(b.size ?? 64, Math.floor((bw - 70) / Math.max(1, [...b.text].length * CHARW)));
      const tx = tail === "left" ? bw * 0.22 : bw * 0.78, tdx = tail === "left" ? -30 : 30;
      const path = `M28 6 H${bw - 28} Q${bw - 6} 6 ${bw - 6} 28 V${bh - 34} Q${bw - 6} ${bh - 12} ${bw - 28} ${bh - 12} H${tx + 26} L${tx + tdx} ${bh + 46} L${tx - 10} ${bh - 12} H28 Q6 ${bh - 12} 6 ${bh - 34} V28 Q6 6 28 6 Z`;
      inner.push(`<div class="bub" id="${id}" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh + 50}px"><svg width="${bw}" height="${bh + 50}" viewBox="0 0 ${bw} ${bh + 50}" style="position:absolute;left:0;top:0;overflow:visible"><path d="${path}" fill="#fff" stroke="#0b0b0b" stroke-width="9" stroke-linejoin="round"/></svg><div class="bub-t" style="height:${bh - 12}px"><span class="t" style="font-size:${fsz}px;color:${C[b.color || "ink"] || b.color};-webkit-text-stroke:0">${esc(b.text.toUpperCase())}</span></div></div>`);
      stageJS.push(`tl.fromTo("#${id}",{opacity:0,scale:0.2,transformOrigin:"${tail === "left" ? "20%" : "80%"} 100%"},{opacity:1,scale:1,duration:0.26,ease:"back.out(2.2)"},${T});`);
      if (b.until) stageJS.push(`tl.set("#${id}",{opacity:0},${r3(at(b.until))});`);
      cueA(it.sfx, "pop", T);
    } else if (it.point) {
      // the narrator points something out: a hand-drawn arrow from his head to the target, and he leans toward it
      const pt = it.point, id = nid(`${pid}-pn`);
      const [tx, ty] = pt.img ? ptOn(heroAt(T).rect, pt.img[0], pt.img[1]) : [pt.x ?? 540, pt.y ?? 690];
      const v = shotAt(T, shots), hb = narr.head || (narr.type === "image" ? [325, 175] : [296, 250]);
      const [hx, hy] = narPoint(v, hb[0], hb[1]);
      const ang = Math.atan2(ty - hy, tx - hx), r0 = 120 * v.s, sx = hx + r0 * Math.cos(ang), sy = hy + r0 * Math.sin(ang);
      const ex = tx - 26 * Math.cos(ang), ey = ty - 26 * Math.sin(ang);
      const mx = (sx + ex) / 2, my = (sy + ey) / 2, nx = -(ey - sy), ny = ex - sx, nl = Math.hypot(nx, ny) || 1, bend = (pt.bend ?? 0.22) * Math.hypot(ex - sx, ey - sy) * (tx > hx ? -1 : 1);
      const qx = mx + (nx / nl) * bend, qy = my + (ny / nl) * bend;
      const ha = Math.atan2(ey - qy, ex - qx), hl = 40;
      const head = `M${r3(ex - hl * Math.cos(ha - 0.45))} ${r3(ey - hl * Math.sin(ha - 0.45))} L${r3(ex)} ${r3(ey)} L${r3(ex - hl * Math.cos(ha + 0.45))} ${r3(ey - hl * Math.sin(ha + 0.45))}`;
      const d = `M${r3(sx)} ${r3(sy)} Q${r3(qx)} ${r3(qy)} ${r3(ex)} ${r3(ey)}`, col = C[pt.color || "yellow"] || pt.color;
      inner.push(`<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path class="pk" d="${d}" stroke="#0b0b0b" stroke-width="20" fill="none" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><path class="pc" d="${d}" stroke="${col}" stroke-width="10" fill="none" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><g id="${id}-h" opacity="0"><path d="${head}" stroke="#0b0b0b" stroke-width="20" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="${head}" stroke="${col}" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`);
      stageJS.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id} .pk, #${id} .pc",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.28,ease:"power2.out"},${T});tl.set("#${id}-h",{opacity:1},${r3(T + 0.26)});`);
      const tu = r3(pt.until ? at(pt.until) : Math.min(t1 - 0.05, T + 1.6));
      stageJS.push(`tl.to("#${id}",{opacity:0,duration:0.15},${r3(tu - 0.15)});`);
      reacts.push({ t: T - 0.05, type: "lean", dir: tx > hx ? 1 : -1, hold: Math.max(0.2, tu - T - 0.3) });
      cueA(it.sfx, "swish", T);
    } else if (it.shake) {
      const k = it.shake === true ? {} : it.shake;
      shake(`#${pid}-cam`, T, k.dur ?? 0.24, k.amp ?? 16, k.rot ?? 1.2);
      if (it.sfx) cue(it.sfx, T, false, true);
    } else if (it.hide) {
      for (const sel of [].concat(it.hide)) stageJS.push(`tl.set("${sel}",{opacity:0},${T});`);
    }
    if (it.shot) shots.push({ t: T, shot: it.shot, cut: it.cut });
    if (it.react) reacts.push({ t: T, type: it.react, dir: it.dir, hold: it.hold });
  }
  // an explicit sound for the page cut (heroes/diagrams already cue their own)
  if (p.sfx) cue(p.sfx, t0, false, true);
  stageJS.push(`tl.set("#${pid}-cam",{x:0,y:0,rotation:0,scale:1,opacity:1},${t0});`);
  // transitions that link one thought to the next: the page leaves (out) and the next one arrives (in)
  if (p.in) {
    const tin = typeof p.in === "string" ? { type: p.in } : p.in, ox2 = tin.x ?? 540, oy2 = tin.y ?? 690;
    const I = {
      iris: `tl.fromTo("#${pid}-cam",{clipPath:"circle(0% at ${ox2}px ${oy2}px)"},{clipPath:"circle(150% at ${ox2}px ${oy2}px)",duration:0.4,ease:"power2.in"},${t0});`,
      zoomIn: `tl.fromTo("#${pid}-cam",{scale:1.4,filter:"blur(12px)"},{scale:1,filter:"blur(0px)",duration:0.26,ease:"power3.out"},${t0});`,
      up: `tl.fromTo("#${pid}-cam",{y:420,opacity:0},{y:0,opacity:1,duration:0.28,ease:"power3.out"},${t0});`,
    };
    stageJS.push(I[tin.type] || "");
    if (tin.type === "iris") cue("whoosh", t0);
  }
  if (p.out) {
    const to = typeof p.out === "string" ? { type: p.out } : p.out, te = r3(t1 - (to.dur ?? 0.2));
    const X = {
      zoom: `tl.fromTo("#${pid}-cam",{scale:1,opacity:1,filter:"blur(0px)"},{scale:1.55,opacity:0,filter:"blur(12px)",duration:${to.dur ?? 0.2},ease:"power3.in",immediateRender:false},${te});`,
      whipL: `tl.fromTo("#${pid}-cam",{x:0,filter:"blur(0px)"},{x:-1150,filter:"blur(16px)",duration:${to.dur ?? 0.2},ease:"power3.in",immediateRender:false},${te});`,
      whipR: `tl.fromTo("#${pid}-cam",{x:0,filter:"blur(0px)"},{x:1150,filter:"blur(16px)",duration:${to.dur ?? 0.2},ease:"power3.in",immediateRender:false},${te});`,
      drop: `tl.fromTo("#${pid}-cam",{y:0},{y:1200,duration:${to.dur ?? 0.22},ease:"power3.in",immediateRender:false},${te});`,
      fade: `tl.fromTo("#${pid}-cam",{opacity:1},{opacity:0,duration:${to.dur ?? 0.2},ease:"power1.in",immediateRender:false},${te});`,
    };
    stageJS.push(X[to.type] || "");
    cueA(to.sfx, "whoosh", te);
  }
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
      cueA(st.sfx, "click", ts);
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
    s += `<text id="${id}-ft" x="540" y="${top - 82}" text-anchor="middle" class="svgt" font-size="48" fill="${C.blue}" stroke="#0b0b0b" stroke-width="8" paint-order="stroke" opacity="0">${d.pct === false ? "" : f + "% "}${esc(d.frontLabel || "FRONT")}</text>`;
    s += `<text id="${id}-rt" x="540" y="${bot + 118}" text-anchor="middle" class="svgt" font-size="48" fill="${C.green}" stroke="#0b0b0b" stroke-width="8" paint-order="stroke" opacity="0">${d.pct === false ? "" : r + "% "}${esc(d.rearLabel || "REAR")}</text></svg>`;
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
      cueA(st.sfx, "click", ts);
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
    const vert = !!d.vertical, gap = d.gap ?? Math.round(gh / 2 + 110);   // vertical: A above, sign in the middle, B below
    const ax = vert ? 540 : Math.max(gw / 2 + 20, 270), bx = vert ? 540 : 1080 - ax; // picture centres
    const ay = vert ? cy - gap : cy, by = vert ? cy + gap : cy;
    const x1 = ax + gw / 2 + 12, x2 = bx - gw / 2 - 12;      // arrow between them (side by side)
    const cell = (cid, g, cx, cyy = cy) => { const rc = containRect(g.src, 0, 0, gw, gh);
      return `<div class="gcell" id="${cid}" style="left:${cx - gw / 2 - 5}px;top:${cyy - gh / 2}px;width:${gw + 10}px"><div class="gimg${g.card ? " card" : ""}" style="width:${gw}px;height:${gh}px"><img src="${esc(g.src)}" alt="" style="width:${Math.round(rc.w)}px;height:${Math.round(rc.h)}px"/></div>${g.label ? textSpan(cid + "l", esc(g.label.toUpperCase()), C[g.color || "yellow"], fitSize(g.label, 44)) : ""}</div>`; };
    html += cell(`${id}-a`, a, ax, ay);
    if (d.sign) html += `<div class="relsign" id="${id}-sg" style="top:${cy - 75}px">${textSpan(`${id}-sgt`, esc(d.sign.toUpperCase()), C[d.color || "yellow"], 150)}</div>`;
    else html += `<svg class="abs full" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path id="${id}-ar" d="M${x1} ${cy} L${x2} ${cy}" stroke="${C[d.color || "green"]}" stroke-width="14" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" opacity="0"/><path id="${id}-ah" d="M${x2 - 30} ${cy - 26} L${x2 + 4} ${cy} L${x2 - 30} ${cy + 26}" stroke="${C[d.color || "green"]}" stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="0"/></svg>`;
    html += cell(`${id}-b`, b, bx, by) + `</div>`;
    const tb = tAt(d.bAt, R3(T + 0.45));
    js.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}-a",{opacity:0,${vert ? "y:-160" : "x:-200"}},{opacity:1,${vert ? "y:0" : "x:0"},duration:0.22,ease:"power3.out"},${T});`);
    if (d.sign) js.push(`tl.fromTo("#${id}-sg",{opacity:0,scale:2.2,rotation:-10},{opacity:1,scale:1,rotation:0,duration:0.22,ease:"power4.out"},${R3(tb - 0.12)});`);
    else js.push(`tl.set("#${id}-ar",{opacity:1},${R3(tb - 0.2)});tl.fromTo("#${id}-ar",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.2},${R3(tb - 0.2)});tl.set("#${id}-ah",{opacity:1},${tb});`);
    js.push(`tl.fromTo("#${id}-b",{opacity:0,${vert ? "y:160" : "x:200"}},{opacity:1,${vert ? "y:0" : "x:0"},duration:0.22,ease:"power3.out"},${tb});`);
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
  if (d.type === "chassis") {
    // "x-ray" chassis (oblique view): ladder frame, 4 wheels, engine + gearbox up front; steps light the driveline:
    // fwd (front axle), awd (shaft to the rear + all four wheels + rotating arrows), spin (wheels turn fast). Badges swap on top.
    const sc = d.scale ?? 1.2, L = [520 * sc, -20 * sc], V = [100 * sc, -200 * sc];
    const O = [540 - (0.5 * L[0] + 0.5 * V[0]), cy - (0.5 * L[1] + 0.5 * V[1]) + 60 * sc]; // chassis centre lands on (540, cy)
    const P = (u, v, w = 0) => [r3(O[0] + u * L[0] + v * V[0]), r3(O[1] + u * L[1] + v * V[1] - w * sc)];
    const poly = (pts) => pts.map((q) => q.join(",")).join(" ");
    const box3 = (u0, u1, v0, v1, w0, w1, top, side, front, gid) => {
      const tpf = poly([P(u0, v0, w1), P(u1, v0, w1), P(u1, v1, w1), P(u0, v1, w1)]);
      const sd = poly([P(u0, v0, w0), P(u1, v0, w0), P(u1, v0, w1), P(u0, v0, w1)]);
      const fr = poly([P(u1, v0, w0), P(u1, v1, w0), P(u1, v1, w1), P(u1, v0, w1)]);
      return `<g id="${gid}"><polygon points="${sd}" fill="${side}" stroke="#0b0b0b" stroke-width="7" stroke-linejoin="round"/><polygon points="${fr}" fill="${front}" stroke="#0b0b0b" stroke-width="7" stroke-linejoin="round"/><polygon points="${tpf}" fill="${top}" stroke="#0b0b0b" stroke-width="7" stroke-linejoin="round"/></g>`;
    };
    const bar = (a, b, wdt, col, extra = "") => `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#0b0b0b" stroke-width="${wdt + 9}" stroke-linecap="round"/><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-width="${wdt}" stroke-linecap="round" ${extra}/>`;
    const glow = (a, b, gid) => `<g id="${gid}" opacity="0"><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#0b0b0b" stroke-width="24" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${C.orange}" stroke-width="14" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/></g>`;
    const WH = [[0.06, -0.1], [0.94, -0.1], [0.06, 1.1], [0.94, 1.1]]; // rear-near, front-near, rear-far, front-far
    const wheel = (k) => {
      const [u, v] = WH[k], [x, y] = P(u, v, 62), off = v < 0 ? [8 * sc, -14 * sc] : [-8 * sc, 14 * sc];
      const spokes = [0, 72, 144, 216, 288].map((a) => `<line x1="${x}" y1="${y}" x2="${r3(x + 30 * sc * Math.cos((a * Math.PI) / 180))}" y2="${r3(y + 30 * sc * Math.sin((a * Math.PI) / 180))}" stroke="#4a4a4a" stroke-width="6" stroke-linecap="round"/>`).join("");
      return `<g id="${id}-wh${k}"><circle cx="${r3(x + off[0])}" cy="${r3(y + off[1])}" r="${r3(62 * sc)}" fill="#262626" stroke="#0b0b0b" stroke-width="8"/><circle cx="${x}" cy="${y}" r="${r3(62 * sc)}" fill="#3b3b3b" stroke="#0b0b0b" stroke-width="8"/><circle id="${id}-rim${k}" cx="${x}" cy="${y}" r="${r3(37 * sc)}" fill="#b3b3b3" stroke="#0b0b0b" stroke-width="6"/><g id="${id}-sp${k}">${spokes}</g><circle cx="${x}" cy="${y}" r="${r3(9 * sc)}" fill="#2b2b2b"/></g>`;
    };
    const ring = (k) => { const [u, v] = WH[k], [x, y] = P(u, v, 62);
      return `<g id="${id}-rg${k}" opacity="0"><circle cx="${x}" cy="${y}" r="${r3(86 * sc)}" fill="none" stroke="#0b0b0b" stroke-width="15" pathLength="100" stroke-dasharray="30 20" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="${r3(86 * sc)}" fill="none" stroke="${C.yellow}" stroke-width="8" pathLength="100" stroke-dasharray="30 20" stroke-linecap="round"/></g>`; };
    let sv = `<svg class="ov full" id="${id}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    sv += wheel(2) + wheel(3);
    sv += bar(P(-0.03, 0.86, 52), P(1.03, 0.86, 52), 18, "#5a5a5a") + bar(P(-0.03, 0.14, 52), P(1.03, 0.14, 52), 18, "#5a5a5a");
    for (const u of [0.2, 0.4, 0.6, 0.8]) sv += bar(P(u, 0.14, 52), P(u, 0.86, 52), 10, "#6a6a6a");
    sv += bar(P(0.06, -0.1, 62), P(0.06, 1.1, 62), 11, "#8a8a8a") + bar(P(0.94, -0.1, 62), P(0.94, 1.1, 62), 11, "#8a8a8a");
    sv += glow(P(0.06, -0.1, 62), P(0.06, 1.1, 62), `${id}-ra`) + glow(P(0.94, -0.1, 62), P(0.94, 1.1, 62), `${id}-fa`);
    sv += glow(P(0.58, 0.5, 72), P(0.1, 0.5, 64), `${id}-ds`);
    sv += box3(0.0, 0.12, 0.38, 0.62, 40, 88, "#9a9a9a", "#7a7a7a", "#6a6a6a", `${id}-rd`);
    sv += box3(0.58, 0.72, 0.34, 0.66, 50, 118, "#707070", "#4f4f4f", "#3c3c3c", `${id}-gb`);
    let cyl = ""; for (const v of [0.31, 0.44, 0.57, 0.7]) { const [x, y] = P(0.86, v, 152); cyl += `<ellipse cx="${x}" cy="${y}" rx="${r3(17 * sc)}" ry="${r3(11 * sc)}" fill="#2f9e43" stroke="#0b0b0b" stroke-width="5"/>`; }
    sv += `<g id="${id}-en">${box3(0.72, 1.0, 0.22, 0.78, 55, 150, "#63d873", "#2f9e43", "#257f36", `${id}-enb`)}${cyl}</g>`;
    sv += wheel(0) + wheel(1);
    for (let k = 0; k < 4; k++) sv += ring(k);
    sv += `<g id="${id}-scan" opacity="0"><rect x="-30" y="${cy - 420}" width="26" height="840" fill="#ffffff" opacity="0.85"/></g>`;
    sv += `</svg>`;
    // badges (swap on every step that names one)
    let badges = "";
    (d.steps || []).forEach((st, k) => { if (!st.badge) return;
      const col = C[st.color || "yellow"] || st.color, dark = ["yellow", "white", "green", "orange"].includes(st.color || "yellow");
      const fsz = Math.min(64, Math.floor(420 / Math.max(1, [...st.badge].length * CHARW)));
      badges += `<div class="badge" id="${id}-bg${k}" style="top:${cy - 400}px"><span class="t" style="font-size:${fsz}px;color:${dark ? "#0b0b0b" : "#fff"};-webkit-text-stroke:0;text-shadow:none;background:${col}">${esc(st.badge.toUpperCase())}</span></div>`; });
    const html = sv + badges;
    // entrance: an x-ray scan wipes the chassis in from the left
    js.push(`tl.set("#${id}",{opacity:1},${T});tl.fromTo("#${id}",{clipPath:"inset(0% 100% 0% 0%)"},{clipPath:"inset(0% 0% 0% 0%)",duration:0.45,ease:"power2.inOut"},${T});`);
    js.push(`tl.set("#${id}-scan",{opacity:1},${T});tl.fromTo("#${id}-scan",{x:0},{x:${W + 40},duration:0.45,ease:"power2.inOut"},${T});tl.set("#${id}-scan",{opacity:0},${R3(T + 0.46)});`);
    const pre = d.pre || ["engine", "gearbox"];
    if (!pre.includes("engine")) js.push(`tl.set("#${id}-en",{opacity:0},${T});`);
    if (!pre.includes("gearbox")) js.push(`tl.set("#${id}-gb",{opacity:0},${T});`);
    let lastBadge = null;
    (d.steps || []).forEach((st, k) => {
      const ts = tAt(st.at, T);
      if (st.badge) {
        if (lastBadge !== null) js.push(`tl.to("#${id}-bg${lastBadge}",{opacity:0,scale:0.6,duration:0.12},${ts});`);
        js.push(`tl.fromTo("#${id}-bg${k}",{opacity:0,scale:0.3,rotation:-6},{opacity:1,scale:1,rotation:0,duration:0.24,ease:"back.out(2.2)"},${ts});`);
        lastBadge = k; cue("pop", ts);
      }
      if (st.hideBadge && lastBadge !== null) { js.push(`tl.to("#${id}-bg${lastBadge}",{opacity:0,scale:0.6,duration:0.14},${ts});`); lastBadge = null; }
      const light = (g, t) => js.push(`tl.set("#${g}",{opacity:1},${t});tl.fromTo("#${g} line",{strokeDashoffset:1},{strokeDashoffset:0,duration:0.3,ease:"power2.out"},${t});`);
      const rim = (k2, t) => js.push(`tl.to("#${id}-rim${k2}",{attr:{fill:"${C.orange}"},duration:0.15},${t});`);
      if (st.do === "engine") { js.push(`tl.fromTo("#${id}-en",{opacity:1,y:-650},{y:0,duration:0.42,ease:"back.out(1.4)"},${ts});`); cue("whoosh", ts); }
      if (st.do === "gearbox") { js.push(`tl.fromTo("#${id}-gb",{opacity:1,y:-600},{y:0,duration:0.36,ease:"back.out(1.4)"},${ts});`); cue("whoosh", ts); }
      if (st.do === "fwd" || st.do === "awd") { light(`${id}-fa`, ts); rim(1, R3(ts + 0.2)); rim(3, R3(ts + 0.2)); }
      if (st.do === "awd") {
        light(`${id}-ds`, R3(ts + 0.12)); light(`${id}-ra`, R3(ts + 0.42));
        js.push(`tl.to("#${id}-rd polygon",{attr:{fill:"${C.orange}"},duration:0.15},${R3(ts + 0.4)});`);
        rim(0, R3(ts + 0.55)); rim(2, R3(ts + 0.55));
        for (let q = 0; q < 4; q++) {
          const [x, y] = P(WH[q][0], WH[q][1], 62);
          js.push(`tl.fromTo("#${id}-rg${q}",{opacity:0,scale:0.4,svgOrigin:"${x} ${y}"},{opacity:1,scale:1,duration:0.22,ease:"back.out(2)"},${R3(ts + 0.6 + 0.05 * q)});`);
          js.push(`tl.fromTo("#${id}-rg${q}",{rotation:0,svgOrigin:"${x} ${y}"},{rotation:${R3(220 * Math.max(0.5, t1 - ts))},duration:${R3(Math.max(0.5, t1 - ts - 0.6))},ease:"none",immediateRender:false},${R3(ts + 0.6)});`);
        }
        cue("swish", R3(ts + 0.12));
      }
      if (st.do === "spin" || st.do === "awd") for (let q = 0; q < 4; q++) {
        const [x, y] = P(WH[q][0], WH[q][1], 62), t0s = st.do === "awd" ? R3(ts + 0.6) : ts;
        const from = st.do === "spin" && d._awdAt !== undefined ? R3(300 * Math.max(0, t0s - d._awdAt)) : 0;
        const spinStep = (d.steps || []).find((x) => x.do === "spin"), spinT = st.do === "awd" && spinStep ? tAt(spinStep.at, t1) : t1;
        const dd = R3(Math.max(0.3, Math.min(t1, spinT) - t0s));
        js.push(`tl.fromTo("#${id}-sp${q}",{rotation:${from},svgOrigin:"${x} ${y}"},{rotation:${R3(from + (st.do === "spin" ? 900 : 300) * dd)},duration:${dd},ease:"${st.do === "spin" ? "power1.in" : "none"}",immediateRender:false},${t0s});`);
      }
      if (st.do === "awd") d._awdAt = R3(ts + 0.6);
    });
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
if ((edit.captions ?? "off") === "off") capGroups.length = 0; // "all" = every spoken word as the red one-word caption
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
if (!shots.length || shots[0].t > 0.01) shots.unshift({ t: 0, shot: "intro" });
const narJS = [];
let prevShot = null;
shots.sort((a, b) => a.t - b.t).forEach((s) => {
  const v = SHOT[s.shot] || SHOT.wide, st = { x: v.x, y: v.y, scale: v.s, rotation: v.r };
  const cutIt = !prevShot || s.cut || s.shot === "close" || prevShot.name === "intro" || prevShot.name === "close" || edit.narratorCuts;
  if (cutIt) narJS.push(`tl.set("#nar-cam",${JSON.stringify(st)},${r3(s.t)});`);
  else if (prevShot.name !== s.shot) narJS.push(`tl.fromTo("#nar-cam",${JSON.stringify(prevShot.st)},{...${JSON.stringify(st)},duration:0.34,ease:"power3.inOut",immediateRender:false},${r3(s.t)});`);
  if (s.shot === "close" && narr.type !== "none") cue("whoosh", s.t); // a punch-in is a camera move: it sounds
  prevShot = { name: s.shot, st };
});
// reactions: hop (surprise), lean toward something, shake (no), nod (yes)
narJS.push(`tl.set("#nar-lean",{x:0,y:0,rotation:0},0);`);
reacts.sort((a, b) => a.t - b.t).forEach((r) => {
  const t = r3(r.t), d = r.dir ?? 1;
  if (r.type === "hop") narJS.push(`tl.fromTo("#nar-lean",{y:0},{keyframes:[{y:-70,duration:0.16,ease:"power2.out"},{y:0,duration:0.22,ease:"bounce.out"}],immediateRender:false},${t});`);
  else if (r.type === "lean") narJS.push(`tl.fromTo("#nar-lean",{rotation:0},{keyframes:[{rotation:${8 * d},duration:0.18,ease:"power2.out"},{rotation:${8 * d},duration:${r3(Math.max(0.1, (r.hold ?? 1.2)))}},{rotation:0,duration:0.3,ease:"back.out(2)"}],immediateRender:false},${t});`);
  else if (r.type === "shake") narJS.push(`tl.fromTo("#nar-lean",{rotation:0},{keyframes:[{rotation:-6,duration:0.08},{rotation:6,duration:0.1},{rotation:-5,duration:0.1},{rotation:4,duration:0.1},{rotation:0,duration:0.1}],immediateRender:false},${t});`);
  else if (r.type === "nod") narJS.push(`tl.fromTo("#nar-lean",{y:0},{keyframes:[{y:14,duration:0.1},{y:0,duration:0.12},{y:12,duration:0.1},{y:0,duration:0.14}],immediateRender:false},${t});`);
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
const stageCss = `.page{position:absolute;inset:0}
.relsign{position:absolute;left:0;width:${W}px;text-align:center;opacity:0;z-index:6}
.badge{position:absolute;left:0;width:${W}px;text-align:center;opacity:0;transform-origin:50% 50%;z-index:6}.badge .t{padding:8px 34px 4px;border:8px solid #0b0b0b;border-radius:22px;box-shadow:0 9px 0 #0b0b0b;line-height:1.1}
.cta{position:absolute;width:660px;height:150px;opacity:0;z-index:8}.cta-b{position:absolute;inset:0}
.cta-on,.cta-off{position:absolute;inset:0;border-radius:75px;border:9px solid #0b0b0b;display:flex;align-items:center;justify-content:center;gap:18px;box-shadow:0 12px 0 #0b0b0b}
.cta-on{background:#F0302E}.cta-off{background:#8d8d8d;opacity:0}
.cta-hand{position:absolute;left:400px;top:70px;opacity:0;transform-origin:30% 5%}
.bub{position:absolute;opacity:0;z-index:7}.bub-t{position:absolute;left:0;top:6px;width:100%;display:flex;align-items:center;justify-content:center}.cam{position:absolute;inset:0;transform-origin:50% 45%}
.streak{position:absolute;left:0;border-radius:6px;opacity:0;display:block}
.dust{position:absolute;border-radius:50%;background:radial-gradient(circle,rgba(150,145,135,.85) 0%,rgba(150,145,135,.45) 45%,rgba(150,145,135,0) 72%);opacity:0;display:block}
.wheel{position:absolute;border-radius:50%;background-repeat:no-repeat}
.sweep{position:absolute;overflow:hidden;-webkit-mask-size:100% 100%;mask-size:100% 100%;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;pointer-events:none}
.sweep i{position:absolute;top:-20%;left:0;width:28%;height:140%;background:linear-gradient(100deg,rgba(255,255,255,0) 0%,rgba(255,255,255,.85) 50%,rgba(255,255,255,0) 100%);display:block}
.line{position:absolute;left:0;width:${W}px;text-align:center;opacity:0;z-index:6}
.line .t.rel{position:relative}
.t.wline{display:inline-flex;align-items:baseline;justify-content:center;gap:0.22em;white-space:nowrap}.wline .w{display:inline-block;line-height:1;transform-origin:50% 70%}
.ch{display:none}.cur{opacity:0;margin-left:0.04em}
.shine{position:absolute;left:0;top:0;color:transparent;-webkit-text-stroke:0!important;text-shadow:none!important;background:linear-gradient(105deg,transparent 42%,rgba(255,255,255,.95) 50%,transparent 58%);background-size:260% 100%;background-position:130% 0;-webkit-background-clip:text;background-clip:text}
.hero,.part{position:absolute;opacity:0;display:flex;align-items:center;justify-content:center}
.push{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;transform-origin:50% 85%}
.hero img,.part img{width:100%;height:100%;object-fit:contain;filter:drop-shadow(0 18px 14px rgba(0,0,0,.28))}
.tiltw{position:absolute;inset:0;transform-origin:50% 60%}
.frame{position:absolute;inset:0}.frame.clip{overflow:hidden}
.frame.card{background:#fff;outline:12px solid #fff;box-shadow:0 0 0 17px #0b0b0b,0 26px 30px 8px rgba(0,0,0,.32);transform:rotate(-1.5deg)}
.camw{position:absolute;inset:0;transform-origin:0 0}
.frame.card img{object-fit:cover;filter:none}
.gimg.card img{object-fit:cover;filter:none;outline:12px solid #fff;box-shadow:0 0 0 17px #0b0b0b,0 26px 30px 8px rgba(0,0,0,.32);transform:rotate(-1.5deg)}
.lens{position:absolute;border-radius:50%;overflow:hidden;border:10px solid #0b0b0b;box-shadow:0 0 0 9px #fff,0 18px 26px 6px rgba(0,0,0,.35);background:#fff;opacity:0}
.lens img{position:absolute;max-width:none;max-height:none}
.lab{position:absolute;text-align:center;opacity:0;z-index:7}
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
  `#nar-cam{position:absolute;left:240px;top:1010px;width:600px;height:1100px;transform-origin:50% 8%}#nar-lean{position:absolute;inset:0;transform-origin:50% 96%}#nar-body{position:relative;width:100%;height:100%;transform-origin:50% 95%}#nar-body svg{width:600px;height:1100px}`,
  `    <div id="nar-cam"><div id="nar-lean"><div id="nar-body">${narratorInner}</div></div></div>`, narJS));

// audio
const audioTags = [];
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
// 1) impacts, explicit sounds (the author asked for them) and the first frame always; 2) the rest of the budget
// goes, one by one, into the currently longest silent gap (best-priority cue nearest the gap's middle):
// a text accent on a key number is worth as much as a transition.
const PRIO = { impact: 6, riser: 5, whoosh: 4, pop: 4, shift: 4, ding: 4, engine: 3, swish: 3, click: 2, type: 0 };
const budget = Math.round((edit.audio.sfxPerMin ?? 19) * DUR / 60);
const kept = [];
const spaced = (c) => !kept.some((k) => Math.abs(k.t - c.t) < 0.9);
const byPrio = [...sfxCues].sort((a, b) => (PRIO[b.kind] - PRIO[a.kind]) || (a.t - b.t));
for (const c of byPrio) if (c.kind === "impact" || c.must) kept.push(c);
const opener = byPrio.find((c) => c.t < 0.5); if (opener && !kept.includes(opener) && spaced(opener)) kept.push(opener); // the hook's first frame sounds
const blocked = new Set();
while (kept.length < budget) {
  // the film's edges are not cues: a cue may sit right at 0 s or at the very end
  const ts = [-1, ...kept.map((c) => c.t).sort((x, y) => x - y), DUR + 1];
  const len = ([x, y]) => Math.min(y, DUR) - Math.max(x, 0);
  const gaps = ts.slice(1).map((t, g) => [ts[g], t]).filter(([x, y]) => !blocked.has(`${x}|${y}`)).sort((g1, g2) => len(g2) - len(g1));
  if (!gaps.length || len(gaps[0]) < 1.8) break;
  const [x, y] = gaps[0], mid = (Math.max(x, 0) + Math.min(y, DUR)) / 2;
  // a sound that lands on a scene change (a page start or a page's exit) is worth more than one inside a scene
  const atCut = (c) => pages.some((pg) => Math.abs(c.t - pg.t0) < 0.15 || Math.abs(c.t - (pg.t1 - 0.2)) < 0.12) ? 1.5 : 0;
  const cand = sfxCues.filter((c) => !kept.includes(c) && c.t > x + 0.9 && c.t < y - 0.9)
    .sort((c1, c2) => ((PRIO[c2.kind] + atCut(c2)) - (PRIO[c1.kind] + atCut(c1))) || (Math.abs(c1.t - mid) - Math.abs(c2.t - mid)));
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
      <div id="stage" data-composition-id="stage" data-composition-src="compositions/stage.html" data-start="0" data-duration="${DUR}" data-track-index="1" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index:3"></div>
      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${DUR}" data-track-index="2" data-track-kind="captions" data-width="${W}" data-height="${H}" style="z-index:4"></div>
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
const report = { duration: DUR, pages: pages.length, captions: capGroups.length, sfx: sfxCues.length, sfxPerMin: r3(sfxCues.length / (DUR / 60)), avgPage: r3(DUR / Math.max(1, pages.length)) };
fs.writeFileSync(path.join(DIR, "build-report.json"), JSON.stringify({ ...report, cues: sfxCues }, null, 2));
console.log(JSON.stringify(report));
