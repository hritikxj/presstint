<img src="docs/icon.png" alt="" width="96">

# Presstint

**Turn RGB designs into print-ready CMYK files, right in your browser.**

Created by [Hritik Jasnani](https://hritikjasnani.vercel.app/).

Presstint converts PDFs and images from screen colour (RGB) to print colour (CMYK). Everything happens on your
computer: files are never uploaded, and it works offline.

**[Open Presstint →](https://presstint.pages.dev)**

![Presstint, ready for files](docs/screenshot.png)

## Features

- **PDFs stay editable.** Only the colours change. Text, vectors, fonts and layout stay as they are.
- **Images too.** PNG and JPG become CMYK JPG, or CMYK TIFF if you prefer.
- **Several files at once.** Add as many as you like and download them together as one ZIP.
- **Print preview.** Compare your original with a simulation of the printed result.
- **Sharp text, rich blacks.** Black text prints in black ink only. Large black areas get a rich black.
- **Print checks.** Page boundaries, image resolution, fonts and ink coverage at a glance.
- **Tells you when there's nothing to do.** Files that are already CMYK are marked, not converted again.
- **Your printer's profile.** Load any CMYK ICC profile, or export a PDF/X-1a copy when asked.

![Converting a poster: on screen on the left, in print on the right](docs/screenshot-convert.png)

Want to try it? Use the example poster in [`docs/example-poster.png`](docs/example-poster.png).

## Paper types

| Choice | Standard | For |
|---|---|---|
| Coated (default) | FOGRA39 | Gloss, silk and matte paper |
| Coated, newer | FOGRA51 | Turn on in Print settings if your printer asks for it |
| Uncoated | FOGRA52 | Plain offset paper |

If your printer asks for a specific profile, load it in **Print settings**.

## Colour profiles

Presstint includes its own three CMYK profiles, built from characterisation data published by
[Fogra](https://fogra.org). For colour-critical work, ask your printer for a proof before the full run.

## Development

Requires Node.js.

```bash
npm install
npm run build   # creates dist/index.html, the whole app in one file
npm test
```

To rebuild the profiles, run `npm run profiles` (needs Python 3 with numpy, scipy and Pillow).

## Licence

[MIT](LICENSE) © Hritik Jasnani, including the colour profiles. Built with [pdf-lib](https://pdf-lib.js.org),
[pdf.js](https://mozilla.github.io/pdf.js/) and [Little CMS](https://www.littlecms.com); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Presstint isn't affiliated with or endorsed by Fogra.
