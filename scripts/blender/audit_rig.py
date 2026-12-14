"""Headless rig audit for Greenwood characters.

  blender --background --python audit_rig.py -- \
    --glb rig.glb --out-dir ./out/<id> [--name "Outlaw #001"] [--id <loar id>] [--no-render]

Writes <out-dir>/result.json and, unless --no-render, <out-dir>/sheet.png
(front view, left to right: rest, arms up, walk, arms-up stretch heat map).

Rig quality is judged with bones resolved by role (Tripo, Mixamo, Rigify and
UE-style names). Pipeline readiness is judged with the exact bone names and
clip names scripts/blender/equip.py and fit_check.py look for.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

# --- thresholds -------------------------------------------------------------
HEIGHT_RANGE = (1.2, 2.3)          # metres
GROUND_TOL = 0.03                  # fraction of height: lowest vertex vs z=0
UPRIGHT_DOT = 0.9                  # hips->head vs +Z
WEIGHT_SUM_TOL = 0.01
WEIGHT_SUM_BAD_FRAC = 0.001        # >0.1% of verts off by >0.01 fails
CROSS_SIDE_FRAC = 0.005            # >0.5% of clearly-lateral verts pulled by the other side
REGION_STRONG_W = 0.8              # dominant weight that counts as hard misweighting
REGION_STRONG_FRAC = 0.02          # >2% of a region strongly misweighted fails
EDGE_TEAR_RATIO = 3.0              # posed/rest edge length that counts as torn
EDGE_TEAR_FRAC = 0.002             # >0.2% torn edges fails a pose
EDGE_MAX_RATIO = 8.0               # any single edge stretched more than this fails
FLY_FRAC = 0.001                   # >0.1% flying verts fails a pose
FOLLOW_ERR = 0.05                  # fraction of height: extremity vert vs its bone's rigid motion
FOLLOW_BAD_FRAC = 0.02

# Names the shipping scripts accept, copied from scripts/blender/*.py.
EQUIP_HAND_CANDIDATES = ["hand_r", "Hand_R", "Palm.R", "mixamorig:RightHand", "RightHand"]
FIT_ALLOWED_BONES = {"hand_r", "hand_l", "spine_03", "spine_02", "Palm.R", "Palm.L"}
FIT_ARMS_UP_BONES = ("upperarm_l", "upperarm_r", "UpperArm.L", "UpperArm.R")
FIT_BACK_BONES = ("spine_03", "spine_02", "Torso", "Spine")

ROLE_CANDIDATES = {
    "hand_r": ["hand_r", "Hand_R", "Palm.R", "R_Hand", "mixamorig:RightHand", "RightHand", "hand.R", "Hand.R"],
    "hand_l": ["hand_l", "Hand_L", "Palm.L", "L_Hand", "mixamorig:LeftHand", "LeftHand", "hand.L", "Hand.L"],
    "upperarm_r": ["upperarm_r", "UpperArm.R", "R_Upperarm", "mixamorig:RightArm", "RightArm", "upper_arm.R"],
    "upperarm_l": ["upperarm_l", "UpperArm.L", "L_Upperarm", "mixamorig:LeftArm", "LeftArm", "upper_arm.L"],
    "forearm_r": ["lowerarm_r", "Forearm.R", "R_Forearm", "mixamorig:RightForeArm", "RightForeArm", "forearm.R"],
    "forearm_l": ["lowerarm_l", "Forearm.L", "L_Forearm", "mixamorig:LeftForeArm", "LeftForeArm", "forearm.L"],
    "thigh_r": ["thigh_r", "Thigh.R", "R_Thigh", "mixamorig:RightUpLeg", "RightUpLeg", "thigh.R", "UpperLeg.R"],
    "thigh_l": ["thigh_l", "Thigh.L", "L_Thigh", "mixamorig:LeftUpLeg", "LeftUpLeg", "thigh.L", "UpperLeg.L"],
    "calf_r": ["calf_r", "Shin.R", "R_Calf", "mixamorig:RightLeg", "RightLeg", "shin.R", "LowerLeg.R"],
    "calf_l": ["calf_l", "Shin.L", "L_Calf", "mixamorig:LeftLeg", "LeftLeg", "shin.L", "LowerLeg.L"],
    "foot_r": ["foot_r", "Foot.R", "R_Foot", "mixamorig:RightFoot", "RightFoot", "foot.R"],
    "foot_l": ["foot_l", "Foot.L", "L_Foot", "mixamorig:LeftFoot", "LeftFoot", "foot.L"],
    "head": ["Head", "head", "mixamorig:Head"],
    "hips": ["pelvis", "Hips", "Hip", "Pelvis", "mixamorig:Hips", "hips", "Root"],
    "spine_top": ["spine_03", "Spine02", "Chest", "spine_02", "mixamorig:Spine2", "Spine2", "chest", "Torso", "Spine"],
}


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--glb", required=True)
    p.add_argument("--out-dir", required=True)
    p.add_argument("--name", default="")
    p.add_argument("--id", default="")
    p.add_argument("--no-render", action="store_true")
    return p.parse_args(argv)


def v3(v):
    return [round(float(x), 4) for x in v]


# --- scene inspection ---------------------------------------------------------

def resolve_roles(arm):
    names = {b.name for b in arm.data.bones}
    roles = {}
    for role, cands in ROLE_CANDIDATES.items():
        roles[role] = next((c for c in cands if c in names), None)
    return roles


def equip_pick(arm):
    """Same lookup as equip.py pick_bone() for a bow with no --bone."""
    names = {b.name for b in arm.data.bones}
    for n in EQUIP_HAND_CANDIDATES:
        if n in names:
            return n
    for b in arm.data.bones:
        low = b.name.lower()
        if "hand" in low and low.endswith("r"):
            return b.name
    return None


def mesh_arrays(obj, evaluated=False):
    if evaluated:
        dg = bpy.context.evaluated_depsgraph_get()
        ev = obj.evaluated_get(dg)
        me = ev.to_mesh()
        mw = np.array(ev.matrix_world)
    else:
        me = obj.data
        mw = np.array(obj.matrix_world)
    n = len(me.vertices)
    co = np.empty(n * 3, dtype=np.float64)
    me.vertices.foreach_get("co", co)
    co = co.reshape(n, 3)
    co = co @ mw[:3, :3].T + mw[:3, 3]
    if evaluated:
        ev.to_mesh_clear()
    return co


def edges_of(obj):
    me = obj.data
    e = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get("vertices", e)
    return e.reshape(-1, 2)


def seg_dist(points, a, b):
    """Distance from each point (N,3) to each segment a[i]-b[i] (B,3) -> (N,B)."""
    ab = b - a
    denom = np.maximum((ab * ab).sum(1), 1e-12)
    ap = points[:, None, :] - a[None, :, :]
    t = np.clip((ap * ab[None]).sum(2) / denom[None], 0, 1)
    proj = a[None] + t[..., None] * ab[None]
    return np.linalg.norm(points[:, None, :] - proj, axis=2), t


def bone_segments(arm, names, posed):
    mw = arm.matrix_world
    heads, tails = [], []
    for n in names:
        if posed:
            pb = arm.pose.bones[n]
            heads.append(mw @ pb.head)
            tails.append(mw @ pb.tail)
        else:
            b = arm.data.bones[n]
            heads.append(mw @ b.head_local)
            tails.append(mw @ b.tail_local)
    return np.array(heads), np.array(tails)


# --- posing -------------------------------------------------------------------

def clear_pose(arm):
    if arm.animation_data:
        arm.animation_data.action = None
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0)
        pb.scale = (1, 1, 1)
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = (1, 0, 0, 0)
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()


def rotate_world(arm, bone_name, axis_world, angle):
    if not bone_name or angle == 0:
        return
    pb = arm.pose.bones[bone_name]
    inv = arm.matrix_world.to_3x3().inverted()
    axis = (inv @ Vector(axis_world)).normalized()
    pivot = pb.head.copy()
    rot = Matrix.Translation(pivot) @ Matrix.Rotation(angle, 4, axis) @ Matrix.Translation(-pivot)
    pb.matrix = rot @ pb.matrix
    bpy.context.view_layer.update()


def bone_dir(arm, name):
    pb = arm.pose.bones[name]
    mw = arm.matrix_world
    return ((mw @ pb.tail) - (mw @ pb.head)).normalized()


def pose_arms_up(arm, roles, frame):
    """Raise both upper arms to about 20 degrees off vertical, out to the side."""
    clear_pose(arm)
    up = Vector((0, 0, 1))
    for side in ("l", "r"):
        name = roles.get(f"upperarm_{side}")
        if not name:
            continue
        d = bone_dir(arm, name)
        out = Vector((d.x, d.y, 0))
        if out.length < 1e-3:
            out = frame["left"] if side == "l" else -frame["left"]
        out.normalize()
        target = (up * math.cos(math.radians(20)) + out * math.sin(math.radians(20))).normalized()
        axis = d.cross(target)
        if axis.length < 1e-6:
            continue
        rotate_world(arm, name, axis, d.angle(target))
    return "arms raised to 20 deg off vertical"


def pose_walk(arm, roles, frame):
    """Use a walk/jog clip if the file has one, else a synthetic mid-stride pose."""
    clear_pose(arm)
    for act in bpy.data.actions:
        low = act.name.lower()
        if "walk" in low or "jog" in low:
            if arm.animation_data is None:
                arm.animation_data_create()
            arm.animation_data.action = act
            s, e = act.frame_range
            bpy.context.scene.frame_set(int(s + (e - s) * 0.35))
            bpy.context.view_layer.update()
            return f"clip {act.name}"
    f = frame["forward"]
    down = Vector((0, 0, -1))

    def swing(name, toward, deg):
        if not name:
            return
        d = bone_dir(arm, name)
        axis = d.cross(toward)
        if axis.length < 1e-6:
            return
        rotate_world(arm, name, axis, math.radians(deg))

    # Arms down to the sides first (T-pose -> relaxed), then swing.
    for side in ("l", "r"):
        n = roles.get(f"upperarm_{side}")
        if n:
            d = bone_dir(arm, n)
            ang = max(0.0, d.angle(down) - math.radians(15))
            axis = d.cross(down)
            if axis.length > 1e-6:
                rotate_world(arm, n, axis, ang)
    swing(roles.get("thigh_l"), f, 30)
    swing(roles.get("calf_l"), -f, 15)
    swing(roles.get("thigh_r"), -f, 25)
    swing(roles.get("calf_r"), -f, 50)
    swing(roles.get("upperarm_r"), f, 25)
    swing(roles.get("forearm_r"), f, 30)
    swing(roles.get("upperarm_l"), -f, 25)
    if roles.get("spine_top"):
        rotate_world(arm, roles["spine_top"], Vector((0, 0, 1)), math.radians(10))
    return "synthetic mid-stride (no walk/jog clip in file)"


def pose_fitcheck_twist(arm, roles, frame):
    """fit_check.py pose_arms_up() applied to the role-mapped upper arms.

    fit_check sets rotation_euler = (0, +-2.4, 0). Local Y is the bone's own
    length axis in Blender, so this twists the arm instead of raising it.
    """
    clear_pose(arm)
    for side, lift in (("l", -2.4), ("r", 2.4)):
        name = roles.get(f"upperarm_{side}")
        if not name:
            continue
        pb = arm.pose.bones[name]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((0.0, lift, 0.0))
    bpy.context.view_layer.update()
    return "fit_check.py arms-up rotation on mapped bones"


# --- metrics ------------------------------------------------------------------

def deform_metrics(arm, body, rest_co, edges, deform_bones, height, regions, rest_bone_mats):
    posed = mesh_arrays(body, evaluated=True)
    rl = np.linalg.norm(rest_co[edges[:, 0]] - rest_co[edges[:, 1]], axis=1)
    pl = np.linalg.norm(posed[edges[:, 0]] - posed[edges[:, 1]], axis=1)
    valid = rl > 1e-6
    ratio = np.ones_like(rl)
    ratio[valid] = pl[valid] / rl[valid]
    torn = ratio > EDGE_TEAR_RATIO
    a0, b0 = bone_segments(arm, deform_bones, posed=False)
    a1, b1 = bone_segments(arm, deform_bones, posed=True)
    d0 = np.empty(len(rest_co))
    d1 = np.empty(len(rest_co))
    for s in range(0, len(rest_co), 4096):
        d0[s:s + 4096] = seg_dist(rest_co[s:s + 4096], a0, b0)[0].min(1)
        d1[s:s + 4096] = seg_dist(posed[s:s + 4096], a1, b1)[0].min(1)
    flying = d1 > np.maximum(2.5 * d0, d0 + 0.08 * height)
    follow = {}
    for region, (bone, idx) in regions.items():
        if not len(idx):
            continue
        m = np.array(arm.matrix_world @ arm.pose.bones[bone].matrix @ rest_bone_mats[bone].inverted())
        expect = rest_co[idx] @ m[:3, :3].T + m[:3, 3]
        err = np.linalg.norm(posed[idx] - expect, axis=1)
        follow[region] = round(float((err > FOLLOW_ERR * height).mean()), 4)
    bad_follow = {k: v for k, v in follow.items() if v > FOLLOW_BAD_FRAC}
    passed = (torn.mean() <= EDGE_TEAR_FRAC and ratio.max() <= EDGE_MAX_RATIO
              and flying.mean() <= FLY_FRAC and not bad_follow)
    reasons = []
    if torn.mean() > EDGE_TEAR_FRAC:
        reasons.append(f"{torn.mean() * 100:.2f}% of edges stretched >{EDGE_TEAR_RATIO:g}x")
    if ratio.max() > EDGE_MAX_RATIO:
        reasons.append(f"max edge stretch {ratio.max():.1f}x")
    if flying.mean() > FLY_FRAC:
        reasons.append(f"{flying.mean() * 100:.2f}% of verts fly off the bone chain (max {d1.max():.2f}m from a bone)")
    for k, v in bad_follow.items():
        reasons.append(f"{v * 100:.1f}% of {k} verts do not follow the {k} bone")
    lo, hi = posed.min(0), posed.max(0)
    heat = np.zeros(len(rest_co))
    np.maximum.at(heat, edges[:, 0], ratio)
    np.maximum.at(heat, edges[:, 1], ratio)
    return {
        "pass": bool(passed),
        "reasons": reasons,
        "edgeStretchMax": round(float(ratio.max()), 3),
        "edgeStretchP999": round(float(np.percentile(ratio, 99.9)), 3),
        "edgesTornFrac": round(float(torn.mean()), 5),
        "flyingFrac": round(float(flying.mean()), 5),
        "flyingMaxDistM": round(float(d1.max()), 3),
        "followBadFrac": follow,
        "posedExtentM": v3(hi - lo),
    }, heat, flying


# --- rendering ---------------------------------------------------------------

def setup_render(res=(300, 400)):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "TEXTURE"
    if scene.world is None:
        scene.world = bpy.data.worlds.new("AuditWorld")
    scene.world.color = (0.08, 0.1, 0.09)


def place_camera(frame, center, size):
    scene = bpy.context.scene
    cam = scene.camera
    if cam is None:
        data = bpy.data.cameras.new("AuditCam")
        data.type = "ORTHO"
        cam = bpy.data.objects.new("AuditCam", data)
        scene.collection.objects.link(cam)
        scene.camera = cam
    cam.data.ortho_scale = size
    loc = center + frame["forward"] * (size * 3)
    cam.location = loc
    cam.rotation_euler = (center - loc).to_track_quat("-Z", "Y").to_euler()


def render_to(path):
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def stitch(paths, out_path):
    imgs = []
    for p in paths:
        im = bpy.data.images.load(str(p))
        w, h = im.size
        px = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(px)
        imgs.append(px.reshape(h, w, 4))
        bpy.data.images.remove(im)
    gap = np.ones((imgs[0].shape[0], 4, 4), dtype=np.float32)
    parts = []
    for i, im in enumerate(imgs):
        if i:
            parts.append(gap)
        parts.append(im)
    sheet = np.concatenate(parts, axis=1)
    h, w = sheet.shape[:2]
    out = bpy.data.images.new("sheet", w, h, alpha=False)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = str(out_path)
    out.file_format = "PNG"
    out.save()
    for p in paths:
        Path(p).unlink(missing_ok=True)


# --- main -----------------------------------------------------------------------

def main():
    args = parse_args()
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    res = {"name": args.name, "id": args.id, "glb": args.glb, "checks": {}, "notes": []}
    checks = res["checks"]

    def save():
        res["seconds"] = round(time.time() - t0, 1)
        (out / "result.json").write_text(json.dumps(res, indent=1))

    bpy.ops.wm.read_factory_settings(use_empty=True)
    try:
        bpy.ops.import_scene.gltf(filepath=args.glb)
        checks["load"] = {"pass": True}
    except Exception as exc:  # noqa: BLE001
        checks["load"] = {"pass": False, "reasons": [f"glTF import failed: {exc}"]}
        save()
        return

    # Armature and skinning.
    arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    real = [a for a in arms if len(a.data.bones) >= 10]
    checks["armature"] = {
        "pass": len(real) == 1,
        "armatures": [(a.name, len(a.data.bones)) for a in arms],
        "reasons": [] if len(real) == 1 else [f"{len(real)} armatures with 10+ bones (want exactly 1)"],
    }
    if not arms:
        save()
        return
    arm = max(arms, key=lambda a: len(a.data.bones))
    res["boneCount"] = len(arm.data.bones)
    res["bones"] = [b.name for b in arm.data.bones]
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    skinned = [o for o in meshes if any(m.type == "ARMATURE" and m.object == arm for m in o.modifiers)]
    stray = [o for o in meshes if o not in skinned]
    res["meshes"] = [{
        "name": o.name, "verts": len(o.data.vertices), "skinned": o in skinned,
        "vertexGroups": len(o.vertex_groups),
        "center": v3(sum((o.matrix_world @ Vector(c) for c in o.bound_box), Vector()) / 8),
        "size": v3(o.dimensions),
    } for o in meshes]
    body = max(meshes, key=lambda o: len(o.data.vertices)) if meshes else None
    reasons = []
    if body is None:
        reasons.append("no mesh in file")
    elif body not in skinned:
        reasons.append(f"largest mesh {body.name} has no Armature modifier bound to {arm.name}")
    checks["skinned"] = {"pass": not reasons, "reasons": reasons,
                         "skinnedMeshes": [o.name for o in skinned],
                         "strayMeshes": [f"{o.name} ({len(o.data.vertices)} verts, unskinned)" for o in stray]}
    if stray:
        res["notes"].append("Unskinned extra mesh(es): " + ", ".join(checks["skinned"]["strayMeshes"]) +
                            ". fit_check.py counts every non-gear mesh as body.")
    if reasons:
        save()
        return

    roles = resolve_roles(arm)
    res["roles"] = roles
    missing_roles = [r for r, n in roles.items() if n is None]

    # Exact names the shipping scripts need.
    bone_names = {b.name for b in arm.data.bones}
    pick = equip_pick(arm)
    back = next((n for n in FIT_BACK_BONES if n in bone_names), None)
    arms_up_found = [n for n in FIT_ARMS_UP_BONES if n in bone_names]
    pr = []
    if pick is None:
        pr.append("equip.py finds no hand bone (wants hand_r / Hand_R / Palm.R / mixamorig:RightHand / RightHand) and exits")
    elif pick not in FIT_ALLOWED_BONES:
        pr.append(f"equip.py would use {pick}, which fit_check.py rejects (allows hand_r, hand_l, Palm.R, Palm.L, spine_02, spine_03)")
    if back is None:
        pr.append("no spine_03 / spine_02 / Torso / Spine, so fit_check.py auto-fix 1 (re-parent to back) cannot run")
    elif back not in FIT_ALLOWED_BONES:
        pr.append(f"fit_check.py auto-fix would re-parent to {back}, which its own bone check rejects")
    if len(arms_up_found) < 2:
        pr.append("no upperarm_l/r or UpperArm.L/R, so fit_check.py arms-up pose is a no-op")
    if "Head" not in bone_names and "head" not in bone_names:
        pr.append("no Head/head bone for fit_check.py facing")
    checks["pipelineBones"] = {"pass": not pr, "reasons": pr, "equipPick": pick, "fitBackBone": back,
                               "fitArmsUpBones": arms_up_found}
    walk = [a.name for a in bpy.data.actions if "walk" in a.name.lower() or "jog" in a.name.lower()]
    res["actions"] = [a.name for a in bpy.data.actions]
    checks["walkClip"] = {"pass": bool(walk), "clips": walk,
                          "reasons": [] if walk else [f"no walk/jog action (file has {len(bpy.data.actions)} actions); fit_check.py fails with 'Walk clip missing'"]}

    clear_pose(arm)
    mw = arm.matrix_world
    rest_co = mesh_arrays(body, evaluated=False)
    all_rest = np.concatenate([mesh_arrays(o) for o in skinned])
    lo, hi = all_rest.min(0), all_rest.max(0)
    height = float(hi[2] - lo[2])
    res["heightM"] = round(height, 3)
    res["bboxMin"], res["bboxMax"] = v3(lo), v3(hi)

    # Rest pose: upright, grounded, facing.
    rr = []
    head_b = roles.get("head")
    hips_b = roles.get("hips") if roles.get("hips") != "Root" else None
    hips_b = hips_b or roles.get("hips")
    upright_dot = None
    if head_b and hips_b:
        hp = mw @ arm.data.bones[hips_b].head_local
        hd = mw @ arm.data.bones[head_b].head_local
        upright_dot = (hd - hp).normalized().dot(Vector((0, 0, 1)))
        if upright_dot < UPRIGHT_DOT:
            rr.append(f"hips-to-head not vertical (dot {upright_dot:.2f})")
    else:
        rr.append("cannot find hips/head bones")
    if abs(lo[2]) > GROUND_TOL * max(height, 1e-3):
        rr.append(f"lowest vertex at z={lo[2]:.3f}m, not on the ground")
    foot_z = [float((mw @ arm.data.bones[roles[k]].head_local).z) for k in ("foot_l", "foot_r") if roles.get(k)]
    if foot_z and max(foot_z) - lo[2] > 0.12 * height:
        rr.append(f"foot bones sit {max(foot_z) - lo[2]:.2f}m above the sole")
    frame = {"left": Vector((1, 0, 0)), "forward": Vector((0, -1, 0))}
    facing_lr = facing_toe = None
    if roles.get("upperarm_l") and roles.get("upperarm_r"):
        left = (mw @ arm.data.bones[roles["upperarm_l"]].head_local) - (mw @ arm.data.bones[roles["upperarm_r"]].head_local)
        left.z = 0
        if left.length > 1e-4:
            left.normalize()
            facing_lr = Vector((0, 0, 1)).cross(-left).normalized()
            frame = {"left": left, "forward": facing_lr}
    toes = []
    for k in ("foot_l", "foot_r"):
        n = roles.get(k)
        if n:
            b = arm.data.bones[n]
            tip = b.children[0].tail_local if b.children else b.tail_local
            d = (mw @ tip) - (mw @ b.head_local)
            d.z = 0
            if d.length > 1e-4:
                toes.append(d.normalized())
    if toes:
        facing_toe = (sum(toes, Vector()) / len(toes)).normalized()

    def axis_label(v):
        if v is None:
            return None
        i = int(np.argmax(np.abs(v[:])))
        return ("+" if v[i] > 0 else "-") + "XYZ"[i]

    res["facing"] = axis_label(facing_lr)
    res["facingFromToes"] = axis_label(facing_toe)
    if facing_lr is not None and facing_toe is not None and facing_lr.dot(facing_toe) < 0.5:
        rr.append(f"left/right bone sides imply facing {axis_label(facing_lr)} but toes point {axis_label(facing_toe)} (L/R mirrored?)")
    if facing_lr is not None and facing_lr.dot(Vector((0, -1, 0))) < 0.7:
        res["notes"].append(f"Faces {res['facing']}, not -Y; fit_check.py renders its 'front' view from -Y.")
    tpose = None
    if roles.get("upperarm_l"):
        d = (arm.data.bones[roles["upperarm_l"]].tail_local - arm.data.bones[roles["upperarm_l"]].head_local).normalized()
        tpose = round(math.degrees(math.asin(max(-1, min(1, d.z)))), 1)
    res["upperArmElevationDeg"] = tpose
    checks["restPose"] = {"pass": not rr, "reasons": rr, "uprightDot": round(upright_dot, 3) if upright_dot else None}
    checks["scale"] = {"pass": HEIGHT_RANGE[0] <= height <= HEIGHT_RANGE[1],
                       "reasons": [] if HEIGHT_RANGE[0] <= height <= HEIGHT_RANGE[1] else
                       [f"height {height:.2f}m outside {HEIGHT_RANGE[0]}-{HEIGHT_RANGE[1]}m"]}

    # Weights.
    wr = []
    gnames = {g.index: g.name for g in body.vertex_groups}
    orphan_groups = sorted(n for n in gnames.values() if n not in bone_names)
    deform = [b.name for b in arm.data.bones if b.use_deform and b.name in set(gnames.values())]
    bidx = {n: i for i, n in enumerate(deform)}
    W = np.zeros((len(body.data.vertices), max(len(deform), 1)), dtype=np.float32)
    raw_sum = np.zeros(len(body.data.vertices), dtype=np.float32)
    for v in body.data.vertices:
        for g in v.groups:
            n = gnames.get(g.group)
            raw_sum[v.index] += g.weight
            if n in bidx:
                W[v.index, bidx[n]] += g.weight
    wsum = W.sum(1)
    zero = int((wsum <= 1e-6).sum())
    off = float((np.abs(wsum - 1) > WEIGHT_SUM_TOL).mean())
    if zero:
        wr.append(f"{zero} verts have no bone weight")
    if orphan_groups:
        wr.append(f"vertex groups with no bone: {', '.join(orphan_groups[:8])}")
    if off > WEIGHT_SUM_BAD_FRAC:
        wr.append(f"{off * 100:.2f}% of verts have weights summing away from 1")
    unused = sorted(b.name for b in arm.data.bones if b.name not in bidx or W[:, bidx[b.name]].max() <= 1e-6)
    dom = W.argmax(1)
    # Side by geometry: lateral offset from the body midline along 'left'.
    left = frame["left"]
    mid = Vector(((lo + hi) / 2).tolist())
    lat = (rest_co - np.array(mid)) @ np.array(left)
    bone_lat = np.array([(((mw @ arm.data.bones[n].head_local) - mid).dot(left)) for n in deform])
    left_bones = bone_lat > 0.02 * height
    right_bones = bone_lat < -0.02 * height
    lmask = lat > 0.08 * height
    rmask = lat < -0.08 * height
    cross_l = (W[lmask][:, right_bones].sum(1) > 0.25) if lmask.any() else np.zeros(0, bool)
    cross_r = (W[rmask][:, left_bones].sum(1) > 0.25) if rmask.any() else np.zeros(0, bool)
    cross = float(np.concatenate([cross_l, cross_r]).mean()) if (lmask.any() or rmask.any()) else 0.0
    if cross > CROSS_SIDE_FRAC:
        wr.append(f"{cross * 100:.2f}% of left/right verts weighted >25% to the other side's bones")

    # Regions that must follow one chain: hands, head, feet.
    rest_bone_mats = {b.name: (mw @ b.matrix_local) for b in arm.data.bones}
    a0, b0 = bone_segments(arm, deform, posed=False)
    nearest = np.empty(len(rest_co), dtype=np.int64)
    tpar = np.empty(len(rest_co))
    for s in range(0, len(rest_co), 4096):
        dd, tt = seg_dist(rest_co[s:s + 4096], a0, b0)
        k = dd.argmin(1)
        nearest[s:s + 4096] = k
        tpar[s:s + 4096] = tt[np.arange(len(k)), k]

    def chain(name):
        b = arm.data.bones[name]
        return {b.name} | {c.name for c in b.children_recursive}

    regions, region_dom = {}, {}
    spec = {"hand_r": ("hand_r", "forearm_r"), "hand_l": ("hand_l", "forearm_l"),
            "head": ("head", "head"), "foot_r": ("foot_r", "calf_r"), "foot_l": ("foot_l", "calf_l")}
    for region, (role, chain_role) in spec.items():
        bn, cn = roles.get(role), roles.get(chain_role)
        if not bn or bn not in bidx:
            continue
        idx = np.where((nearest == bidx[bn]) & (tpar > 0.3))[0]
        regions[region] = (bn, idx)
        if not len(idx):
            continue
        allowed = chain(cn or bn)
        if region == "head":
            # Allow the neck chain between the head and the top spine bone.
            b = arm.data.bones[bn].parent
            while b is not None and b.name != roles.get("spine_top"):
                allowed.add(b.name)
                b = b.parent
        domw = W[idx].max(1)
        outside = np.array([deform[d] not in allowed for d in dom[idx]])
        region_dom[region] = round(float((~outside).mean()), 4)
        strong = outside & (domw >= REGION_STRONG_W)
        if strong.mean() > REGION_STRONG_FRAC:
            counts = {}
            for d in dom[idx][strong]:
                counts[deform[d]] = counts.get(deform[d], 0) + 1
            top = max(counts, key=counts.get)
            wr.append(f"{strong.mean() * 100:.1f}% of {region} verts weighted >={REGION_STRONG_W} to {top} (outside the {region} chain)")
    checks["weights"] = {"pass": not wr, "reasons": wr, "zeroWeightVerts": zero, "sumOffFrac": round(off, 5),
                         "rawSumMax": round(float(raw_sum.max()), 3), "orphanGroups": orphan_groups,
                         "unweightedBones": unused, "crossSideFrac": round(cross, 5), "regionOwnChain": region_dom,
                         "regionStrongMisweightW": REGION_STRONG_W,
                         "maxInfluences": int((W > 1e-4).sum(1).max())}

    # Test poses.
    edges = edges_of(body)
    heats = {}
    for key, fn in (("armsUp", pose_arms_up), ("walk", pose_walk), ("fitCheckTwist", pose_fitcheck_twist)):
        how = fn(arm, roles, frame)
        m, heat, fly = deform_metrics(arm, body, rest_co, edges, deform, height, regions, rest_bone_mats)
        m["pose"] = how
        checks["deform_" + key] = m
        heats[key] = (heat, fly)
    clear_pose(arm)
    # fitCheckTwist is informational: it reproduces a fit_check.py pose bug, not a rig defect.
    checks["deform_fitCheckTwist"]["informational"] = True

    graded = ["load", "armature", "skinned", "weights", "restPose", "scale", "deform_armsUp", "deform_walk"]
    res["rigQualityPass"] = all(checks[k]["pass"] for k in graded)
    res["pipelineReadyPass"] = checks["pipelineBones"]["pass"] and checks["walkClip"]["pass"]
    res["pass"] = res["rigQualityPass"] and res["pipelineReadyPass"]
    res["missingRoles"] = missing_roles
    save()

    if args.no_render:
        return
    try:
        setup_render()
        pose_arms_up(arm, roles, frame)
        posed = mesh_arrays(body, evaluated=True)
        plo = np.minimum(posed.min(0), lo)
        phi = np.maximum(posed.max(0), hi)
        center = Vector(((plo + phi) / 2).tolist())
        size = float(max(phi[2] - plo[2], abs((phi - plo) @ np.array(left)))) * 1.08
        place_camera(frame, center, size)
        shots = []
        for tag, fn in (("rest", None), ("armsup", pose_arms_up), ("walk", pose_walk)):
            clear_pose(arm)
            if fn:
                fn(arm, roles, frame)
            p = out / f"_{tag}.png"
            render_to(p)
            shots.append(p)
        # Heat map of the arms-up pose: grey <=1.5x stretch, red >=3x, magenta = flying vertex.
        heat, fly = heats["armsUp"]
        t = np.clip((heat - 1.5) / 1.5, 0, 1)
        col = np.stack([0.75 + 0.25 * t, 0.75 * (1 - t), 0.75 * (1 - t), np.ones_like(t)], 1)
        col[fly] = (1, 0, 1, 1)
        attr = body.data.color_attributes.new("audit_heat", "FLOAT_COLOR", "POINT")
        attr.data.foreach_set("color", col.astype(np.float32).ravel())
        body.data.color_attributes.active_color = attr
        bpy.context.scene.display.shading.color_type = "VERTEX"
        pose_arms_up(arm, roles, frame)
        p = out / "_heat.png"
        render_to(p)
        shots.append(p)
        stitch(shots, out / "sheet.png")
        res["sheet"] = "sheet.png"
    except Exception as exc:  # noqa: BLE001
        res["notes"].append(f"render failed: {exc}")
    save()


if __name__ == "__main__":
    main()
