# edit.json — стиль «Чёрная хроника»

`node toolkit/chronicle/build.mjs <video_dir>` → HyperFrames-проект (index.html + compositions/stage.html, text.html).
Правила стиля и замеры: [`STYLE_CHRONICLE.md`](../../STYLE_CHRONICLE.md). Пример: [`examples/chronicle-demo/edit.json`](../examples/chronicle-demo/edit.json).

Время (`at`, `until`) — та же грамматика, что в Garage Doodle: фраза из озвучки (`"на обложке"`),
сдвиг (`"1985-м -0.2"`), `"#42"` — индекс слова, `"t:12.5"` или число — секунды.
Фраза кадра ищется после начала предыдущего кадра, фраза вставки — после начала своего кадра.

```jsonc
{
  "style": "chronicle",
  "words": "words.json",
  "title": "Проблема Афганистана",          // или ["Проблема", "Афганистана"] — две строки сами, кегль подгоняется
  "audio": { "voiceover": "assets/voiceover.wav",
             "music": "assets/music.mp3",     // без поля — assets/music.* если есть, иначе временная подложка
                                              // make_bed.py ("auto" — то же явно); false — без музыки
             "musicRel": -7,                  // музыка на N дБ под голосом (K-взвешенно; −7 → в паузах −10, как в референсе)
             "musicVolume": 0.4,              // или жёстко (перекрывает musicRel); "musicStart": 12 — с какой секунды трека
             "bed": { "key": "D", "bpm": 92, "prog": "minor" | "tense" | "rise", "seed": 3 },   // для временной подложки
             "sfxPerMin": 18, "sfxGain": 0, "sfxTarget": { "pop": -10 },
             "sfxShare": { "pop": 0.4 } },    // доля бюджета звуков на тип (по умолчанию pop .4, type .3, whoosh .4…)
  "captions": { "maxChars": 34, "oneLine": 18, "breaks": ["Но ни одна"] },   // всё опционально
  "colors": { "green": "#AFFB02", "num": "#7CFC1A" },                       // опц.
  "shots": [ ... ]                             // кадры окна 16:9, каждый до начала следующего
}
```

## Кадр (`shots[]`)
```jsonc
{
  "at": "Это одна из самых",                 // первый кадр всегда с 0 с
  "src": "assets/media/girl.jpg",            // .jpg/.png — фото, .mp4/.webm — видео (без звука)
  "fit": "cover" | "contain" | "card",       // во всё окно | вписать (4:3 с полями) | скруглённая карточка архива
  "border": "yellow",                        // card: цветная кромка (опц.)
  "h": 560, "w": 600,                        // card: размер (опц.)
  "move": "push" | "pull" | "panL" | "panR" | "none",   // фото: по умолчанию чередуется; видео: none
  "amount": 0.07,                            // сила наезда
  "focus": [0.5, 0.4],                       // точка интереса (доли картинки) — куда кадрировать cover
  "from": 2.5, "rate": 1,                    // видео: с какой секунды файла, скорость
  "enter": "cut" | "glitch" | "punch" | "pop" | "slideL" | "slideR" | "flash",  // по умолчанию cut, 1-й кадр — glitch
  "sfx": "swish" | "none",                   // звук склейки (по умолчанию тихий swish на длинных планах)
  "overlays": [ ... ]
}
```

## Вставки (`overlays[]`) — поверх кадра, позиция в долях окна
```jsonc
{ "type": "emoji",  "emoji": "🇺🇸", "x": 0.5, "y": 0.22, "w": 170, "at": "американские", "until": "...",
  "enter": "pop" | "drop" | "fade", "out": "pop", "glow": true }
{ "type": "number", "text": "2001 - 2021", "at": "после", "typeUntil": "войны", "x": 0.4, "y": 0.62, "size": 96 }
                                              // печатается по символу (по умолчанию); "reveal": "count" + from/to/prefix — счётчик
{ "type": "text",   "text": "Афганистан", "x": 0.6, "y": 0.45, "size": 40, "color": "green" }
{ "type": "image",  "src": "assets/media/cover.jpg", "x": 0.42, "y": 0.5, "w": 330, "rot": -4,
  "enter": "slideL" | "slideR" | "pop" | "drop" }   // обложка/документ/портрет въезжает сбоку с наклоном
```
`hold: 1.2` вместо `until` — держать N секунд. `float: false` — без лёгкого покачивания.

## Инструменты
```bash
python3 toolkit/scripts/find_media.py search <dir> "Kabul airport 2021" --type video   # лист превью → input/search/*.jpg
python3 toolkit/scripts/find_media.py get <dir> airport kabul-airport-2021:3 --from 4 --dur 6
python3 toolkit/scripts/make_map.py <dir>/assets/media/map.png --center 66,34 --zoom 1.5 \
        --fill GBR+IND+PAK=flag:🇬🇧 --fill SUN=flag:ussr@0.85 --outline AFG --json <dir>/input/map.json
```
`map.json` даёт позиции стран на картинке (доли) — ставь по ним подписи и эмодзи (`x`, `y`).
`--point Venice=12.33,45.44` добавляет туда же точку города (для 📍). Основа — спутниковая текстура
`toolkit/library/geo/earth.jpg`; при zoom > 1.5 граница и текстура пересчитываются для видимого
участка, края стран гладкие, флаги — векторные Noto (`emoji.py ... --width 1600`).

```bash
python3 toolkit/scripts/make_bed.py <dir>/assets/music.m4a --dur 60 --seed 3 --prog tense   # своя подложка заранее
python3 toolkit/scripts/analyze_audio.py bed renders/<slug>.mp4    # музыка под голосом: pause_floor ≈ -10 как у референса
python3 toolkit/chronicle/emoji.py 🇮🇹 <out.svg>                    # Noto SVG (кэш toolkit/library/emoji/)
node toolkit/chronicle/svg2png.mjs <in.svg> <out.png> 1024          # SVG → PNG через Chromium
python3 toolkit/chronicle/make_hatch.py toolkit/chronicle/assets/hatch.png 256 7   # текстура штриховки заголовка
```

Сборка печатает предупреждения, которые надо передать пользователю: `music: temporary generated bed`
(своя музыка заменит), `emoji ... font bitmap used` (не было сети — эмодзи мягче).
