# UI reference library

Two things: which games to look at and how to fetch their screens, and what polished UI does where generated UI has a tell. The tells table works on its own, with no pictures.

The screens are not bundled with Tart. Fetch the few games that fit the direction. `~/.tart/ui-refs/library/<look>/<game>/` is a good place to keep them, since every project can reuse it, so look there first. Each folder gets a `sheet.jpg` and a `sources.json` (url and capture date per file). Every cell shows its number (the `NN-` file prefix) and its capture year, orange from two years old. Read the sheet first; open one file only to judge an edge or a stroke weight.

## How fresh it is

- Finished games keep the UI they shipped with, so an old capture is still the real thing: Hades, Hollow Knight, Splatoon 2, Animal Crossing, Hi-Fi Rush, Rollerdrome.
- The Finals (2023 capture) is live, but its red game-show style has held since launch. Trust the style, check current screens before matching a specific layout.
- Live games redesign. A Brawl Stars or Fortnite shot from 2020 shows a UI that no longer exists. Their refs have to be current or they teach a look the game itself dropped.
- Store pages (App Store, Steam) are current but they're marketing: mostly gameplay with slogans over it. Brawl Stars, Clash Royale, Fortnite, Genshin and Overwatch had no menus in their store shots at all.
- For a live game's current menus, find a recent menu tour or update video and pull exact moments with `yt "<url>" --at`. Searching YouTube blind mostly returns clickbait (a Brawl Stars "menu tour" search came back as QR-code videos).

## Getting more

`scripts/ui-refs.py`, in the tart-visual-loop folder, fetches from sources that allow it and builds the numbered, dated sheets. It needs Python with Pillow (`uv run --with pillow python <script>` works too). `yt` also needs `yt-dlp` and `ffmpeg`, and `iig` needs `ffmpeg` for screens stored as clips. If they're missing, use the other sources or ask the user before installing.

| source | command | gives |
|---|---|---|
| interfaceingame.com, one screen across games | `python scripts/ui-refs.py iig screen "Shop" refs/shop --n 16 --since 2024` | real menus; newest first, mostly AAA |
| interfaceingame.com, one game | `python scripts/ui-refs.py iig game "The Bazaar" refs/bazaar` | every screen they captured; warns when the capture is old |
| YouTube, a video you picked | `python scripts/ui-refs.py yt "https://youtu.be/<id>" refs/x --at 0:42,1:15,3:08` | 1080p stills at exact moments: the way to get current live-game menus |
| YouTube, a search | `python scripts/ui-refs.py yt "<game> all menus walkthrough" refs/x --videos 2 --frames 8 --recent` | evenly spaced stills from the newest uploads; prune hard |
| App Store | `python scripts/ui-refs.py appstore "Clash of Clans" refs/coc` | current marketing shots, full size; a few show UI |
| Steam store | `python scripts/ui-refs.py steam "Hades" refs/hades --n 12` | current 1920x1080 marketing shots, mostly gameplay |
| Roblox games | save the game page's store screenshots into the folder, then `python scripts/ui-refs.py sheet refs/x` | the game's store screenshots |
| anything the user drops in | `python scripts/ui-refs.py sheet refs/x` | folds hand-added files into the sheet |

**Game UI Database (gameuidatabase.com) sets `ai-input=no` in robots.txt. Never fetch it.** It's the best index there is, so ask the user to browse it and save screenshots into the refs folder, then run `sheet`.

For the games below use `iig game "<game>"`, or `appstore` for Clash of Clans, Squad Busters and Hearthstone. Delete the key-art, credits and gameplay-only cells afterwards.

## What the polished versions do (and the generated look doesn't)

Read off the games below. These are the rules that `tart-ui` "Not the generic look" and the `audit_ui` checks come from.

