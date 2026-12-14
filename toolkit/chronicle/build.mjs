#!/usr/bin/env node
// «Чёрная хроника» builder: edit.json + words.json  ->  HyperFrames project (index.html + compositions/*).
// Every number here is measured on the reference (see STYLE_CHRONICLE.md §2-§6).
// usage: node toolkit/chronicle/build.mjs <video_dir>
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TK = path.resolve(HERE, "..");
const DIR = path.resolve(process.argv[2] || ".");
const W = 1080, H = 1920, FPS = 30;
const r3 = (x) => Math.round(x * 1000) / 1000;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const edit = JSON.parse(fs.readFileSync(path.join(DIR, "edit.json"), "utf8"));
const words = JSON.parse(fs.readFileSync(path.join(DIR, edit.words || "words.json"), "utf8"))
  .map((w, i) => ({ ...w, i, text: String(w.text).trim() })).filter((w) => w.text);

// ---------------------------------------------------------------- measured grid (1080x1920)
const G = {
  titleTop: 334, titleLine: 146, titleSize: 118, titleMaxW: 960,   // 2 lines, rows 348-472 / 494-614
  win: { x: 16, y: 665, w: 1048, h: 590 },                          // 16:9 window, square corners
  card: { h: 560, r: 26 },                                          // archival inset: rounded, smaller
  capTop: 1296, capLine: 82, capSize: 67, capMaxW: 860,             // white Montserrat 500, 2 lines max
  ...(edit.grid || {}),
};
const C = { green: "#AFFB02", num: "#7CFC1A", white: "#FFFFFF", yellow: "#FFD400", red: "#FF3B30", ...(edit.colors || {}) };
let seed = edit.seed ?? 4242;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

