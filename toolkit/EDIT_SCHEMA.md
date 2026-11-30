# edit.json — схема монтажного плана

`edit.json` пишет Claude для каждого ролика по правилам [`EDITING_BIBLE.md`](../EDITING_BIBLE.md).
`node toolkit/build.mjs <video_dir>` превращает его в HyperFrames-проект. Пример: [`examples/demo/edit.json`](examples/demo/edit.json).

## Время (`at`)
- строка-фраза из озвучки: `"same gearbox"` — первое совпадение (слово через дефис можно назвать его первой частью: `"4MOTION"` находит «4MOTION-Allradantrieb») (без учёта регистра и пунктуации) после начала страницы
  (для `pages[].at` — после предыдущей страницы);
- сдвиг: `"same gearbox +0.2"`, `"310 -0.1"` (пробел перед знаком);
- `"#42"` — индекс слова в `words.json`; `"t:12.5"` или число `12.5` — абсолютные секунды.

## Корень
```jsonc
{
  "words": "words.json",
  "audio": {
    "voiceover": "assets/voiceover.wav",      // обязательно; длина ролика = длине озвучки
    "music": "assets/music.mp3",              // опц.; без поля берётся assets/music.* сам; false — без музыки
    "musicVolume": 0.1, "musicStart": 12.0,   // опц.
    "sfxDir": "assets/sfx",                   // свои звуки ролика (по умолчанию assets/sfx); тип — по имени или по звуку
    "library": true,                          // false — не брать звуки из toolkit/library/sfx
    "sfxPerMin": 19,                          // бюджет плотности SFX
    "sfxTarget": { "whoosh": -9 },            // уровень удара типа относительно речи, дБ (Bible §10)
    "sfxGain": 0,                             // общий сдвиг всех эффектов, дБ
    "sfxVolume": { "whoosh": 0.32 },          // жёсткая громкость типа (отключает авто-уровень)
    "riser": true                             // false — не подводить riser к первому удару
  },
  // по умолчанию — герой пользователя (assets/narrator/hero_mechanic.json); "svg" — запасной дудл
  "narrator": { "type": "image" | "svg" | "video" | "none", "src": "...",
                "face": { "mouth": [x, y, width], "eyes": [[x, y, r], [x, y, r]], "skin": "#f4f4f4", "line": 6 } },
  "narratorShots": { "wide": {"x":0,"y":0,"s":0.78,"r":0} },   // опц. подстройка планов
  "style": { "colors": {"yellow":"#FFDD33"}, "background": "assets/bg/studio-grey.png", "headlineTop": 200, "captionY": 1000 },
  "seed": 1337,
  "captions": "off" | "all",            // по умолчанию off: ключевые слова типографикой (reveal "words"), не субтитры
  "pages": [ ... ]
}
```

