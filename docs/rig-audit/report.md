# Greenwood rig audit

Audited 2026-12-14, headless Blender 4.2.5 LTS. Universe `0xe9195753dbf2933d6fd2f71227f900af914428dd`, live `entities.list` read on the day. Read-only toward LOAR and Tripo: every rig was downloaded from its public Firebase URL and inspected locally.

## Counts

| Bucket | Count |
| --- | --- |
| People in Greenwood (live LOAR read) | 107 |
| With a rigged model (`puppet.riggedModelUrl`), all audited | 101 |
| No model, texture, or rig (the 6 named cast) | 6 |
| Rigs with real skinning/deform defects | 6 |
| Rigs with clean weights, rest pose, and deformation | 95 |

Per-character data for all 107 rows (every check's result, height, bone count, failure reasons) is in [results.csv](results.csv). The full 101-sheet contact-sheet set is not committed; regenerate it with `scripts/blender/audit_rig.py` (below). Three representative sheets are in [sheets/](sheets/).

## What the rigs are

Uniform, and uniformly decent. All 101 are the *identical* 41-bone Tripo biped skeleton (same bone names, order, hierarchy), one skinned mesh (~16–19k verts) on one armature, exactly 43 glTF nodes per file:

- Imports clean; one armature; the mesh is bound with an Armature modifier.
- Weights complete: zero unweighted verts, sums ≈ 1, no vertex groups without bones, no left/right cross-weighting, hands/feet/head dominated by their own chains.
- Rest pose upright (hips-to-head within 4° of vertical), feet on the ground.
- Test poses (arms up, mid-stride) deform cleanly on 95 of 101.
- Every file: no animation clips, faces +X, height 0.909–1.00 m (81 exactly 1.00 m; the *unrigged* `modelUrl` is already 1.0 m, so Tripo normalized at generation, not rigging).

## What the audit found in the pipeline, and what happened next

The audit originally ran against this repo at `47e9511`, where **0 of 101 rigs could survive Equip or Fit Check**:

1. **Bone names.** Tripo names (`R_Hand`, `R_Upperarm`, `Spine02`, …) matched none of the names `equip.py` / `fit_check.py` looked for; Equip exited with `No hand bone found` on all 101 (confirmed locally on three rigs).
2. **The importer's helper sphere.** Blender's glTF importer adds a 2 m `Icosphere` bone display shape in the hidden `glTF_not_exported` collection; `body_meshes()` counted it as body, adding a constant phantom overlap (16 pairs in the hand placement) and corrupting the render framing. The GLBs on disk are clean (1 mesh, 43 nodes, verified on all 101).
3. **Arms-up only twisted.** `pose_arms_up()` rotated local Y — a bone's own length axis — so it corkscrewed the arm 137° instead of raising it.
4. **No walk clips.** No Tripo rig ships one, and Fit Check failed clean rigs with `Walk clip missing` (or silently scored the "walk" frame in the rest pose).
5. **1 m bodies vs an absolute bow band.** The 0.55–1.45 m bow band and Equip's fixed hand offsets assumed a ~1.7 m character; the 1.15 m bow was taller than every outlaw.

All five were fixed on `main` in `008a1f6` (bone-name side detection, helper-object dropping, world-space poses, a synthetic stride, and a bow band relative to measured body height). Re-verified locally against current `main` (commit `a7cec6b`, Blender 4.2.5, the `equip.py` + `fit_check.py` in this repo, one run per cached LOAR GLB): **all 101 rigs equip and pass the fit check**, every role included. 100 settle on the auto-fixed back carry on try 2 with zero overlap in every pose — the same hand-then-back pattern Wren's card shows — and Outlaw #003 passes in the hand on try 1. Per-rig outcomes are the `main_equip_fit` column of `results.csv`. `HANDOFF.md` records the same behavior for Wren and spot-checked Outlaws; this recheck confirms it across the whole set.

The one finding the overlap-based fit check cannot see: **six rigs carry real skinning defects** (below). Fit Check passes them — gear placement is fine — but animated poses will tear.

## The six rigs with real skinning defects

Localized edge tearing (>8× stretch, vs ~2–3× on clean rigs) at the shoulder/armpit in the arms-up and/or walk pose. 4 of 20 Friars and 2 of 20 Brawlers; Archers, Rangers, and Rogues are clean. Tripo's auto-skin loses the armpit on wide torsos. If these characters will be animated (not just equipped), they are the only ones worth re-rigging in Tripo.

| Character | LOAR id | Role | arms-up max stretch | walk max stretch |
| --- | --- | --- | --- | --- |
| Outlaw #017 (Brawler, m) | 65c0390b-4037-405d-834c-e2e7238aecc7 | Brawler | 19.7× (0.21% of edges >3×) | 9.8× |
| Outlaw #034 (Friar, m) | d0786c68-6303-4baa-a5ff-70125da17c37 | Friar | 10.8× | ok |
| Outlaw #007 (Friar, m) | cf9cab7c-ab8e-4dc3-aacd-fd26bfa3b7f1 | Friar | ok | 9.2× |
| Outlaw #044 (Friar, f) | 3743f3b6-f021-4fc1-b4d2-d15ec4101deb | Friar | ok | 15.6× |
| Outlaw #003 (Brawler, m) | 5e30f109-7b60-4023-b301-66b6899f7243 | Brawler | 9.1× | ok |
| Outlaw #019 (Friar, m) | aff1d689-e0eb-4482-8082-53d9553a86ef | Friar | 8.4× | 9.1× |

The 6 named cast (Big Tobin, Brother Aldo, Mira Fenn, Sheriff Morcant Vell, Sir Garrick Thorne, Wren Ashby) have no `puppet` block at all — they need the full generate → texture → rig chain, not an audit.

## Contact sheets

Each panel row is: rest pose, arms up, mid-stride, and an arms-up stretch heat map (red = ≥3× edge stretch; magenta, never seen, would be a vertex flying off the bone chain).

Typical clean rig (Outlaw #101, Archer, m):

![typical rig](sheets/typical-outlaw-101-archer-m.png)

Worst arms-up tearing (Outlaw #017, Brawler, m — red armpit/torso in the heat panel):

![worst arms-up](sheets/fail-outlaw-017-brawler-m.png)

Worst walk tearing (Outlaw #044, Friar, f):

![worst walk](sheets/fail-outlaw-044-friar-f.png)

## Rerun the audit

`scripts/blender/audit_rig.py` audits one rig per invocation:

```bash
blender --background --python scripts/blender/audit_rig.py -- \
  --glb character.glb --out-dir ./audit-out --name "Outlaw #101" --id <loar-id>
```

It writes `result.json` (every check) and `sheet.png` (the 4-panel contact sheet). Thresholds are constants at the top of the script. `scripts/blender/rename_bones.py` is the diagnostic used during the audit to rename Tripo bones to the names the scripts expected at the time; it is kept for reruns against other naming schemes.

## About `results.csv`

One row per character (107). The `pipelineBones` and `walkClip` columns record what the *audit-time* scripts (`47e9511`) required, which is why every rigged row fails them; they are kept as the historical finding that led to the `008a1f6` fixes. The `main_equip_fit` column records the current-scripts recheck (`a7cec6b`, local `equip.py` + `fit_check.py`): the try that passed and the result.