// ---------------------------------------------------------------- time resolution (same grammar as Garage Doodle)
const norm = (s) => s.toLowerCase().replace(/ё/g, "е").normalize("NFKD").replace(/[^\p{L}\p{N}%$€]+/gu, "");
let cursor = 0;
function at(spec, fallback, advance = false) {
  if (spec === undefined || spec === null) return fallback;
  if (typeof spec === "number") return spec;
  let s = String(spec).trim(), off = 0;
  const m = s.match(/^(.*\S)\s+([+-]\d+(?:\.\d+)?)s?$/);
  if (m) { s = m[1].trim(); off = parseFloat(m[2]); }
  if (/^#\d+$/.test(s)) return words[+s.slice(1)].start + off;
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
const wordEnd = (spec, t0) => { // end of the phrase that starts at the spec
  const toks = String(spec).replace(/\s+[+-]\d.*$/, "").split(/\s+/).filter(Boolean).length;
  const i = words.findIndex((w) => Math.abs(w.start - t0) < 1e-6);
  return i >= 0 ? words[Math.min(words.length - 1, i + toks - 1)].end : t0 + 0.4;
};

// ---------------------------------------------------------------- audio facts
const PY = path.join(TK, "scripts", "analyze_audio.py");
const vo = JSON.parse(execFileSync("python3", [PY, "vo", path.join(DIR, edit.audio.voiceover), "15"], { maxBuffer: 1 << 26 }).toString());
const DUR = r3(edit.duration ?? vo.duration);

// ---------------------------------------------------------------- assets: fonts, hatch, emoji
fs.mkdirSync(path.join(DIR, "assets/chronicle/fonts"), { recursive: true });
for (const f of fs.readdirSync(path.join(HERE, "assets/fonts"))) fs.copyFileSync(path.join(HERE, "assets/fonts", f), path.join(DIR, "assets/chronicle/fonts", f));
fs.copyFileSync(path.join(HERE, "assets/hatch.png"), path.join(DIR, "assets/chronicle/hatch.png"));
const emojiCache = {};
function emojiSrc(ch) { // Noto vector emoji (flags waved, like the reference) -> assets/chronicle/emoji/*.svg, sharp at any size
  if (emojiCache[ch]) return emojiCache[ch];
  const name = "emoji_u" + [...ch].map((c) => c.codePointAt(0).toString(16)).filter((h) => h !== "fe0f").join("_");
  let rel = `assets/chronicle/emoji/${name}.svg`;
  if (!fs.existsSync(path.join(DIR, rel))) rel = path.relative(DIR, execFileSync("python3", [path.join(HERE, "emoji.py"), ch, path.join(DIR, rel)]).toString().trim().split("\n").pop());
  if (rel.endsWith(".png")) console.warn(`emoji ${ch}: no SVG (offline?) — font bitmap used, soft above ~140 px`);
  return (emojiCache[ch] = rel);
}
const sizeCache = {};
function mediaSize(src) {
  if (!sizeCache[src]) {
    const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", path.join(DIR, src)]).toString();
    const j = JSON.parse(out); sizeCache[src] = { w: j.streams[0].width, h: j.streams[0].height, dur: parseFloat(j.format?.duration) || 0 };
  }
  return sizeCache[src];
}
const isVideo = (src) => /\.(mp4|webm|mov|m4v|mkv)$/i.test(src);

// ---------------------------------------------------------------- SFX library (shared with Garage Doodle)
const KINDS = ["whoosh", "swish", "pop", "click", "type", "impact", "ding", "riser", "glitch"];
const CLS = path.join(TK, "scripts", "classify_sfx.py");
const classify = (paths) => paths.length ? JSON.parse(execFileSync("python3", [CLS, "classify", ...paths], { maxBuffer: 1 << 26 }).toString()) : [];
const LIB = Object.fromEntries(KINDS.map((k) => [k, []])); const SINFO = {};
const addS = (rel, r, kind = r.kind) => { if (LIB[kind] && !LIB[kind].includes(rel)) { LIB[kind].push(rel); SINFO[rel] = r; } };
{
  const own = path.join(DIR, edit.audio.sfxDir || "assets/sfx");
  if (fs.existsSync(own)) for (const r of classify([own])) addS(path.relative(DIR, r.file), r, /glitch|глитч|помех/i.test(r.file) ? "glitch" : r.kind);
  const libRoot = path.join(TK, "library", "sfx"), idx = path.join(libRoot, "index.json");
  if (fs.existsSync(idx) && edit.audio.library !== false) {
    for (const e of JSON.parse(fs.readFileSync(idx, "utf8"))) {
      const kind = /glitch|глитч/i.test(e.path) ? "glitch" : e.kind;
      if (!LIB[kind] || LIB[kind].length >= 4) continue;
      const rel = path.join("assets", "sfx-lib", e.path);
      fs.mkdirSync(path.dirname(path.join(DIR, rel)), { recursive: true });
      fs.copyFileSync(path.join(libRoot, e.path), path.join(DIR, rel)); addS(rel, e, kind);
    }
  }
  // the style's own real sounds (Pixabay licence, from the HyperFrames media skill): <kind>__<name>.mp3
  const bundled = path.join(HERE, "assets/sfx");
  if (fs.existsSync(bundled) && edit.audio.bundled !== false) {
    const files = fs.readdirSync(bundled).filter((f) => /^[a-z]+__.+\.(mp3|wav)$/.test(f) && LIB[f.split("__")[0]] && LIB[f.split("__")[0]].length < 3).sort();
    fs.mkdirSync(path.join(DIR, "assets/chronicle/sfx"), { recursive: true });
    for (const f of files) fs.copyFileSync(path.join(bundled, f), path.join(DIR, "assets/chronicle/sfx", f));
    for (const r of classify(files.map((f) => path.join(DIR, "assets/chronicle/sfx", f)))) addS(path.relative(DIR, r.file), r, path.basename(r.file).split("__")[0]);
  }
  const kitSrc = path.join(TK, "template/assets/sfx-kit"), kit = "assets/sfx-kit";
  const need = KINDS.filter((k) => !LIB[k].length);
  if (need.length && fs.existsSync(kitSrc)) {
    fs.mkdirSync(path.join(DIR, kit), { recursive: true });
    const files = fs.readdirSync(kitSrc).filter((f) => need.includes(f.replace(/_\d+\.wav$/, "")));
    for (const f of files) fs.copyFileSync(path.join(kitSrc, f), path.join(DIR, kit, f));
    for (const r of classify(files.map((f) => path.join(DIR, kit, f)))) addS(path.relative(DIR, r.file), r, path.basename(r.file).replace(/_\d+\.wav$/, ""));
  }
  if (!LIB.swish.length) LIB.swish = LIB.whoosh;
  if (!LIB.type.length) LIB.type = LIB.click;
  if (!LIB.glitch.length) LIB.glitch = LIB.swish.length ? LIB.swish : LIB.click;
}
const allS = [...new Set(Object.values(LIB).flat())];
const PEAKS = allS.length ? JSON.parse(execFileSync("python3", [PY, "peaks", ...allS.map((f) => path.join(DIR, f))]).toString()) : {};
const peakOf = (f) => ({ peak_rms_db: SINFO[f]?.peak_rms_db ?? -20, ...(PEAKS[path.join(DIR, f)] || { peak: 0, duration: 0.5 }) });
// documentary mix: effects sit lower under the voice than in Garage Doodle (measured: -22.8 LUFS overall, voice-led)
const TARGET = { whoosh: -12, swish: -14, pop: -10, click: -14, type: -17, impact: -3, ding: -9, riser: -10, glitch: -11, ...(edit.audio.sfxTarget || {}) };
const volumeOf = (f, kind) => edit.audio.sfxVolume?.[kind] ?? r3(Math.min(2.5, Math.max(0.02, Math.pow(10, (vo.speech_db + TARGET[kind] + (edit.audio.sfxGain ?? 0) - peakOf(f).peak_rms_db) / 20))));
const cues = [];
const cue = (kind, t, prio = 1) => { if (kind && kind !== "none" && LIB[kind]?.length && t < DUR - 0.1) cues.push({ t, kind, prio }); };

// ---------------------------------------------------------------- shots (the window)
const WIN = G.win;
const stage = [], js = [], report = { shots: 0, overlays: 0, videos: 0, stills: 0 };
const shots = edit.shots.map((s) => ({ ...s, t0: r3(Math.max(0, at(s.at, 0, true))) }));
shots[0].t0 = 0; // the film opens on picture
shots.forEach((s, k) => { s.t1 = r3(k + 1 < shots.length ? shots[k + 1].t0 : DUR); });
let ovN = 0;

function placeMedia(src, boxW, boxH, fit, focus = [0.5, 0.5], zoom = 1) {
  // cover/contain geometry in px for an element of the media's own aspect ratio
  const m = mediaSize(src), ar = m.w / m.h;
  let w, h;
  if (fit === "contain") { if (boxW / boxH > ar) { h = boxH; w = h * ar; } else { w = boxW; h = w / ar; } }
  else { if (boxW / boxH > ar) { w = boxW; h = w / ar; } else { h = boxH; w = h * ar; } }
  w *= zoom; h *= zoom;
  const x = Math.min(0, Math.max(boxW - w, boxW / 2 - focus[0] * w)) , y = Math.min(0, Math.max(boxH - h, boxH / 2 - focus[1] * h));
  return { w: r3(w), h: r3(h), x: r3(fit === "contain" ? (boxW - w) / 2 : x), y: r3(fit === "contain" ? (boxH - h) / 2 : y) };
}

shots.forEach((s, k) => {
  const id = `s${k}`, t0 = s.t0, dur = r3(s.t1 - t0);
  if (dur <= 0.02) throw new Error(`shot ${k} ("${s.at}") has no length`);
  report.shots++;
  const fit = s.fit || "cover";                        // cover | contain (pillarbox, like 4:3 archive) | card
  const card = fit === "card";
  const box = card ? (() => { const m = mediaSize(s.src); const h = s.h || G.card.h; const w = Math.min(WIN.w - 60, s.w || h * Math.max(0.9, Math.min(m.w / m.h, 1.45))); return { w: r3(w), h }; })() : { w: WIN.w, h: WIN.h };
  const bx = card ? r3((WIN.w - box.w) / 2) : 0, by = card ? r3((WIN.h - box.h) / 2) : 0;
  const z = 10 + k;
  const move = s.move ?? (isVideo(s.src) ? "none" : (["push", "pull", "panL", "panR", "push"][k % 5]));
  const zoom0 = move === "pull" ? 1.12 : (move === "panL" || move === "panR") ? 1.12 : 1.0;
  const g = placeMedia(s.src, box.w, box.h, card ? "cover" : (fit === "contain" ? "contain" : "cover"), s.focus, zoom0);
  const frame = `position:absolute;left:${bx}px;top:${by}px;width:${box.w}px;height:${box.h}px;overflow:hidden;${card ? `border-radius:${G.card.r}px;${s.border ? `box-shadow:0 0 0 5px ${C[s.border] || s.border};` : ""}` : ""}background:#000`;
  const mstyle = `position:absolute;left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px;object-fit:fill`;
  let mediaTag;
  if (isVideo(s.src)) {
    report.videos++;
    const md = mediaSize(s.src).dur, from = s.from ?? 0;
    if (md && from + dur * (s.rate ?? 1) > md + 0.05) console.warn(`shot ${k}: video ${s.src} is ${md}s, needs ${r3(from + dur)}s — it will hold its last frame`);
    mediaTag = `<video id="${id}-m" class="clip" data-start="${t0}" data-duration="${dur}" data-track-index="2" data-hf-media-start-basis="local" data-media-start="${from}"${s.rate ? ` data-playback-rate="${s.rate}"` : ""} muted playsinline src="${esc(s.src)}" style="${mstyle}"></video>`;
  } else { report.stills++; mediaTag = `<img id="${id}-m" src="${esc(s.src)}" style="${mstyle}" alt="" />`; }
  // glitch slices (stills only): copies of the picture shifted sideways for ~0.2 s, then gone
  let glitch = "";
  const enter = s.enter || (k === 0 ? "glitch" : "cut");
  if (enter === "glitch" && !isVideo(s.src)) {
    const sl = [];
    for (let i = 0; i < 7; i++) {
      const top = Math.floor(rnd() * 88), hh = 3 + Math.floor(rnd() * 12);
      sl.push(`<div class="gs" id="${id}-g${i}" style="clip-path:inset(${top}% 0 ${Math.max(0, 100 - top - hh)}% 0)"><img src="${esc(s.src)}" style="${mstyle}" alt="" /></div>`);
    }
    sl.push(`<div class="gs rgb" id="${id}-gr" style="mix-blend-mode:screen;opacity:0"><img src="${esc(s.src)}" style="${mstyle};filter:url(#red)" alt="" /></div>`);
    glitch = sl.join("");
  }
  const vid = isVideo(s.src);
  // a <video> is timed itself (never its wrapper): its shot wrapper is a plain, transparent div
  const wrap = vid ? `<div id="${id}" class="shot" style="z-index:${z}">` : `<div id="${id}" class="clip shot" data-start="${t0}" data-duration="${dur}" data-track-index="1" style="z-index:${z}">`;
  stage.push(`${wrap}<div id="${id}-f" class="frame" style="${vid ? frame.replace("background:#000", "background:transparent").replace(/box-shadow:[^;]*;/, "") : frame}"><div id="${id}-mv" class="mv">${mediaTag}${glitch}</div></div></div>`);
  // motion: slow push / pull / pan for stills over the whole shot (refs: never a dead still)
  const mv = `#${id}-mv`;
  if (!isVideo(s.src)) {
    const amt = s.amount ?? 0.07;
    if (move === "push") js.push(`tl.fromTo("${mv}",{scale:1},{scale:${1 + amt},duration:${dur},ease:"none"},${t0});`);
    if (move === "pull") js.push(`tl.fromTo("${mv}",{scale:${1 + amt}},{scale:1,duration:${dur},ease:"none"},${t0});`);
    const span = Math.max(0, g.w - box.w) * 0.8;
    if (move === "panL") js.push(`tl.fromTo("${mv}",{x:0},{x:${r3(Math.min(span, 110))},duration:${dur},ease:"none"},${t0});`);
    if (move === "panR") js.push(`tl.fromTo("${mv}",{x:0},{x:${r3(-Math.min(span, 110))},duration:${dur},ease:"none"},${t0});`);
  }
  const f = `#${id}-f`;
  if (enter === "punch") { js.push(`tl.fromTo("${f}",{scale:1.18},{scale:1,duration:0.28,ease:"power3.out"},${t0});`); cue("whoosh", t0, 2); }
  else if (enter === "pop" || card) { js.push(`tl.fromTo("${f}",{scale:0.6,opacity:0},{scale:1,opacity:1,duration:0.22,ease:"back.out(1.6)"},${t0});`); cue("pop", t0, 2); }
  else if (enter === "slideL" || enter === "slideR") { js.push(`tl.fromTo("${f}",{x:${enter === "slideL" ? -W : W}},{x:0,duration:0.3,ease:"power3.out"},${t0});`); cue("whoosh", t0, 2); }
  else if (enter === "flash") { stage.push(`<div id="${id}-fl" class="clip flash" data-start="${t0}" data-duration="0.2" data-track-index="5" style="z-index:900"><i id="${id}-fli"></i></div>`); js.push(`tl.fromTo("#${id}-fli",{opacity:0.9},{opacity:0,duration:0.18,ease:"power1.out"},${t0});`); cue("impact", t0, 3); }
  else if (enter === "glitch") {
    const gt = r3(t0 + (s.glitchAt ?? 0.25));
    for (let i = 0; i < 7; i++) {
      const dx = r3((rnd() - 0.5) * 140);
      js.push(`tl.set("#${id}-g${i}",{opacity:1,x:${dx}},${gt});tl.set("#${id}-g${i}",{x:${r3(-dx * 0.6)}},${r3(gt + 0.067)});tl.set("#${id}-g${i}",{opacity:0},${r3(gt + 0.167)});`);
    }
    if (isVideo(s.src)) js.push(`tl.fromTo("${f}",{x:-18},{x:0,duration:0.15,ease:"steps(3)"},${gt});`);
    else js.push(`tl.set("#${id}-gr",{opacity:0.55,x:10},${gt});tl.set("#${id}-gr",{opacity:0},${r3(gt + 0.133)});`);
    cue("glitch", gt, 3);
  } else if (k > 0 && (s.sfx ?? "whoosh") !== "none" && (shots[k - 1].t1 - shots[k - 1].t0) > 0.8) cue(s.sfx || "swish", t0, 0);

  // overlays on top of this shot
  for (const o of s.overlays || []) {
    const oid = `o${ovN++}`; report.overlays++;
    cursor = t0; // overlay phrases are searched from the start of their shot
    if (o.type === "number" && o.reveal === undefined) o.reveal = "type"; // the reference types its numbers in
    const ot0 = r3(Math.max(t0, o.at !== undefined ? at(o.at, t0) : t0));
    const ot1 = r3(Math.min(s.t1, o.until !== undefined ? at(o.until, s.t1) : (o.hold ? ot0 + o.hold : s.t1)));
    if (ot1 - ot0 < 0.05) continue;
    // position: fractions of the window (cx, cy), size in px
    const cx = WIN.x + (o.x ?? 0.5) * WIN.w, cy = WIN.y + (o.y ?? 0.5) * WIN.h;
    let inner = "", w = o.w ?? 220, hgt = o.h;
    if (o.type === "emoji" || o.emoji) {
      const src = emojiSrc(o.emoji || o.char); w = o.w ?? 170; hgt = w;
      inner = `<img src="${src}" style="width:100%;height:100%;object-fit:contain;${o.glow === false ? "" : `filter:drop-shadow(0 0 3px ${C.green}) drop-shadow(0 4px 6px rgba(0,0,0,.55))`}" alt="" />`;
    } else if (o.type === "image") {
      const m = mediaSize(o.src); hgt = o.h ?? r3(w * m.h / m.w);
      inner = `<img src="${esc(o.src)}" style="width:100%;height:100%;object-fit:contain;${o.shadow === false ? "" : "filter:drop-shadow(0 10px 14px rgba(0,0,0,.6))"}" alt="" />`;
    } else if (o.type === "number" || o.type === "text") {
      const size = o.size ?? (o.type === "number" ? 100 : 40), color = C[o.color] || o.color || (o.type === "number" ? C.num : C.green);
      const txt = o.text ?? String(o.to);
      hgt = size * 1.2; w = Math.max(w, 60);
      const st = `font-family:'Mont';font-weight:${o.weight ?? (o.type === "number" ? 900 : 800)};font-size:${size}px;color:${color};white-space:nowrap;line-height:1.2;text-shadow:0 0 2px #0a2a00,0 4px 10px rgba(0,0,0,.75)${o.outline === false ? "" : ",0 0 1px #000"};-webkit-text-stroke:${o.type === "text" ? 1.5 : 0}px #0b2a00;paint-order:stroke fill`;
      if (o.reveal === "type") {
        inner = `<div class="tx" style="${st}">${[...txt].map((c, i) => `<span id="${oid}-c${i}" style="opacity:0">${c === " " ? "&nbsp;" : esc(c)}</span>`).join("")}</div>`;
        const tEnd = o.typeUntil ? at(o.typeUntil, ot0 + 0.6) : ot0 + Math.min(0.9, 0.09 * [...txt].length);
        const n = [...txt].length; let lastClick = -1;
        [...txt].forEach((c, i) => { const tc = r3(ot0 + (tEnd - ot0) * i / Math.max(1, n)); js.push(`tl.set("#${oid}-c${i}",{opacity:1},${tc});`); if (c.trim() && tc - lastClick > 0.25) { cue("type", tc, 1); lastClick = tc; } });
      } else if (o.reveal === "count") {
        inner = `<div class="tx" id="${oid}-n" style="${st}">${esc(fmtNum(o.from ?? 0, o))}</div>`;
        const tEnd = o.countUntil ? at(o.countUntil, ot0 + 1.2) : ot0 + (o.countDur ?? 1.2);
        js.push(`(function(){const p={v:${o.from ?? 0}},el=document.querySelector("#${oid}-n");tl.to(p,{v:${o.to},duration:${r3(tEnd - ot0)},ease:"power2.out",onUpdate:()=>{el.textContent=fmt(p.v,${JSON.stringify({ sep: o.sep ?? ".", prefix: o.prefix ?? "", suffix: o.suffix ?? "", dec: o.dec ?? 0 })})}},${ot0});})();`);
        cue("type", ot0, 1); cue("ding", r3(tEnd), 2);
      } else inner = `<div class="tx" style="${st}">${esc(txt)}</div>`;
    }
    const left = r3(cx - w / 2), top = r3(cy - (hgt ?? w) / 2);
    const isTxt = o.type === "number" || o.type === "text";
    stage.push(`<div id="${oid}" class="clip ov" data-start="${ot0}" data-duration="${r3(ot1 - ot0)}" data-track-index="${3 + (ovN % 2)}" style="z-index:${500 + ovN};left:${left}px;top:${top}px;width:${w}px;height:${hgt ?? w}px${isTxt ? ";display:flex;align-items:center;justify-content:center" : ""}"><div id="${oid}-i" class="ovi" style="transform:rotate(${o.rot ?? 0}deg)">${inner}</div></div>`);
    const oe = o.enter || (o.type === "image" ? "slideL" : isTxt ? (o.reveal ? "none" : "pop") : "pop");
    const oi = `#${oid}-i`;
    if (oe === "pop") { js.push(`tl.fromTo("${oi}",{scale:0.2,opacity:0},{scale:1,opacity:1,duration:0.2,ease:"back.out(2)"},${ot0});`); cue("pop", ot0, 2); }
    if (oe === "fade") js.push(`tl.fromTo("${oi}",{opacity:0},{opacity:1,duration:0.25},${ot0});`);
    if (oe === "drop") { js.push(`tl.fromTo("${oi}",{y:-260,opacity:0},{y:0,opacity:1,duration:0.3,ease:"bounce.out"},${ot0});`); cue("pop", ot0 + 0.2, 2); }
    if (oe === "slideL" || oe === "slideR") { js.push(`tl.fromTo("${oi}",{x:${oe === "slideL" ? -W : W},rotation:${(o.rot ?? 0) + (oe === "slideL" ? -12 : 12)}},{x:0,rotation:${o.rot ?? 0},duration:0.35,ease:"power3.out"},${ot0});`); cue("whoosh", ot0, 2); }
    if (o.float !== false && !isTxt) js.push(`tl.to("${oi}",{y:-8,duration:${r3(Math.max(0.3, ot1 - ot0 - 0.3))},ease:"sine.inOut"},${r3(ot0 + 0.3)});`);
    if (o.out === "pop") js.push(`tl.to("${oi}",{scale:0,opacity:0,duration:0.15,ease:"back.in(2)"},${r3(ot1 - 0.16)});`);
  }
});
function fmtNum(v, o) { const s = Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, o.sep ?? "."); return (o.prefix ?? "") + s + (o.suffix ?? ""); }

// ---------------------------------------------------------------- captions: 2-5 words, up to 2 lines, white, no highlight
// measured: one caption = one phrase of a sentence, up to ~34 characters (2 lines of <= 18-20);
// a sentence is cut into the fewest such phrases, as even as possible; a comma does not cut
const capCfg = { maxChars: 34, oneLine: 18, pause: 0.7, ...(edit.captions || {}) };
const groups = [];
{
  const forced = new Set((capCfg.breaks || []).map((b) => { cursor = 0; const t = at(b, null); return words.findIndex((w) => Math.abs(w.start - t) < 1e-6); }));
  const sentences = []; let cur = [];
  words.forEach((w, i) => {
    if (forced.has(i) && cur.length) { sentences.push(cur); cur = []; }
    cur.push(w);
    const next = words[i + 1];
    if (/[.!?…:;]$/.test(w.text) || !next || next.start - w.end > capCfg.pause) { sentences.push(cur); cur = []; }
  });
  if (cur.length) sentences.push(cur);
  const len = (ws) => ws.map((x) => x.text).join(" ").length;
  // never leave a preposition/conjunction hanging at a phrase end, never cut a name ("National | Geographic")
  const WEAK = /^(в|во|на|из|за|с|со|к|ко|у|о|об|от|до|по|под|над|при|про|для|без|и|а|но|или|не|ни|что|как|the|a|an|of|in|on|at|to|and|or|der|die|das|und|im|am|zu|von|mit)$/i;
  const badCut = (ws, j) => (WEAK.test(norm(ws[j - 1].text)) ? 14 : 0) + (/^\p{Lu}/u.test(ws[j - 1].text) && /^\p{Lu}/u.test(ws[j].text) && !/[.,!?]$/.test(ws[j - 1].text) ? 14 : 0) + (/^\d/.test(ws[j].text) && /^\d/.test(ws[j - 1].text) ? 10 : 0);
  for (const sent of sentences) {
    const n = Math.max(1, Math.ceil(len(sent) / capCfg.maxChars));
    // DP: split into n chunks minimising the longest one
    const m = sent.length, INF = 1e9;
    const best = Array.from({ length: n + 1 }, () => Array(m + 1).fill([INF, -1]));
    best[0][0] = [0, -1];
    for (let k = 1; k <= n; k++) for (let j = 1; j <= m; j++) for (let i = k - 1; i < j; i++) {
      const v = Math.max(best[k - 1][i][0], len(sent.slice(i, j))) + (j < m ? badCut(sent, j) : 0);
      if (v < best[k][j][0]) best[k][j] = [v, i];
    }
    const cuts = []; let j = m;
    for (let k = n; k >= 1; k--) { const i = best[k][j][1]; cuts.unshift([i, j]); j = i; }
    for (const [i, jj] of cuts) if (jj > i) groups.push(sent.slice(i, jj));
  }
}
const capHTML = [], capJS = [];
// a caption stays until the next one starts (the reference never leaves the line empty mid-sentence);
// over a long pause (> 1.2 s) it leaves 0.6 s after its last word
const caps = groups.map((g, k) => {
  const t0 = r3(k === 0 ? 0 : g[0].start);
  const nextT = groups[k + 1] ? groups[k + 1][0].start : DUR;
  const t1 = nextT - g.at(-1).end > 1.2 ? g.at(-1).end + 0.6 : nextT;
  return { t0, t1: r3(Math.max(t0 + 0.1, t1)), text: g.map((w) => w.text).join(" ") };
});
function splitLines(text) { // balanced 2-line split, like the reference ("узнаваемых / фотографий 20 века.")
  const ws = text.split(" ");
  if (text.length <= capCfg.oneLine || ws.length < 2) return [text];
  let best = null;
  for (let i = 1; i < ws.length; i++) { const a = ws.slice(0, i).join(" "), b = ws.slice(i).join(" "); const sc = Math.abs(a.length - b.length) + (a.length > b.length ? 0 : 0.5); if (!best || sc < best.sc) best = { sc, l: [a, b] }; }
  return best.l;
}
caps.forEach((c, k) => {
  const lines = splitLines(c.text);
  capHTML.push(`<div id="c${k}" class="clip cap" data-start="${c.t0}" data-duration="${r3(c.t1 - c.t0)}" data-track-index="7">${lines.map((l) => `<div class="cl">${esc(l)}</div>`).join("")}</div>`);
});

// ---------------------------------------------------------------- title (static for the whole film)
const titleLines = Array.isArray(edit.title) ? edit.title : splitTitle(edit.title || "");
function splitTitle(t) { const ws = t.split(/\s+/); if (ws.length < 2) return [t]; let best; for (let i = 1; i < ws.length; i++) { const a = ws.slice(0, i).join(" "), b = ws.slice(i).join(" "); const sc = Math.max(a.length, b.length); if (!best || sc < best.sc) best = { sc, l: [a, b] }; } return best.l; }
const longest = Math.max(...titleLines.map((l) => l.length));
const tSize = Math.min(G.titleSize, Math.floor(G.titleMaxW / (longest * 0.74))); // Dela Gothic One ~0.74 em per Cyrillic glyph
const titleHTML = titleLines.map((l, i) => `<div class="tl" style="top:${G.titleTop + i * G.titleLine - (titleLines.length === 1 ? -G.titleLine / 2 : 0)}px;font-size:${tSize}px"><span class="tlo" data-layout-allow-occlusion>${esc(l)}</span><span class="tlf">${esc(l)}</span></div>`).join("");

// ---------------------------------------------------------------- audio
const audio = [`<audio id="vo" class="clip" data-start="0" data-duration="${DUR}" data-track-index="10" data-volume="${edit.audio.voVolume ?? 1}" src="${esc(edit.audio.voiceover)}"></audio>`];
// music bed (STYLE_CHRONICLE.md §6): the reference never goes silent — a dark cinematic bed runs under the whole
// film and in the voice's pauses sits ~10 dB (K-weighted) under the speech. Own assets/music.* first; without
// one, a temporary original bed from make_bed.py ("music": false = none). Level: K-weighted median of the
// music vs p75 of the voice, musicRel dB apart. Default -7: the renderer puts a mono voice on both channels
// at full level, and -7 here gives pause_floor -10 dB in the render (reference -9.8; analyze_audio.py bed).
const music = { src: null, generated: false, volume: null };
if (edit.audio.music === undefined) { const m = fs.readdirSync(path.join(DIR, "assets")).find((f) => /^music\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f)); if (m) edit.audio.music = `assets/${m}`; }
if (edit.audio.music === undefined || edit.audio.music === "auto") {
  const b = { seed: (edit.seed ?? 4242) % 997, key: "D", bpm: 92, prog: "minor", ...(edit.audio.bed || {}) };
  const rel = `assets/chronicle/bed-${b.prog}-${b.key.replace("#", "s")}-${b.bpm}-${b.seed}-${Math.ceil(DUR)}.m4a`;
  if (!fs.existsSync(path.join(DIR, rel))) execFileSync("python3", [path.join(TK, "scripts", "make_bed.py"), path.join(DIR, rel), "--dur", String(Math.ceil(DUR) + 1), "--seed", String(b.seed), "--key", b.key, "--bpm", String(b.bpm), "--prog", b.prog], { stdio: ["ignore", "ignore", "inherit"] });
  edit.audio.music = rel; music.generated = true;
}
if (edit.audio.music) {
  const ms = edit.audio.musicStart ?? 0;
  const level = (f, a, d) => JSON.parse(execFileSync("python3", [PY, "level", path.join(DIR, f), String(a), String(d)]).toString());
  if (edit.audio.musicVolume === undefined) {
    const v = level(edit.audio.voiceover, 0, DUR), m = level(edit.audio.music, ms, DUR);
    music.volume = r3(Math.min(2, Math.max(0.01, Math.pow(10, (v.p75_db + (edit.audio.musicRel ?? -7) - m.level_db) / 20))));
  } else music.volume = edit.audio.musicVolume;
  music.src = edit.audio.music;
  audio.push(`<audio id="music" class="clip" data-start="0" data-duration="${DUR}" data-track-index="11" data-volume="${music.volume}" data-fade-in="0.3" data-fade-out="1.0" data-media-start="${ms}" src="${esc(music.src)}"></audio>`);
}
// budget: highest priority first, never two within 0.3 s (typing clicks 0.2 s), and no kind takes more
// than its share of the budget on the first pass (a run of identical pops sounds cheap); a second pass
// fills what is left. Accents (glitch, impact, riser: prio 3) are always kept.
const budget = Math.round((edit.audio.sfxPerMin ?? 18) * DUR / 60);
const SHARE = { pop: 0.4, type: 0.3, swish: 0.35, whoosh: 0.4, click: 0.3, ding: 0.2, ...(edit.audio.sfxShare || {}) };
const kept = [];
const clash = (c) => kept.some((k) => Math.abs(k.t - c.t) < (c.kind === "type" && k.kind === "type" ? 0.2 : 0.3));
const ordered = [...cues].sort((a, b) => b.prio - a.prio || a.t - b.t);
for (const pass of [1, 2]) for (const c of ordered) {
  if (kept.includes(c) || clash(c)) continue;
  if (c.prio < 3 && kept.length >= budget) continue;
  if (pass === 1 && c.prio < 3 && kept.filter((k) => k.kind === c.kind).length >= Math.max(1, Math.ceil(budget * (SHARE[c.kind] ?? 1)))) continue;
  kept.push(c);
}
const rot = {};
kept.sort((a, b) => a.t - b.t).forEach((c, k) => {
  const list = LIB[c.kind]; rot[c.kind] = ((rot[c.kind] ?? -1) + 1) % list.length; const f = list[rot[c.kind]], pk = peakOf(f);
  const st = r3(Math.max(0, c.t + 1 / FPS - pk.peak));
  audio.push(`<audio id="x${k}" class="clip" data-start="${st}" data-duration="${r3(Math.min(pk.duration, DUR - st))}" data-track-index="${12 + (k % 2)}" data-volume="${volumeOf(f, c.kind)}" src="${esc(f)}"></audio>`);
});

