# Dive Log Processing Tools

This folder contains scripts for turning an exported Subsurface (`.ssrf`) dive log into the lightweight, privacy-safe dataset used by the **Where I've Been** (`where-ive-been.html`) and **Great Lakes Shipwrecks** (`shipwrecks.html`) pages.

## Why Pre-Process?
Raw Subsurface `.ssrf` files can be 10+ MB (hundreds of thousands of per-second dive computer samples) and contain personal details like buddy names, notes, and dive computer serial numbers. Running the script strips all private details and shrinks the file down to ~40 KB so the site loads instantly on GitHub Pages.

## How to Update the Website After New Dives

1. Export or copy your latest `.ssrf` file from Subsurface into the `context/` folder (or keep it anywhere on your computer).
2. Run the processing script from the repository root (uses only Python 3 standard library — no `pip install` required); by default it automatically picks up the latest `.ssrf` file in `context/`:

```bash
python3 tools/process_divelog.py
```

Or pass a custom path to a `.ssrf` file:

```bash
python3 tools/process_divelog.py /path/to/your-new-log.ssrf
```

3. This regenerates:
   - `data/dive-stats.json` (human-readable summary & sanitized dive records)
   - `data/dive-stats.js` (browser-ready bundle loaded by `where-ive-been.html`)
4. Commit and push the updated `data/` files to publish the refreshed map and charts.

## Customizing Water Types & Great Lakes Shipwrecks
- **Freshwater vs. Saltwater**: The script automatically reads salinity logged in Subsurface (`>= 1015 g/l` = saltwater, `< 1015 g/l` = freshwater) and infers missing values from other dives at the same site. If you visit a new ocean/saltwater site where your dive computer did not record salinity, add the site name to `SITE_WATER_TYPE_OVERRIDES` near the top of `tools/process_divelog.py` and re-run the script.
- **Great Lakes Shipwrecks**: Wreck stats are aggregated from dive tags on Great Lakes dive sites listed in `GREAT_LAKES_SITE_LAKES`, excluding non-wreck condition/landmark tags in `NON_WRECK_TAGS`. Historical details (sinking date, length, vessel type, approximate offshore coordinates, optional banner/thumbnail `"image"`, and external `"learnMoreUrl"`) are managed in `tools/shipwrecks_meta.json` and automatically merged when you run `process_divelog.py`. To add a photo for any wreck, place the image in `images/wrecks/` and add `"image": "images/wrecks/<filename>.jpg"` to that wreck's entry in `tools/shipwrecks_meta.json`.
