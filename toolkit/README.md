# toolkit — конвейер «материалы → готовый ролик»

Реализация [`EDITING_BIBLE.md`](../EDITING_BIBLE.md) поверх HyperFrames (HTML → MP4, кадр-в-кадр детерминированно).

```
toolkit/
  build.mjs              edit.json + words.json  →  index.html + compositions/{stage,captions,narrator}.html
  EDIT_SCHEMA.md         формат монтажного плана
  scripts/
    new-video.sh         раскладывает материалы пользователя в videos/<slug>/ (через ingest.py)
    ingest.py            zip/папки/файлы → озвучка, музыка, фото, текст, звуки по типам; латинские имена.
                         Вырезки: обрезка по альфе, очистка «дымки» (альфа 1–10) и растворение обрезанных теней по краям
    classify_sfx.py      тип звука по имени (RU/EN/DE) или по звуку; import — пополнить общую библиотеку
    make_words.sh        тайминги слов: Whisper + исправление по сценарию, иначе офлайн-выравнивание (DTW)
    words.py             fix (Whisper + сценарий) / dtw (espeak-ng + DTW + паузы, ±0.02–0.1 с) / align (запас, ±0.15 с)
    analyze_audio.py     огибающая голоса (рот), пики SFX, паузы
    make_bg.py           генератор серого «студийного» фона (seed, опц. оттенок)
    make_sfx_kit.sh      запасной набор SFX из шума (только если пользователь не дал свои)
    qa.sh                проверка готового MP4 + контакт-лист
  template/assets/       шрифты, фон, рассказчик: герой пользователя hero_mechanic.png/.json (по умолчанию)
                         и запасной narrator.svg, sfx-kit
  library/sfx/           общая библиотека звуков пользователя (см. library/README.md)
  examples/demo/         smoke-тест всего конвейера (плейсхолдеры, синтетический голос)
```

## Порядок работы над новым роликом

```bash
H="node .claude/skills/hyperframes/scripts/plugin-cli.mjs"
python3 toolkit/scripts/classify_sfx.py import /path/pack.zip  # 0. (один раз) саунд-дизайн → общая библиотека
toolkit/scripts/new-video.sh my-car /path/to/materials ...     # 1. разложить материалы (файлы, папки, zip)
toolkit/scripts/make_words.sh videos/my-car en                 # 2. тайминги слов (de / ru / … — язык озвучки)
# 3. вырезать фон у фото:  (cd videos/my-car && $H remove-background assets/img/car.jpg ...)
# 4. Claude пишет videos/my-car/edit.json по Bible §11 (раскадровка по фразам)
node toolkit/build.mjs videos/my-car                           # 5. сборка (печатает отчёт: страниц, SFX/мин)
(cd videos/my-car && $H check --json)                          # 6. проверка композиции
(cd videos/my-car && $H snapshot --at 0.5,5,12,...)            # 7. посмотреть кадры, править edit.json → 5
(cd videos/my-car && $H render -o renders/my-car.mp4)          # 8. рендер (~4–5 мин на 60 с)
toolkit/scripts/qa.sh videos/my-car/renders/my-car.mp4 videos/my-car/assets/voiceover.wav   # 9. QA
```

## Заметки
- Whisper-модели качаются с `huggingface.co`. Хост добавлен в сеть окружения, но прокси его пока не пропускает,
  поэтому `make_words.sh` сам переходит на офлайн-выравнивание по тексту сценария: espeak-ng произносит каждое
  слово сценария (границы известны точно), DTW по MFCC накладывает синтез на настоящую озвучку, затем знаки
  препинания «пришиваются» к реальным паузам и DTW повторяется внутри каждой фразы. На демо с эталоном:
  средняя ошибка начала слова 0.02 с, максимум 0.13–0.18 с (было 0.14 / 0.59 у энергетического выравнивания).
  Работает для любого языка espeak-ng (de, en, ru, fr, es, it…). Аббревиатуры (AMG, PS, IHI) читаются по буквам.
- Ролик Superb 280 (`videos/superb-280/`): динамичный монтаж v2 — камера по фото, езда на месте, рентген шасси,
  типографика по словам вместо субтитров, персонаж-участник (указывает, реагирует, уходит из кадра), переходы страниц.
- Ролик C43/C450 (`videos/c43-c450/`): немецкая озвучка 95 с, 21 страница, 184 титра, 30 SFX — все проверки `qa.sh` PASS.
- Демо: `node toolkit/build.mjs toolkit/examples/demo` — все проверки `qa.sh` проходят (PASS).
- Рендеры (`renders/`, `*.mp4`) в git не коммитятся.
