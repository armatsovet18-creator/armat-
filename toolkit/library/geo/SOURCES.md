# Geo data for make_map.py

- `countries.geojson` — Natural Earth 1:50m Admin 0 countries (public domain), stripped to
  `a3`, `a2`, `name`, `ru`, `lon`, `lat`.
- `earth.jpg` — NASA Visible Earth «Blue Marble» land and oceans, equirectangular, 3840×1920
  (Wikimedia Commons thumbnail of `Whole world - land and oceans 12000.jpg`; public domain, NASA).
  ~11 px per degree: fine for regions (zoom ≤ 7), soft for a single city.
