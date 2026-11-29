# edit.json — схема монтажного плана

`edit.json` пишет Claude для каждого ролика по правилам [`EDITING_BIBLE.md`](../EDITING_BIBLE.md).
`node toolkit/build.mjs <video_dir>` превращает его в HyperFrames-проект. Пример: [`examples/demo/edit.json`](examples/demo/edit.json).

## Время (`at`)
- строка-фраза из озвучки: `"same gearbox"` — первое совпадение (без учёта регистра и пунктуации) после начала страницы
  (для `pages[].at` — после предыдущей страницы);
- сдвиг: `"same gearbox +0.2"`, `"310 -0.1"` (пробел перед знаком);
- `"#42"` — индекс слова в `words.json`; `"t:12.5"` или число `12.5` — абсолютные секунды.

## Корень
```jsonc
{
  "words": "words.json",
  "audio": {
    "voiceover": "assets/voiceover.wav",      // обязательно; длина ролика = длине озвучки
    "music": "assets/music.mp3",              // опц.; "musicVolume": 0.1, "musicStart": 12.0
    "sfxDir": "assets/sfx",                   // файлы пользователя, классификация по имени
    "sfxPerMin": 19,                          // бюджет плотности SFX
    "sfxVolume": { "whoosh": 0.32 }           // переопределить громкость типа
  },
  "narrator": { "type": "svg" | "image" | "video" | "none", "src": "..." },
  "narratorShots": { "wide": {"x":0,"y":0,"s":0.78,"r":0} },   // опц. подстройка планов
  "style": { "colors": {"yellow":"#FFDD33"}, "background": "assets/bg/studio-grey.png", "headlineTop": 200, "captionY": 1000 },
  "seed": 1337,
  "pages": [ ... ]
}
```

## Страница (`pages[]`) — контекст одного заголовка, 2.3–3.5 с
```jsonc
{
  "at": "Under the hood",            // начало страницы (hard cut)
  "shot": "intro|wide|medium|close|hidden",   // план рассказчика с этого момента
  "lines": [                          // стек заголовков сверху
    { "text": "3.2L V6", "color": "yellow|blue|green|red|crimson|white|orange", "size": "xxl|xl|l|m|s|xs",
      "reveal": "type|shine|pop|stamp|count|cut", "at": "3.2", "sfx": "none|whoosh|pop|..." }
  ],
  "hero": { "src": "assets/img/engine.png", "fit": "car|engine|logo|part|tall|full",
            "enter": "pop|zoom|slideR|slideL|drive|driveR|drop|rise|cut", "cy": 690, "push": 1.035, "pan": 40 },
  "logo": { "src": "assets/img/logo.png", "at": "..." },          // падает над героем (хук/финал)
  "diagram": { "type": "nodes|awd|cyl|slots|vs|grid|relation|flow", ... },  // вместо героя
  "add": [                            // события внутри страницы, по словам
    { "at": "310", "line": { "text": "310 HP", "color": "blue", "size": "xl", "reveal": "pop", "replace": true } },
    { "at": "intake", "part": { "src": "assets/img/intake.png", "x": 300, "y": 720, "w": 220, "from": "top|left|right|bottom|pop", "label": "COLD AIR", "until": "..." } },
    { "at": "doors", "box": { "x": 330, "y": 620, "w": 420, "h": 200, "color": "yellow" } },
    { "at": "supercharger", "arrow": { "x1": 860, "y1": 470, "x2": 640, "y2": 600, "color": "blue", "label": "EATON" } },
    { "at": "zero", "bar": { "color": "green", "dur": 5.2 } },
    { "at": "sound", "wave": { "y": 380, "until": "weighs" } },
    { "at": "...", "hero": { "src": "...", "enter": "slideR" } },     // смена героя внутри страницы
    { "at": "...", "diagram": { ... } },
    { "at": "...", "hide": ["#pg3-h0"] },
    { "at": "...", "shot": "close" }
  ],
  "sfx": "whoosh"                    // опц. звук на сам переход страницы
}
```
- `replace: true` у строки — убирает все прежние строки (например, штамп итога вместо заголовка).
- Если герой страницы тот же файл, что и на предыдущей, и `enter` не задан — он не переанимируется (непрерывность).
- Звуки ставятся автоматически по типу входа (таблица в Bible §7) и проходят бюджет; `"sfx": "none"` отключает.

## Схемы
| `type` | Поля |
|---|---|
| `nodes` | `rows: [["C1","1","3","5"],["C2","2","4","6"]]`, `steps: [{at,row,color},{at,select:[0,1]},{at,reset:0}]`, `cy`, `gapX`, `gapY`, `r` |
| `awd` | `front`, `rear`, `label`, `frontLabel`, `rearLabel`, `splitAt` |
| `cyl` | `banks: [3,3]`, `colors: ["blue","green"]`, `stagger`, `block` |
| `slots` | `count`, `labels`, `steps: [{at,idx,color}]`, `y` |
| `vs` | `cols: [{title,sub,value,color,subColor,valueColor,img,valueAt}]` |
| `grid` | `items: [{src,label,color,at}]` (2–4) |
| `relation` | `a: {src}`, `b: {src}`, `bAt`, `color` |
| `flow` | `src` (деталь в центре) |
