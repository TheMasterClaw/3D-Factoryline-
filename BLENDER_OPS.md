# Blender ops

Factory Droids own the Blender stage: `scripts/blender/equip.py` and `scripts/blender/fit_check.py`. This file is their standing brief. A human decides what ships; a Droid keeps the fit check honest, measures every change, and looks for better methods.

## The scoreboard

`npm run bench` runs every case in `bench/corpus.json` through `equip.py` and `fit_check.py` on local Blender. It spends no Tripo, Sandbox, or Factory credits. It needs Blender 5.2 LTS on `PATH` (or `BLENDER_BIN`) and takes about 90 seconds.

Each case ends **clean**, **suspect**, **fail**, or **error**. A suspect case passed the fit check, but the evidence behind the pass is weak:

- **Blank contact sheet.** Under 1% of a final render is visible, so a reviewer cannot see the fit.
- **Odd scale.** The body measures outside 0.5–2.5 m. Every sizing rule is a ratio of height, so a unit mistake goes unnoticed.
- **Resized gear.** The auto-fix changed the gear's length by more than 1.5×.
- **Bow rules on other gear.** The report calls a sword a bow, so the rules that judged it were written for bows.
- **Gear out of sight.** In every view the gear is either behind the body (under 25% of it unblocked) or draws nothing (under 0.05% of the frame), so a reviewer cannot see where it sits. `bench/blender/gear_visibility.py` measures this from the shipped GLB with the fit check's own cameras, and names any material with alpha under 0.05.

Results go to `public/bench/` and show at `/bench` in the app. `npm run bench` compares the new run with `public/bench/baseline.json` and exits 1 when a case gets worse: clean to suspect, pass to fail, more trust flags on a suspect case, more tries, or more overlap. A suspect pass that now fails is listed for review instead (`?` lines): it does not fail the run, but the pull request must say why the new fail is right.

The bench's own helpers live in `bench/blender/`, not `scripts/blender/`, so a run only counts as dirty when the shipped scripts change.

## How a Droid works a change

1. Run `npm run bench -- --label "before: <what you are about to change>"` on the branch you start from.
2. Change `equip.py` or `fit_check.py`. Keep each pull request to one idea.
3. Run `npm run bench -- --label "<what changed>"`. It must exit 0.
4. Open a pull request against `main`. In it, put the before/after table from both runs (status, tries, overlap first → final, gap) and the contact sheets of every case that changed status.
5. If every case is the same or better, add `--set-baseline` to that run and commit the new `public/bench/baseline.json` in the same pull request. Never move the baseline to hide a regression.

A rule that makes a suspect case fail outright is progress: an honest fail beats a false pass.

## Grow the test set

Whenever a real character breaks the fit check in a new way, add a case to `bench/corpus.json` that shows that failure, with one line on why it is there. Use CC0 or LOAR-owned meshes only, list them in `CREDITS.md`, and keep each file under 5 MB.

## Open findings (baseline 20261214-000816)

2 of 5 cases are clean, 3 are suspect, and none passes on try 1. Every case leans on the back-carry auto-fix.

- **knight-bow, knight-sword, ranger-sword: clear materials.** `assets/sources/knight.glb` and `sword.glb` declare every material `alphaMode: MASK` with base-color alpha 0. By the glTF spec that is fully cut out, so the knight's renders are blank and the sword draws nothing, yet the fit check passes all three. Generated meshes can ship the same exporter mistake. Decide whether the fit check should treat an all-clear mesh as opaque before rendering (and say so in the report), fail it, or both. Fixing this should clear the blank-sheet and gear-out-of-sight flags; the bench will show it.
- **knight-bow, knight-sword: scale.** The knight is 5.6 m tall in its own units. Decide whether the fit check should normalise or reject bodies at an odd scale.
- **knight-sword.** The back-carry fix sizes any gear as a bow (0.62× height), so it stretched a 0.94 m sword to 3.5 m.
- **ranger-sword, knight-sword.** The issue text and fixes say "bow" for a sword. Sword rules (length range, carry position on the hip or back) do not exist yet.
- **All cases.** Equip's hand placement clips the torso every time (32 to 916 triangle pairs on try 1). An Equip that gets try 1 right would halve fit-check time.

## Research backlog

Before proposing a technique, try it against the test set and bring the numbers.

- Grip placement from the hand's finger bones instead of a fixed offset.
- Signed-distance or convex-hull clearance instead of counting overlapping triangle pairs.
- Real clips from the rig (idle, walk, run, draw) instead of synthetic poses, sampled at several frames.
- Gear-specific carry slots: bow on the back, sword on the hip, quiver on the back.
- glTF importer and exporter changes in each Blender LTS release. Check the release notes when the Sandbox snapshot's Blender changes.
- Material and unit sanity on import: alpha, scale, and the direction the model faces.
