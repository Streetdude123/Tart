---
name: tart-visual-loop
description: Reference-driven review for Roblox UI and icons with Tart. Collect references, agree measurable criteria, render each pass and compare it with the chosen reference. Use with tart-ui, tart-icons and tart-polish when iterating on how an interface or icon looks.
---

# Visual quality loop

Make changes with [tart-ui](../tart-ui/SKILL.md) or [tart-icons](../tart-icons/SKILL.md), and judge each pass against the picked images and the spec's numbers. The user picks references and direction and sees every check-in.

## Pick the size first

Say the tier out loud, then run all of it. When unsure, take the bigger one.

| tier | what counts | what runs |
|---|---|---|
| tweak | recolor, nudge, resize one thing already approved | one framed render next to the main ref, shown to the user |
| medium | a new icon or single panel | short interview, refs, spec, passes with critique and score log |
| big | a full screen or an icon set | everything below |

## Grill first

Interview the user in short rounds, recommended answer first, before searching or building. Use your question tool if you have one, and a grilling skill if one is installed. Never build on a guessed gap. Cover:
- What the player does with it, and what they notice first.
- Phone or desktop first, screen placement, how long it's visible.
- Their own references (pictures, games, links, sketches). Theirs outrank anything found.
- "Like X" (same family) or "match X" (as close to 1:1 as possible).
- Must-haves and must-nots.
- Budget: texture limits, mobile performance, transition time.
- Which picture they'll judge sign-off against.

If the game has a design document (often `docs/GDD.md`), style answers go into it. Don't re-ask what it already answers.

## Dig up reference

