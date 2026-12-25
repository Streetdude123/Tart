---
name: tart-styling
description: Roblox UI stylesheets with Tart. StyleSheet, StyleRule, selectors, tokens, themes, the tart.Style helper, inspect_style for rules that do nothing, and screenshot_ui. Use when building or debugging UI styling.
---

# Stylesheets

Read [roblox-styling.md](references/roblox-styling.md) for the full grammar: selectors, queries, which properties each class can style, the CSS map and the Style Editor layout. In the [tart-ui](../tart-ui/SKILL.md#design-module) layout the theme is one module, `ReplicatedStorage.Design`, which stories and controllers link and never rebuild. In a game with its own sheets, use those.

`tart.Style` in `run_luau` has `Check`, `Apply` and `Selector` for writing rules, and `Read` for seeing what they did.

## Writing rules

```lua
local sheet = Instance.new("StyleSheet")
sheet:SetAttribute("Accent", Color3.fromRGB(90, 140, 255)) -- a token
local rule = Instance.new("StyleRule")
tart.Style.Selector(rule, "TextButton")
tart.Style.Apply(rule, "TextButton", { BackgroundColor3 = "$Accent", TextSize = 18 })
rule.Parent = sheet
local link = Instance.new("StyleLink")
link.StyleSheet = sheet
link.Parent = screenGui
```

- Selectors: class, `.Tag` (CollectionService), `#Name`, `:Hover`, `:Press`, `@StyleQuery`, joined by `>` (child) and `>>` (descendant). Nested StyleRules merge selectors: `TextButton` inside `.Card` is `.Card TextButton`, a TextButton tagged Card; write `>> TextButton` for one inside it. Compound selectors work (`TextLabel.Center`, `.Tab.Active > .Marker`).
- Other states (selected tab, active panel) are tags you add and remove.
- Tokens are StyleSheet attributes. Keep tokens in one sheet and rules in another, joined by `StyleDerive`. Swapping attributes reskins everything.
- `SetPropertyTransition(property, tweenInfo)` is the CSS transition.
- `::UICorner`, `::UIStroke`, `::UIGradient`, `::UIPadding` and `::UIShadow` spawn phantom children from a rule. `GetStyled` finds a named one only by all of it: `"::UIStroke #Outer"`.
- **Precedence:** a direct value beats every rule. Among rules, higher `StyleRule.Priority` wins. Roblox's docs promise nothing for a more specific selector, so give state rules explicit priorities (hover 1, active 2).

## Silent failures

- **A StyleLink on a tree not yet in StarterGui never resolves.** Parent the ScreenGui, then the link (Parent before `StyleSheet`), then `tart.Drawn()` before any `GetStyled` read.
- **`SetProperties` silently ignores properties the class lacks.** `tart.Style.Apply` returns the refused names and `Check` does the same without applying. Abstract classes like `GuiObject` can't be checked.
- **`SelectorError` is never surfaced.** `tart.Style.Selector` returns it, or nil.
- **Plain property reads never see styled values.** Use `GetStyled("Prop")` or `tart.Style.Read(instance, {...})`. Only computed properties (`AbsoluteSize`, `TextBounds`) reflect styling.
- **A direct value equal to the class default counts as unset**, so class rules take it. Needing a default against a class rule means its own rule (`TextLabel.Center`).
- **A rule value equal to the class default can arrive empty in a playtest**, while the edit view shows it. Prefer non-default values. Otherwise re-set it with `rule:SetProperty` from a LocalScript at startup.
- **Whole sheets copied from edit into play are lossy** (plates lost `SliceCenter`/`ScaleType`). The client always builds its own (`Design.Build()` checks `RunService:IsRunning()`).
- **Team Create reverts StyleSheet deletes and renames**, plus every sheet made within ~1s. Only add sheets in edit mode and repoint links ([why](../tart-ui/references/ui-labs-internals.md)).
- **`.Name` is a tag, `#Name` is the name.** First move when a rule does nothing: `GetTags()`.
- **A transition can bake its value into the instance.** Replacing a rule with `SetPropertyTransition` on a live sheet can leave the tweened value set directly, and then no rule can change it. Reset the property to its class default. This is behind "I fixed it and it broke again".

## Debugging a rule that does nothing

`inspect_style root=<path> properties=[...]` does the whole checklist in one call. Name a single property to also see the rules that don't fit. Use `context=client` when edit and play disagree.

It matches class, tags and name only. A rule it lists may still miss because of an ancestor (`>`, `>>`), a state or a query. If a listed rule has no effect, give the same selector `Rotation = 5`: if that applies, it's a precedence fight; if not, it's the selector.

## Live edits vs regenerating

Live patching causes the bake-in trap and half-applied states. Beyond a one-property check, change the generator and rerun it so the tree is exactly what the source says. Probe live, fix in the file.

## Looking at it

`screenshot_ui` and `mount_story` draw the tree themselves, so they work in edit and need no playtest. Unless the reply says `rendered via rur-native`:
- Boxes, strokes, gradients, corners, rotation and clipping are exact.
- Text is a bitmap font. Check overflow with `TextFits`, and judge fonts and baselines in `capture_view`.
- **9-slice is not drawn.** A plate you uploaded is stretched over its box, so its corners look wrong here and right in the game.
- Images this machine didn't publish with `upload_image` are tinted placeholders, and ViewportFrames are labelled boxes.
- Uncovered viewport is a grey checker, and the text names the empty edges. Put a full-size backdrop behind a fixed stage.
- `UIShadow` and text outlines are left out.

For the real pixels, use `capture_view context=client` in a playtest. With `devices=["desktop","phone","tablet"]` it shows the player's view on each in one picture ([limits](../tart-ui/SKILL.md#the-loop)).

## Fonts

- Never Arimo Legacy (`LegacyArimo`, `Enum.Font.Legacy`/`LegacyArial`). Plain Arimo is fine.
- Avoid the clichés: Zekton, PressStart2P, Michroma, Orbitron-style wide futurism, and default SourceSans/Gotham/BuilderSans for anything themed.
- A wrong family name falls back silently. Creator Store fonts load by id (`Font.fromId`).
- The bundled families (`rbxasset://fonts/families/<Name>.json`): AccanthisADFStd, AmaticSC, Arimo, Balthazar, Bangers, BuilderExtended [300-800], BuilderMono [300/400/700], BuilderSans, ComicNeueAngular, Creepster, DenkOne, Fondamento, FredokaOne, GrenzeGotisch, Guru, HighwayGothic, Inconsolata, IndieFlower, JosefinSans, Jura [300-700], Kalam, LuckiestGuy, Merriweather, Michroma, Montserrat, Nunito, Oswald, PatrickHand, PermanentMarker, PressStart2P, Roboto, RobotoCondensed, RobotoMono, RomanAntique, Sarpanch, SourceSansPro, SpecialElite, TitilliumWeb [200-900], Ubuntu, Zekton.
- Montserrat, BuilderMono and BuilderExtended have no Enum: `Font.new(path, weight)` only.
- Good pairings: Jura SemiBold + BuilderMono, TitilliumWeb + Inconsolata, BuilderExtended for wide headers.
- Condensed to wide swaps grow text ~30%. Run a `TextFits` sweep after.

## Alignment

Check it with numbers: print `AbsolutePosition.Y + AbsoluteSize.Y / 2` for every label, icon and bar in a row, and make the centres equal.
- Pick each bar's centreline once and derive every child's Y from it.
- Mixed TextSizes centred on one Y don't share a baseline. Nudge the smaller ~2px down or bottom-align both.
- Centre a text stack as a group next to a big icon, not piece by piece.
- Underlines in the same bar sit on one line.
- Equal centres aren't equal baselines across fonts (BuilderMono caps sit high, Jura's low). After the numeric pass, nudge 2–3px and confirm in Studio.
- Re-check after any font swap. Glyph width moves ink, not frames.
- A fixed stage under `UIScale` lands on fractional pixels when anchor-centred. Use 1/20 scale steps and `UDim2.fromOffset(floor(...))`.
- `GetStyled` sees a rule change once Studio has drawn a frame, and a window in the background draws only every fourth `task.wait()`. Call `tart.Drawn()` before probing; the UI tools wait by themselves.

## Edit view vs playtest

1. **A stale client.** PlayerGui is copied at spawn, so restart the playtest before debugging a mismatch.
2. **A controller older than its generator.** Diff the live script Source against the generator before assuming a workaround failed.
3. **A default-valued rule** ([Silent failures](#silent-failures)). It only shows in play, so a rule isn't verified until seen in a fresh playtest.

Every generator edit is followed by a rerun, or a matching live patch to both instances and controller Source, and then a playtest restart before judging.
