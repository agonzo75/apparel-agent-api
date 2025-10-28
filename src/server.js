import express from "express";
import cors from "cors";
import fetch from "node-fetch";
import * as cheerio from "cheerio";
import { webcrypto as _wc } from "crypto"; const crypto = globalThis.crypto || _wc;

const app = express();
app.use(express.json({ limit: "8mb" }));

// CORS: allow HubSpot + your domains (suffix match)
const allowed = (process.env.CORS_ORIGINS || "hs-sites.com").split(",").map(s=>s.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (allowed.some(suf => origin.endsWith(suf))) return cb(null, true);
    cb(new Error("CORS blocked for " + origin));
  }
}));

app.get("/", (_req, res) => res.json({ ok: true, service: "apparel-agent-api" }));

function uniq(a){ return [...new Set(a)]; }
function hexFromCss(css){ return (css.match(/#(?:[0-9a-f]{3}){1,2}\b/gi) || []).slice(0,12); }

async function extractBrand(website_url){
  const r = await fetch(website_url); const html = await r.text();
  const $ = cheerio.load(html);
  // palette
  let palette = [];
  $("style").each((_,el)=> palette.push(...hexFromCss($(el).html()||"")));
  $("[style]").each((_,el)=> palette.push(...hexFromCss($(el).attr("style")||"")));
  if (!palette.length) palette = ["#000000","#ffffff"];
  // mascot guess
  const mascots = ["tigers","eagles","bulldogs","panthers","wildcats","lions","hawks","warriors","patriots","vikings","mustangs","cougars","knights","raiders","cardinals"];
  const text = $("body").text().toLowerCase();
  const mascot_guess = mascots.find(m=>text.includes(m)) || "tigers";
  // logo urls
  const logo_urls = [];
  $("img").each((_,img)=>{
    const alt = ($(img).attr("alt")||"").toLowerCase();
    const src = $(img).attr("src")||"";
    if (!src) return;
    if (alt.includes("logo") || alt.includes("mascot") || src.includes("logo") || src.includes("mascot")){
      logo_urls.push(new URL(src, website_url).href);
    }
  });
  return { palette_hex: uniq(palette).slice(0,6), mascot_guess, logo_urls: uniq(logo_urls).slice(0,5) };
}

app.post("/api/extract-brand", async (req, res) => {
  try {
    const { website_url } = req.body || {};
    if (!website_url) return res.status(400).json({ error: "website_url required" });
    const data = await extractBrand(website_url);
    res.json(data);
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

async function openaiImages({ prompt, n=2, size="768x768" }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY not set");
  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-image-1", prompt, n, size })
  });
  const body = await r.json();
  if (!r.ok) throw new Error("OpenAI: " + r.status + " " + JSON.stringify(body));
  return (body.data||[]).map(d => "data:image/png;base64," + d.b64_json);
}

function rid(){ return [...crypto.getRandomValues(new Uint8Array(8))].map(b=>b.toString(16).padStart(2,"0")).join(""); }

app.post("/api/generate-designs", async (req, res) => {
  try {
    const {
      team_name = "Demo High School",
      sport = "Football",
      apparel_items = ["t-shirt"],
      school_colors = [],
      apparel_colors = ["black"],
      mascot = "Tigers",
      website_url = null,
      print_methods = ["screenprint"]
    } = req.body || {};

    let palette = school_colors.slice();
    let mascotGuess = mascot;

    if (website_url && (palette.length===0 || !mascotGuess)){
      try { const bx = await extractBrand(website_url);
        if (!palette.length) palette = bx.palette_hex; if (!mascotGuess) mascotGuess = bx.mascot_guess;
      } catch {}
    }
    if (!palette.length) palette = ["#000000","#ffffff"];

    const garment = apparel_items[0] || "t-shirt";
    const apparelColor = (apparel_colors[0]||"black");
    const paletteString = palette.join(", ");

    const prompt = `flat-lay ${garment} on ${apparelColor} background; front print only; clean, high-contrast screenprint; palette: ${paletteString}; mascot/wordmark: ${team_name} ${mascotGuess} ${sport}; placement: center chest ~10in wide; no back print; no gradients; crisp edges;`;

    const images = await openaiImages({ prompt, n: 2, size: "768x768" });
    const concepts = images.map(img => ({
      concept_id: "cpt_" + rid(),
      garment,
      mockup_base64: img,
      spec_sheet: {
        garment, garment_color: apparelColor, print_method: "screenprint",
        front_print: { placement: "center chest", width_in: 10.0, offset_down_in: 2.0 },
        back_print: null, sleeve_print: { left: null, right: null }, hood_print: null, leg_print: null,
        ink_colors: [palette[0]||"#ffffff"], notes: ["Max 3 inks","Add white outline on dark"],
        resolution_dpi: 300
      },
      rationale: "High-contrast, 2–3 inks, legible on dark garment."
    }));

    res.json({ job_id: "job_" + rid(), concepts });
  } catch (e) { res.status(400).json({ error: String(e) }); }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log("API on :" + port));