More reference is the cheapest quality there is.
1. **Search wide in one turn**: the thing itself, real photos, other games' versions, concept art, the user's style words, varied wording. Aim for 15+ candidates (big) or 8+ (medium). Stop early only when searches repeat.
2. **Sources:** for UI, read [ui-library.md](references/ui-library.md) first. It says which sources allow fetching, how `scripts/ui-refs.py` (in this guide's folder) gets them, and what good games do instead of the generic look. For icons: interface screenshots, icon collections, photos of the objects.
3. **Save to disk** in `refs/` in your scratch folder, with each file's URL and purpose (`ui-refs.py` keeps the URLs in `sources.json`). An image that can't be downloaded isn't reference.
4. **The user picks.** Show a numbered mood board grouped by direction, as a page or as the `sheet.jpg` files. The user picks the keepers and one **main ref**. Never pick for them.

A style section in the game's design document is reference too, and the new piece must match it.

## Spec

Before any build code, turn the picked refs into numbers in `refs/spec.md`:
- proportions as ratios
- palette as sampled hex values with rough area share
- counts of repeated details (icons, dividers, rows)
- UI: padding, radius and text size as a share of screen height, items per row
- UI **depth model** per element type (panel, button, tab, tile, tag): how it gets depth (plate, lip, gradient, drop shadow, none), its outline colour relative to fill and thickness, text weight levels, the 2–3 radius sizes, and the one CTA colour. Where one of these is a number `audit_ui` checks (`tart.help("audit_ui")` names them), write down the limit too
- the checkable interview answers (size, budget, required states)

Get the user's yes on the spec before building. "Looks similar" is a feeling, the spec is a checklist.

## Blockout gate

Big tier only. Make 2–3 grey layout-only versions and show them side by side with the main ref. The user picks one or mixes parts. Polishing the wrong idea is the most expensive mistake.

## The loop

The user starts the passes. Once refs, spec and blockout are done, stop and ask. If your harness has a `/goal` command, hand them a ready-to-paste line naming the refs folder, spec, score log and stop rules. If not, state the same stop rules and wait for their yes.

```
/goal last line of refs/passes/scores.jsonl has every score 8+ against refs/ and refs/spec.md; or 2 passes in a row with no visible change; or 2 passes done since last check-in, then show me render vs main ref
```

Each turn is one pass. Start the next when the last is judged, not on a timer.

1. **Build** with the matching guide.
2. **Render in the ref's framing.**
   - A whole screen: in a playtest, `capture_view maxSide=1920`, the player's view, to set beside the ref. Then `capture_view devices=["desktop","phone"]` for both in one smaller picture ([how, and its limits](../tart-ui/SKILL.md#the-loop)).
   - One component: `mount_story`, with `size=[w,h]` for a small one. Its text and plates are approximate ([what it draws](../tart-styling/SKILL.md#looking-at-it)), so don't have fonts or plates scored from it.
   - An icon: the tart-icons workflow.

   The reply names the file. Copy it into `refs/passes/` with the pass number, then make the **grayscale** copy (if key parts don't stand out without colour, the values are wrong) and the **phone** copy (what most players see) with [pass-sheet.py](../tart-polish/SKILL.md#capturing).
3. **UI: audit** against the spec's limits ([how](../tart-ui/SKILL.md#the-loop)). Every FAIL goes to the top of step 7's list. Don't spend a critique on a pass that fails the audit.
4. **Fresh-eyes critique.** Medium and big work use tart-polish's [critic panel](../tart-polish/SKILL.md#critic-panel). With no subagents to spawn, score the pass yourself with [critique-prompt.md](references/critique-prompt.md) and say in the log that it wasn't blind.
5. **Log the score** in `refs/passes/scores.jsonl`. The revert, plateau and check-in rules read this file, not your memory.
6. **Never keep a worse pass.** If the total is below the best logged pass, revert the source to it, log the revert, and try a different fix.
7. **Fix one kind at a time.** Merge audit fails, critique and your own spec check into one ranked list. The order is always silhouette, proportions, colour and material, craft, detail. Fix only the top item's kind so the next score says whether it helped.

Keep going until it reads as the reference: as close to 1:1 for "match", same family for "like".

### Score log

```json
{"pass":3,"render":"pass-03.png","coldRead":"a shop panel, look at the selected item","silhouette":7,"proportions":6,"palette":8,"detail":5,"feel":6,"craft":7,"total":39,"fixed":"proportions","kept":true,"note":"item grid is 15% narrower than the spec"}
```
- `total` sums the six scores.
- `fixed` is the one kind changed. `kept` is false when reverted, and the next pass builds on the best kept one.
- Plateau: the last two kept totals are within 1 and the renders look the same.
- Check-in due: 2 passes logged since the last `"checkin":true` line.

## Check-ins

Every 2 passes, and whenever the cold read gets the purpose wrong, show the latest render next to the main ref (plus grayscale and phone copies for big work), the score trend, and the top 3 remaining differences with the next fix. Then ask: keep going, change plan, or done. Log the answer as `"checkin":true` with a `note`.

## When to stop

- **Plateau:** two passes with no visible difference means the approach is stuck. Switch technique or check in. Don't keep nudging numbers.
- **Done:** every score on the last kept line is 8+ and another pass wouldn't visibly change anything. Hand back the final render next to the main ref, the score trend and any spec items you couldn't hit, then wait for sign-off.

## UI specifically

- Collect the same screen (shop, inventory, HUD) from at least 5 games, plus 2–3 general styles that could fit.
- At least half the refs come from shipped non-Roblox games. Most Roblox simulator UI *is* the generic look.
- Check each ref's year. A live game's UI from two years ago is usually gone, so get current captures (`yt <url> --at`).
- The user picks the style direction before the main ref.
- Check every pass at the smallest and largest sizes the mount code's clamps allow, besides phone and desktop.
- Judge anything animated from [filmstrips](../tart-polish/SKILL.md#capturing), not stills.

## Match the look, don't copy

"1:1" means matching quality, proportions and feel. Real objects and the user's own designs can be matched exactly. Other games' assets, icons and layouts are matched in style but stay original, never traced or rebuilt piece for piece.

## Keep what worked

When a loop finds a useful layout rule, a question that would have saved a pass, or a better critique prompt, put it in the game's design document or agent notes. In the Tart repo, add it to the matching guide.
