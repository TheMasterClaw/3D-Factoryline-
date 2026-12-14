# 3D test suite

Pass/fail tests for the Blender stage: rig handling, Equip, Fit check, renders, and the GLB and `report.json` the app reads. Needs only `python3` and Blender 4.0 or later. No npm, no API keys, no credits.

```bash
sudo apt-get install -y blender python3-numpy   # if Blender is missing
python3 tests/3d/run_suite.py                     # offline suite, about 75 seconds
python3 tests/3d/run_suite.py --live 3            # plus 3 real Greenwood rigs from LOAR (needs network)
python3 tests/3d/run_suite.py --only loar         # cases whose id contains "loar"
```

It exits 1 if any check fails, and writes `tests/3d/out/SUMMARY.md` (a table to paste into a reply or pull request), `summary.json`, and each case's logs, `report.json`, and renders.

## What it covers

- **Rig conventions.** `make_rig.py` builds a small skinned humanoid in Blender with the bone names of each rig family the app meets: Unreal (`hand_r`, `spine_03`), Mixamo with and without the `mixamorig:` prefix (Tripo's mixamo spec), LOAR puppets (`R_Hand`, `Spine02`), and Rigify (`hand.R`, `spine.003`). Equip must pick the right hand, and the fit check must end in a pass.
- **Scale.** 1.2 m and 2.3 m bodies: the bow must scale with the body (0.35x to 0.8x of height).
- **Walk clip.** One rig carries a `Walk` action; the others use the synthetic stride.
- **Refusals.** No hand bone, no armature, and no gear must each fail with a clear message and write no output.
- **Wren.** The CC0 stand-in in `public/models/` must still match `public/fitcheck/wren/report.json`.
- **Report contract.** On every run: `ship` equals `pass`, `needsHuman` is its opposite, 1 to 3 numbered tries, a pass means zero overlap in idle, arms-up, and walk with no issues, a pass writes a valid `equipped-pass.glb` (and a fail writes none), every try has front, side, and back renders, and the final renders are not blank (at least 1% of pixels are not background).
- **Live (`--live N`).** Downloads N rigged characters from LOAR and runs the same contract checks. Real rigs are not required to pass; the result is reported.

`npm run bench` (see `BLENDER_OPS.md`) is the separate quality scoreboard on real meshes. This suite answers "is anything broken"; the bench answers "is the fit check getting better".

## Known failure

`rig-rigify` fails today: the back-carry auto-fix only looks for spine bones by fixed names (`BACK_BONES` in `scripts/blender/fit_check.py`), and Rigify's `spine.003` is not one of them, so the bow stays in the hand and clips. The test stays red until the fit check finds a back bone on any rig.
