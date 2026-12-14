#!/usr/bin/env node
// SVG -> transparent PNG at any width, rendered by Chromium (no extra packages: Playwright is pre-installed).
// usage: node toolkit/chronicle/svg2png.mjs <in.svg> <out.png> [width=1024]
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const [inp, out, width = "1024"] = process.argv.slice(2);
if (!inp || !out) { console.error("usage: svg2png.mjs <in.svg> <out.png> [width]"); process.exit(1); }
const data = Buffer.from(fs.readFileSync(inp)).toString("base64");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent"><img id="i" style="display:block;width:${+width}px" src="data:image/svg+xml;base64,${data}"></body></html>`);
  await page.waitForFunction(() => document.getElementById("i").complete);
  await (await page.$("#i")).screenshot({ path: out, omitBackground: true });
} finally {
  await browser.close();
}
console.log(out);
