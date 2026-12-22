# Third-party notices

The root MIT license covers this project's original code. It does not replace the licenses below.

## Fonts

The bundled font files and local UI subsets use the SIL Open Font License 1.1. Preserve the copyright and license text when redistributing:

- JetBrains Mono: `public/fonts/licenses/JetBrainsMono-OFL.txt`
- Cormorant Garamond: `public/fonts/licenses/CormorantGaramond-OFL.txt`
- Outfit: `public/fonts/licenses/Outfit-OFL.txt`
- Noto Sans SC: `public/fonts/licenses/NotoSansSC-OFL.txt`
- Noto Serif SC: `public/fonts/licenses/NotoSerifSC-OFL.txt`

Canonical retrieval URLs are recorded in `public/fonts/licenses/SOURCES.json`. The Noto UI files are subsets used by the app; the license files remain unmodified.

## Style recipe adaptations

Some visual rules are Chinese translations, selections and app-specific adaptations of upstream references. Attribution, exact source snapshot, SHA-256, license and adaptation notes are recorded in `docs/style-sources/SOURCES.json` and the `STYLE_RECIPE_SOURCES` export in `server/style-recipes.mjs`.

- Jim Liu / baoyu-skills — MIT
- Krea AI / skills — MIT
- Replicate / skills — Apache-2.0
- Other specifically referenced source snapshots retain the license named in their corresponding entry.

License snapshots are included next to the reference text in `docs/style-sources/`. These are documentation and provenance records, not executable instructions. The notices embedded in recipe source files are also retained in the server bundle.

## Runtime and build dependencies

React / React DOM (MIT), qrcode and dijkstrajs (MIT), Lucide (ISC), Vite (MIT), esbuild (MIT), and Playwright (Apache-2.0) are installed according to the exact versions recorded in `package-lock.json`. Their package licenses remain with the installed dependencies. `npm run release:package` copies dependency license notices into the deployment package.

## Demonstration artwork

The style market images are curated demonstration resources made for this project. Their prompt hashes, model labels and matching recipe versions are recorded in `shared/style-examples.mjs`. Reference/edited examples demonstrate the workflow and are not promises of identical model output.

The browser demonstration image `public/demo/sample.jpg` depicts Vincent van Gogh's flower still life. Other demonstration SVG illustrations in `public/editorial/` and `public/inspiration/` are project assets. Do not replace these examples with private user images in a public source release.

`RitelSI-Cinzel.woff2` preserves the earlier uppercase-only compatibility subset.
`RitelSI-Cinzel-mixed-case.woff2` contains the native `Ritel.SI` glyphs used by the current wordmark. Both are subsets of Cinzel pinned to weight 400 and licensed under SIL Open Font License 1.1; see `public/fonts/licenses/Cinzel-OFL.txt`.

## Pose and costume reference libraries

POSE-DB-01 / COSTUME-DB-01 by **ギア (@giaaibusi)**: https://ai-pose-gallery.pages.dev/ and https://ai-costume-gallery.pages.dev/. Chinese pose names: Anhao. Pinned mirrors, original license and redistribution grant are preserved in docs/reference-sources and documented in docs/REFERENCE_LIBRARY.md. These assets are not licensed under the root project MIT license.

PNG alpha validation uses pngjs 7.0.0 (MIT). Its license is included with the deployment dependency notices. Returned image bytes are inspected and preserved.
