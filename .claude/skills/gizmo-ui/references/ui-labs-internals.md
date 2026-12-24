# UI Labs internals and past traps

Read this when something works in `mount_story` but not in UI Labs, or Design sheets misbehave.

## How UI Labs runs a story

The hot reloader doesn't `require`. It `loadstring`s the story with `script` set, and its `require` does the same for every dependency (Vide, UILabs, Make, Design), fresh per mount and cached only within it. String requires like `"./root"` resolve too. `mount_story` mirrors this (`newLoader` in Tools/MountStory).

- **Module state is per mount.** A rebuilt sheet would leave the widget's StyleLink pointing at a destroyed one and the story grey. So `Design.Build()` in edit mode adopts the live sheet when its `Signature` attribute (a hash of tokens, themes and rules) matches, and `Design.Link` repoints existing links.
- **Team Create reverts destroyed or renamed StyleSheets**, plus every StyleSheet created within about a second of it. There's no traceback, only "Parent property is locked" warnings. Folders are fine. So Design never destroys or renames a sheet in edit mode: a changed source builds a new trio beside the old one and moves the `DesignLink`-tagged links. Old trios stay until the place reopens.
- **Deleting a TokenSheet or theme by hand** leaves `"$Cyan"` strings nothing resolves ("Unable to cast string to Color3", all grey). `Build()` checks both derives still reach a sheet with tokens (`intact`) before adopting. Manual fix: clear the `Signature` attribute.
- **A running game builds its own sheet.** Adopting the edit copy in a playtest broke 9-slice plates (SliceCenter/ScaleType didn't survive the copy). It's the same lossy-copy family as gizmo-styling's default-valued rule.
- **`UIPageLayout` drops its scroll offset** when its container rescales, and a ScreenGui reports 800x600 on its first frame. The controller snaps back (`TweenTime = 0`, `JumpTo(current)`) a frame after each `AbsoluteSize` change. `JumpTo` in the frame pages were added lands wrong.

## Lessons

- **Rojo can't author StyleRule properties** (`PropertiesSerialize` is opaque), so Design builds at runtime. It lives in `src/design/` mapped to `ReplicatedStorage.Design`, not `src/shared/`, or it appears twice.
- **stylua splits `Component({...}).Parent = page`.** Put the instance in a local first.
- **Vide's `source<T>` type doesn't survive the wally wrapper.** Components declare `type Source<T> = () -> T`.
- **luau-lsp fails on heterogeneous array types.** Type rows as `{ { any } }` and annotate on read.
- `src/client/UI/design/` (spec + svg) syncs in as instances. Harmless; `$ignoreUnknownInstances` if it matters.
- **Controls that "sometimes" didn't update** were read with `()` at the top of `story` and baked at mount. A bare effect around a springing component errors "cannot create a new reactive scope inside another reactive scope". Use effect + nested root + cleanup.
- **Grey and unstyled in UI Labs but fine in game** means no StyleLink in the widget. `Design.Link(target)` at the top of every story, idempotent per LayerCollector.
