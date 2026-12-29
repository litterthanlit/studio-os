# Studio Serif

The typeface behind the Studio OS wordmark and headlines. It is inspired by the sturdy proportions of Noto Serif. Every outline is drawn here, and no Noto data is included.

- **Kept from Noto Serif.** Upright stress, a tall lowercase and firm serifs, so it stays readable at small sizes.
- **Changed.** Narrower letters, squarer shoulders, wedge serifs, more contrast between thick and thin, and strokes that end in a flat cut where Noto uses rounder ends.

## Change a letter

1. Edit its function in `glyphs.py`. `v(regular, bold)` gives a measurement at each weight. Shared measurements, such as stem width, live in `Style`.
2. Edit letter pairs in `kerning.py`.
3. Rebuild `app/fonts/StudioSerif.woff2`:

```bash
pip install -r fonts/studio-serif/requirements.txt
python fonts/studio-serif/build.py
```

The build stops if the two weights no longer have matching points. The same drawings always produce the same file. Pass a `.ttf` path to `build.py` to get a version you can install on a computer.