// ---------------------------------------------------------------- write
const FONT = `@font-face{font-family:"Dela";src:url("assets/chronicle/fonts/delagothicone400-cyrillic.woff2") format("woff2");unicode-range:U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;}
@font-face{font-family:"Dela";src:url("assets/chronicle/fonts/delagothicone400-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+2000-206F;}
@font-face{font-family:"Mont";font-weight:100 900;src:url("assets/chronicle/fonts/montserrat-var-cyrillic.woff2") format("woff2");unicode-range:U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;}
@font-face{font-family:"Mont";font-weight:100 900;src:url("assets/chronicle/fonts/montserrat-var-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC;}`;
const scene = (id, css, html, jsl, extra = "") => `<template>
  <style>
    ${FONT}
    #root{position:absolute;inset:0;overflow:hidden}
    ${css}
  </style>
  <div id="root" data-composition-id="${id}" data-width="${W}" data-height="${H}" data-layout-allow-overflow data-layout-allow-overlap>
${html}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    ${extra}
${jsl.map((l) => "    " + l).join("\n")}
    window.__timelines["${id}"] = tl;
  </script>
</template>
`;
fs.mkdirSync(path.join(DIR, "compositions"), { recursive: true });
const stageCss = `#win{position:absolute;left:${WIN.x}px;top:${WIN.y}px;width:${WIN.w}px;height:${WIN.h}px;overflow:hidden}
.shot{position:absolute;inset:0}.frame{transform-origin:50% 50%}.mv{position:absolute;inset:0;transform-origin:50% 50%}
.gs{position:absolute;inset:0;opacity:0}
.ov{position:absolute;overflow:visible}.ovi{width:100%;height:100%;display:flex;align-items:center;justify-content:center}
.flash{position:absolute;inset:0}.flash i{position:absolute;inset:0;background:#fff;display:block;opacity:0}`;
// overlays are positioned on the full canvas, so they live outside #win; shots inside it
const inWin = stage.filter((s) => / class="(clip )?shot"/.test(s) || / class="clip flash"/.test(s));
const outWin = stage.filter((s) => !inWin.includes(s));
fs.writeFileSync(path.join(DIR, "compositions/stage.html"), scene("stage", stageCss,
  `    <svg width="0" height="0" style="position:absolute"><filter id="red"><feColorMatrix type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"/></filter></svg>
    <div id="win">
${inWin.map((l) => "      " + l).join("\n")}
    </div>
${outWin.map((l) => "    " + l).join("\n")}`, js,
  `const fmt=(v,o)=>{let n=o.dec?v.toFixed(o.dec):Math.round(v).toString();const [a,b]=n.split(".");return o.prefix+a.replace(/\\B(?=(\\d{3})+(?!\\d))/g,o.sep)+(b?","+b:"")+o.suffix;};`));
