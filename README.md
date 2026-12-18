# CMYK Converter

Convert RGB PDFs (for example Figma exports) and PNG/JPG images into print-ready CMYK, **entirely in the browser**.
Files never leave the user's computer: the page has no server component, a Content Security Policy blocks all
network connections, and it works offline (even opened as a local file).

## What it does
- **PDFs:** converted in place. Only colour values, image pixels and colour-space declarations change; text, fonts,
  vectors, transparency and layout are untouched. Output declares its print condition (FOGRA39, FOGRA51 or FOGRA52).
- **Images:** PNG/JPG to 8-bit CMYK TIFF (Deflate) or CMYK JPG. Embedded colour profiles (e.g. Display P3) are honoured.
- **Preview:** side-by-side original and an on-screen simulation of the print.

## Printing
- The default workflow converts automatically. Open **Print options** for a printer-supplied CMYK output profile
  (.icc or .icm, up to 12 MB). A custom profile applies to all files until a paper preset is selected.
- For images, width and resolution change the physical print size without resampling. If the source has no
  resolution metadata, confirm the suggested size or change it. The app flags values below 250 dpi.
- **Print checks** reports declared page boundaries, missing font files, placed image resolution and the
  peak sum of checked ink channels. This estimate does not simulate overprinting or finishing. Declared
  bleed does not prove the artwork extends to the edge.
- **PDF/X-1a** makes a separate flattened CMYK copy at 300 dpi. This path uses the browser PDF renderer,
  including offline JPEG 2000 and JBIG2 decoders. Text and spot colours become pixels. Check the appearance
  and validate with the print shop before production. Limits are 24 megapixels per page and 100 per file.
- The profile for the chosen paper is embedded in PDF, JPG and TIFF output, and PDF/X works without loading one.
- Coated paper uses FOGRA39 by default. Tick **Use FOGRA51 for coated paper** in Print options if your printer asks
  for the newer standard. Uncoated paper uses FOGRA52.

## How the colour conversion works
- The three output profiles in `src/profiles/` are this project's own. `build/make_profiles.py` builds them from
  Fogra's characterisation data (1617 measured ink mixes per paper): FOGRA39 and FOGRA51 for coated, FOGRA52 for
  uncoated.
  No third-party profile is used. An ink solver picks C, M, Y and K for a whole grid of colours at once, weighing
  visible error, hue, richness, a smooth black curve, clean gradients and the ink limit (300% coated, 280% uncoated).
- `build/make_luts.py` turns them into the browser's lookup tables, and writes Little CMS reference values for tests.
- sRGB to CMYK: relative colorimetric with black point compensation (tetrahedral interpolation).
- Colours that ink can't reach go to the best printable match: steady hue first, then as much richness as possible.
  Flat colours and photos use the same table, so they match. With a custom profile, flat colours get a CIEDE2000
  search for the nearest printable colour instead.
- Neutral greys print with black ink only; black text and thin lines use 100% K; large solid black shapes use the
  profile's rich black (identical to photo blacks, so there are no seams).
- Greyscale images stay on the black plate. JPEGs are decoded like libjpeg (smooth chroma upsampling).
- Figma's simple soft masks are rewritten as equivalent clipping paths, so files print correctly when scaled.

## Develop
```
npm install          # pdf-lib, pdfjs-dist
npm run profiles     # rebuild src/profiles/*.icc and src/luts/*.js (Python with numpy, scipy, Pillow; a few minutes)
npm run build        # -> dist/index.html (single self-contained file)
npm test             # colour engine, print checks and saved PDF structure
node test/audit.test.mjs   # audit finds RGB in originals and none in converted files
npm run test:e2e -- <file.pdf|png|jpg>   # real Chrome, network OFF, must make zero requests
node test/interact.mjs <file.pdf> <file.png>   # UI: multiple files, paper switch, compare slider, remove
node test/shots.mjs <file.pdf> [outdir]          # screenshots at desktop, laptop, tablet and phone sizes, light and dark
```

## What has been verified
- Profiles vs Fogra's measurements: 0.03 dE2000 on average for each paper (largest difference 0.33).
- App vs Little CMS using the same profile: 99% of test colours within 0.4 dE2000 (coated) and 0.5 (uncoated).
- 27 real Figma/print PDFs: unchanged round trip is pixel-identical, and an independent audit finds no RGB left
  anywhere after conversion.
- Generated fixtures for rg/RG, gradients (type 2/3), palette, 16-bit, predictor, inline, Lab, Display P3 and
  Adobe RGB sources.
- Chrome (headless, real browser): from file:// with the network off and from a local server; downloads verified.

## Licence
The code is MIT licensed, (c) 2026 Hritik Jasnani; see `LICENSE`. Bundled third-party libraries keep their own
licences (`THIRD_PARTY_NOTICES.md`). The profiles in `src/profiles/` and the tables in `src/luts/` are this
project's own work, made from Fogra's measurements, and are under the same licence.

## Known limits
- The profiles have been checked against Fogra's measurements and in simulation, not yet on a press. Get a hard proof
  for colour-critical work.
- Fogra publishes its characterisation data as free downloads without stating a licence. The data files are not in
  this repository; `npm run profiles` downloads them from fogra.org.
- Safari and Firefox are not yet tested. The PDF/X option has no independent conformance certification.
- Some mesh gradients, uncoloured patterns and compressed images require the flattened export path.