## Страница (`pages[]`) — контекст одного заголовка, 2.3–3.5 с
```jsonc
{
  "at": "Under the hood",            // начало страницы (hard cut)
  "shot": "intro|wide|medium|close|left|right|peek|hidden",   // план рассказчика (на смене страницы — резкая смена)
  "react": "hop|nod|shake|lean",     // реакция персонажа в начале страницы
  "in": "iris|zoomIn|up" | { "type": "iris", "x": 540, "y": 700 },   // как страница появляется
  "out": "zoom|whipL|whipR|drop|fade",                               // как страница уходит (последние 0.2 с)
  "lines": [                          // стек заголовков сверху
    { "text": "3.2L V6", "color": "yellow|blue|green|red|crimson|white|orange", "size": "xxl|xl|l|m|s|xs",
      "reveal": "type|shine|pop|stamp|count|words|cut", "at": "3.2", "sfx": "none|whoosh|pop|..." }
  ],
  "hero": { "src": "assets/img/engine.png", "fit": "car|engine|logo|part|tall|full", "box": [880, 520],
            "enter": "pop|zoom|slideR|slideL|drive|driveR|drop|rise|cut", "cy": 690, "cx": 540,
            "push": 1.035 | false, "pan": 40,
            "card": true,                   // фото С фоном: белая рамка + обводка + тень + наклон −1.5°
            // машина в движении (Bible §7): enter "whip|whipR|zoomBlur" тоже доступны
            "lines": true, "squat": true,   // линии скорости и «клевок» при въезде (по умолчанию вкл. для drive/whip/slide)
            "dust": true, "shake": true,    // пыль из-под колёс и тряска кадра при остановке
            "wheels": [[0.22, 0.78, 0.09], [0.80, 0.78, 0.09]], // колёса: доли картинки [x, y, радиус/ширину]
            "spin": 900, "rolling": false,  // градусы вращения колёс за въезд / катиться всё время
            "turn": 540,                    // повернуть всю картинку (колесо) за время показа
            "sweep": true | "слово",        // блик по кузову после въезда или на слове
            "idle": true | { "at": "wecken" },  // дрожь «на холостых» (+ звук engine, если есть), можно с нужного слова
            "cam": [ { "fx": 0.775, "fy": 0.45, "z": 2.3, "dy": -260 },                       // камера по фото: точка (fx,fy) в центр
                     { "at": "Skoda", "fx": 0.5, "fy": 0.5, "z": 0.92, "dy": -250, "dur": 1.1, "ease": "power3.inOut", "sfx": "whoosh" } ],
            "clip": true,                   // обрезать по боксу (для камеры по вырезке — бокс [1080,1920])
            "tilt": { "ry": 9, "rx": 2, "pan": 14 },   // 3D-наклон + встречный сдвиг картинки (параллакс)
            "driving": { "at": "...", "until": "...", "dir": 1, "rear": [0.12, 0.66], "bob": 5, "arcs": true },  // езда на месте
            "exit": { "type": "driveOff|whipOut|zoomOut|up|fade", "at": "los", "dir": 1 } },                  // уход внутри страницы
  "logo": { "src": "assets/img/logo.png", "at": "...", "until": "..." },   // падает над героем, улетает к until
  "diagram": { "type": "nodes|awd|cyl|slots|vs|grid|relation|flow", ... },  // вместо героя
  "add": [                            // события внутри страницы, по словам
    { "at": "310", "line": { "text": "310 HP", "color": "blue", "size": "xl", "reveal": "pop", "replace": true } },
    { "at": "intake", "part": { "src": "assets/img/intake.png", "x": 300, "y": 720, "w": 220, "h": 160, "rot": -6,
                                "from": "top|left|right|bottom|pop", "label": "COLD AIR", "until": "..." } },
    { "at": "doors", "box": { "x": 330, "y": 620, "w": 420, "h": 200, "color": "yellow", "until": "..." } },
    { "at": "badge", "box": { "img": [0.72, 0.40, 0.82, 0.46] } },          // рамка по долям КАРТИНКИ героя
    { "at": "supercharger", "arrow": { "x1": 860, "y1": 470, "x2": 640, "y2": 600, "color": "blue", "label": "EATON" } },
    { "at": "rear axle", "arrow": { "x1": 1000, "y1": 500, "to": [0.715, 0.30], "label": "67 %" } }, // наконечник на точке картинки
    { "at": "Aufkleber", "lens": { "fx": 0.77, "fy": 0.43, "x": 880, "y": 600, "r": 150, "zoom": 2.8 } }, // лупа на деталь
    { "at": "keine Pumpe", "tag": { "text": "Keine Pumpe", "x": 880, "y": 800, "color": "red", "size": 44, "rot": 6 } },
    { "at": "gestrichen", "strike": { "line": 1, "color": "red" } },        // зачеркнуть строку заголовка №1
    { "at": "Taxi", "part": { "src": "assets/img/taxi_sign.png", "img": [0.47, 0.035], "w": 230, "h": 135, "from": "top" } }, // деталь, пришпиленная к точке картинки героя (табличка на крышу)
    { "at": "abonniert", "subscribe": { "text": "Abonnieren", "done": "Abonniert", "y": 845, "click": "Kanal", "until": "..." } }, // CTA: кнопка + рука нажимает на слове click
    { "at": "denken", "bubble": { "text": "Nur ein Diesel-Taxi…", "x": 560, "y": 300, "w": 760, "h": 150, "tail": "left|right", "size": 64 } }, // облачко: мысли, комментарии
    { "at": "Golf", "line": { "text": "ein [Golf R]", "color": "white", "emColor": "yellow", "size": "l", "reveal": "words" } }, // по словам, [ключевое] крупнее
    { "at": "Uber", "point": { "img": [0.55, 0.42], "until": "..." } },   // персонаж указывает стрелкой (img — точка героя, или x/y)
    { "at": "Witz", "react": "hop" },                                      // реакция персонажа: hop | nod | shake | lean
    { "at": "Golf", "part": { "src": "assets/img/golf_r.png", "x": 300, "y": 650, "w": 540, "h": 290, "suck": "verschluckt", "to": [540, 780] } }, // деталь «засасывается»
    { "at": "Boom", "shake": { "dur": 0.24, "amp": 16, "rot": 1.2 } },       // тряска кадра (у stamp — автоматически)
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
  Любому элементу можно задать звук явно: `"sfx": "whoosh|swish|pop|click|type|impact|ding|riser|shift|engine"`
  (например `"shift"` на смену блока про коробку, `"ding"` на цену, `"engine"` на звук мотора).
- Схема страницы (`diagram`) рисуется ПОД элементами `add` — детали, теги и стрелки всегда поверх неё.
- Аннотации с `img`/`to`/`lens` привязываются к герою, который на экране в этот момент (последняя смена героя ≤ `at`).
  Координаты — доли картинки (0..1), поэтому не зависят от размера и положения героя. Для точной рамки
  на детали героя ставьте `"push": false` (без медленного наезда).

## Схемы
| `type` | Поля |
|---|---|
| `nodes` | `rows: [["C1","1","3","5"],["C2","2","4","6"]]`, `steps: [{at,row,color},{at,select:[0,1]},{at,reset:0}]`, `cy`, `gapX`, `gapY`, `r` |
| `awd` | `front`, `rear`, `label`, `frontLabel`, `rearLabel`, `splitAt`, `pct: false` (подписи без процентов — когда распределение переменное, как у Haldex/4MOTION) |
| `cyl` | `banks: [3,3]`, `colors: ["blue","green"]`, `stagger`, `block`, `gap` (px между рядами), `vee` (° развала — V-двигатель спереди), `label` |
| `slots` | `count`, `labels`, `steps: [{at,idx,color}]`, `y` |
| `vs` | `cols: [{title,sub,value,color,subColor,valueColor,img,valueAt}]` |
| `grid` | `items: [{src,label,color,at,card,labelSize}]` (2–4), `size: [w,h]` ячейки |
| `relation` | `a: {src,label,card}`, `b: {src,label,card}`, `bAt`, `color`, `size: [w,h]`, `sign: "="` (знак вместо стрелки), `vertical: true` + `gap` (A над B) |
| `chassis` | `cy`, `scale` (1.2), `pre: ["engine","gearbox"]`, `steps: [{at, badge, color}, {at, do: "awd"|"spin"|"engine"|"gearbox"|"fwd"}, {at, hideBadge: true}]` |
| `flow` | `src` (деталь в центре) |