| tell in generated UI | what the refs do instead | seen in |
|---|---|---|
| light or white stroke around every rounded box | edges are a **darker** shade of the fill or a gold frame, never a pale rim. A bright outline marks the selected item, once per screen | the-bazaar, ball-x-pit, marvel-rivals (only the picked tile is outlined yellow) |
| one corner radius on everything | corners are a choice per element: cut/beveled frames and round medallions (The Bazaar), slanted panels (Marvel Rivals, Hi-Fi Rush), dead square (The Finals, Rollerdrome, Dispatch, Clair Obscur), organic blobs (Animal Crossing) | the-bazaar, marvel-rivals, the-finals, rollerdrome, hi-fi-rush, animal-crossing |
| depth from nothing, or one soft gradient over the whole box | a **bottom lip** or darker lower edge plus a lighter top, gold trim catching light, hard shadows under props | the-bazaar (Exit/Ready buttons), clash-of-clans (Join Clan, Claim) |
| bold heavy font on every label | heavy or display face only for titles, numbers and button labels. Descriptions are regular weight, smaller | the-bazaar (serif titles, plain body), dispatch, clair-obscur, ball-x-pit |
| flat fill on flat fill at one value | flat fills are fine when the **values step**: background, panel a step off it, tiles another step. The art (items, chests, portraits) carries the rendering | the-bazaar, clash-of-clans, squad-busters |
| every surface a rectangle | arches, ribbons, file folders, book spreads, brushed tags, parallelograms | the-bazaar, dispatch, ball-x-pit, clair-obscur, marvel-rivals, hearthstone |
| accent colour sprayed everywhere | one CTA colour, saved for the action | marvel-rivals (yellow), the-finals (yellow on red), rollerdrome (yellow), the-bazaar (blue Ready) |
| blank background behind the panel | painted smoke vignette, blurred scene behind a dark scrim, a saturated brand-colour stage, or the world itself | clair-obscur, the-finals (red stage), control-resonant, the-bazaar, hollow-knight |
| selection shown as a glowing stroke | a fill swap plus a marker (arrow, notch, ornament) | hi-fi-rush, hollow-knight, clair-obscur |
| everything centred | lists and body text left-aligned on a grid. Centring is for titles and single CTAs | clair-obscur, ball-x-pit, marvel-rivals, the-bazaar |

## The games

| look | game | year | strongest screens | what to take from it |
|---|---|---|---|---|
| chunky-mobile | the-bazaar | 2025 | challenges, prize pass, career, lobby | the current reference for "bold but crafted": gold-trimmed dark-purple panels, serif display titles over plain body, lipped buttons, arch-shaped reward cards, one blue CTA. Closest to what Roblox players expect, without the template look |
| chunky-mobile | clash-of-clans | 2026 | clan map, war, reward path, chat | Supercell's current house style: outlined display text, chunky lipped Claim/Join buttons, green check path, dark translucent side panels |
| chunky-mobile | squad-busters | 2025 | collection grid, mod cards | rarity-coloured portrait tiles with star rows, slanted tilted headers |
| ornate | clair-obscur | 2025 | merchant, character, tutorial, victory | brushed-paint frames and smoke vignettes, small caps serif, almost no boxes: type and ornament carry it |
| ornate | slay-the-spire | 2026 | mode cards, dialog, stats | hand-painted torn-paper plates, ribbon buttons, slight rotation |
| ornate | hearthstone | 2026 | rewards, hero select, packs | physical objects as UI: wood frames, arched portrait plates, gold-rimmed packs |
| ornate | hades | 2020, finished | boon choice, mirror, shop, weapon | gold filigree frames on dark translucent panels, letterspaced small-caps titles, selected row gets the brighter frame |
| ornate | hollow-knight | 2019, finished | video options, main menu, options | no boxes at all: type, ornament dividers and fleur selection markers on a vignette |
| sleek | the-finals | 2023, live | store, contracts, mastery, scoreboard, results | game-show branding: saturated red stage, condensed italic caps, square dark-red cards with thin rules, yellow only for rewards and the CTA, huge numbers. The template look's opposite: no rounding, no rims, loud through colour and type alone |
| sleek | rollerdrome | 2023, finished | results, leaderboard, stage select, dialog | dark slate panels with hairline teal frames, wide geometric caps, one yellow START bar, big letter-grade numerals |
| sleek | control-resonant | 2026 | map, archives, quest log, inventory, upgrades | almost no panels: text and thin rules over a blurred scene, white fill marks the selected row, one cyan accent |
| sleek | pragmata | 2026 | training, status, map, archive | sci-fi blue: thin bright frames, angled header tabs, holographic blueprints, orange for the active objective only |
| sleek | 007-first-light | 2026 | fail screens, gadgets, tutorials, missions | cinematic restraint: tiny letterspaced caps, hairline dividers, photo cards with one gold edge, red smoke backdrop |
| sleek | marvel-rivals | 2024 | team-up, customize, history, achievements | pale slanted panels, italic condensed headings, yellow CTA and yellow selected-tile frame, dense left-aligned lists |
| playful | dispatch | 2026 | review, upgrade, database, episode | office-file folders and paper cards on a dark board, orange CTA, comic portraits in a bottom roster |
| playful | ball-x-pit | 2026 | unlock, blueprint, book, stats | dark plum panels with thin carved frames, hand-lettered display face, a book spread as a menu |
| playful | hi-fi-rush | 2023, finished | difficulty, main menu, shop, categories | comic-book slants, yellow selection bar with an arrow, black panels with red edge accents |
| playful | splatoon-2 | 2019, finished | results, menu tabs | ink-splat shapes, tilted headers, striped panels, tabs that differ in colour per tab |
| playful | animal-crossing | 2020, finished | crafting, inventory, miles | paper textures, dotted leader lines, pill buttons, soft cream palette with one saturated accent |
