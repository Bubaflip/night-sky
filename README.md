# Night Sky

When can we see the moon through a small telescope? Shows the moon times and viewing conditions hour by hour from dusk to dawn, for the next 8 nights. Evenings up to 22:00 come first. A switch adds the planets.

- Run: `python3 -m http.server 8741`, then open http://localhost:8741
- Test: `node --test`

Weather and city search: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0, free for non-commercial use).
Sun and moon: [astronomy-engine](https://github.com/cosinekitty/astronomy) 2.1.19 (MIT), in `vendor/`.

Artwork: rendered in Blender by `art/render.py`, then converted to WebP in `img/`.
Fonts: Reem Kufi and Afacad (SIL Open Font License), in `fonts/`.

When changing any script or stylesheet, raise the `?v=` number everywhere it appears in `index.html`, `app.js` and `evenings.js`. Otherwise phones can mix old and new files for a while after an update.