fs.writeFileSync(path.join(DIR, "compositions/text.html"), scene("text",
  `.tl{position:absolute;left:0;width:${W}px;text-align:center;font-family:"Dela";line-height:1;white-space:nowrap}
.tl span{position:absolute;left:0;right:0;top:-0.3em;padding:0.3em 0}
.tlo{color:#D6FF55;-webkit-text-stroke:4px #D6FF55}
.tlf{color:transparent;background:url("assets/chronicle/hatch.png") ${C.green};background-size:256px 256px;-webkit-background-clip:text;background-clip:text;-webkit-text-stroke:1px #4C8200}
.cap{position:absolute;left:${(W - G.capMaxW) / 2}px;top:${G.capTop}px;width:${G.capMaxW}px;text-align:center;font-family:"Mont";font-weight:500;font-size:${G.capSize}px;line-height:${G.capLine}px;color:#fff;letter-spacing:0.01em}
.cl{white-space:nowrap}`,
  `    <div id="title">${titleHTML}</div>\n${capHTML.map((l) => "    " + l).join("\n")}`, capJS));

const index = `<!doctype html>
<html lang="ru" data-resolution="portrait">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:${W}px;height:${H}px;overflow:hidden;background:#000}</style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${DUR}" data-width="${W}" data-height="${H}" style="background:#000">
      <div id="stage" data-composition-id="stage" data-composition-src="compositions/stage.html" data-start="0" data-duration="${DUR}" data-track-index="1" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index:2"></div>
      <div id="text" data-composition-id="text" data-composition-src="compositions/text.html" data-start="0" data-duration="${DUR}" data-track-index="2" data-track-kind="captions" data-width="${W}" data-height="${H}" style="z-index:3"></div>
      ${audio.join("\n      ")}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
`;
fs.writeFileSync(path.join(DIR, "index.html"), index);
const avgShot = r3(DUR / shots.length);
const rep = { style: "chronicle", duration: DUR, ...report, avgShot, captions: caps.length, sfx: kept.length, sfxPerMin: r3(kept.length / (DUR / 60)), music };
fs.writeFileSync(path.join(DIR, "build-report.json"), JSON.stringify({ ...rep, cues: kept, captions: caps }, null, 2));
if (avgShot > 2.2) console.warn(`avg shot ${avgShot}s — the reference cuts every 1.15 s on average (median 0.96 s); add shots or cutaways`);
if (music.generated) console.warn(`music: temporary generated bed ${music.src} — tell the user; their own assets/music.* replaces it`);
console.log(JSON.stringify(rep));
