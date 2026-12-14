"""Builds a small rigged humanoid GLB for the 3D test suite.

  blender --background --python tests/3d/make_rig.py -- --scheme loar --out rig.glb
      [--height 1.8] [--no-hands] [--no-armature] [--walk-clip]

The body is a few boxes and cylinders, rigidly skinned to an armature whose bone
names follow one rig convention (UE, Mixamo, Tripo's Mixamo spec, LOAR, Rigify).
It stands on the floor in a T-pose, facing -Y (Blender front), left side on +X,
so it looks like the rigs equip.py and fit_check.py meet in production.
Works on Blender 4.0 and later.
"""

import argparse
import math
import sys

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector

# role -> bone name, per rig convention. None means the rig has no such bone.
ROLES = [
    "root", "hips", "spine1", "spine2", "spine3", "neck", "head",
    "upperarm_l", "forearm_l", "hand_l", "upperarm_r", "forearm_r", "hand_r",
    "thigh_l", "shin_l", "foot_l", "thigh_r", "shin_r", "foot_r",
]

SCHEMES = {
    # Unreal mannequin.
    "ue": {
        "root": "root", "hips": "pelvis", "spine1": "spine_01", "spine2": "spine_02", "spine3": "spine_03",
        "neck": "neck_01", "head": "head",
        "upperarm_l": "upperarm_l", "forearm_l": "lowerarm_l", "hand_l": "hand_l",
        "upperarm_r": "upperarm_r", "forearm_r": "lowerarm_r", "hand_r": "hand_r",
        "thigh_l": "thigh_l", "shin_l": "calf_l", "foot_l": "foot_l",
        "thigh_r": "thigh_r", "shin_r": "calf_r", "foot_r": "foot_r",
    },
    # Mixamo with its namespace prefix.
    "mixamo": {
        "root": None, "hips": "mixamorig:Hips", "spine1": "mixamorig:Spine", "spine2": "mixamorig:Spine1",
        "spine3": "mixamorig:Spine2", "neck": "mixamorig:Neck", "head": "mixamorig:Head",
        "upperarm_l": "mixamorig:LeftArm", "forearm_l": "mixamorig:LeftForeArm", "hand_l": "mixamorig:LeftHand",
        "upperarm_r": "mixamorig:RightArm", "forearm_r": "mixamorig:RightForeArm", "hand_r": "mixamorig:RightHand",
        "thigh_l": "mixamorig:LeftUpLeg", "shin_l": "mixamorig:LeftLeg", "foot_l": "mixamorig:LeftFoot",
        "thigh_r": "mixamorig:RightUpLeg", "shin_r": "mixamorig:RightLeg", "foot_r": "mixamorig:RightFoot",
    },
    # Mixamo names without the prefix, as many exporters (and Tripo's mixamo spec) write them.
    "mixamo-plain": {
        "root": None, "hips": "Hips", "spine1": "Spine", "spine2": "Spine1", "spine3": "Spine2",
        "neck": "Neck", "head": "Head",
        "upperarm_l": "LeftArm", "forearm_l": "LeftForeArm", "hand_l": "LeftHand",
        "upperarm_r": "RightArm", "forearm_r": "RightForeArm", "hand_r": "RightHand",
        "thigh_l": "LeftUpLeg", "shin_l": "LeftLeg", "foot_l": "LeftFoot",
        "thigh_r": "RightUpLeg", "shin_r": "RightLeg", "foot_r": "RightFoot",
    },
    # LOAR puppet rigs (seen on Greenwood outlaws: Root, Hip, Spine01, Spine02, L_Hand, R_Hand, L_Calf).
    "loar": {
        "root": "Root", "hips": "Hip", "spine1": "Spine01", "spine2": "Spine02", "spine3": None,
        "neck": "Neck", "head": "Head",
        "upperarm_l": "L_UpperArm", "forearm_l": "L_Forearm", "hand_l": "L_Hand",
        "upperarm_r": "R_UpperArm", "forearm_r": "R_Forearm", "hand_r": "R_Hand",
        "thigh_l": "L_Thigh", "shin_l": "L_Calf", "foot_l": "L_Foot",
        "thigh_r": "R_Thigh", "shin_r": "R_Calf", "foot_r": "R_Foot",
    },
    # Rigify deform-style names.
    "rigify": {
        "root": None, "hips": "spine", "spine1": "spine.001", "spine2": "spine.002", "spine3": "spine.003",
        "neck": "spine.004", "head": "spine.006",
        "upperarm_l": "upper_arm.L", "forearm_l": "forearm.L", "hand_l": "hand.L",
        "upperarm_r": "upper_arm.R", "forearm_r": "forearm.R", "hand_r": "hand.R",
        "thigh_l": "thigh.L", "shin_l": "shin.L", "foot_l": "foot.L",
        "thigh_r": "thigh.R", "shin_r": "shin.R", "foot_r": "foot.R",
    },
}

PARENT = {
    "hips": "root", "spine1": "hips", "spine2": "spine1", "spine3": "spine2", "neck": "spine3", "head": "neck",
    "upperarm_l": "spine3", "forearm_l": "upperarm_l", "hand_l": "forearm_l",
    "upperarm_r": "spine3", "forearm_r": "upperarm_r", "hand_r": "forearm_r",
    "thigh_l": "hips", "shin_l": "thigh_l", "foot_l": "shin_l",
    "thigh_r": "hips", "shin_r": "thigh_r", "foot_r": "shin_r",
}

# Bone head/tail on a 1.8 m body, in metres. +X is the character's left.
JOINTS = {
    "root": ((0, 0, 0), (0, 0, 0.1)),
    "hips": ((0, 0, 0.95), (0, 0, 1.05)),
    "spine1": ((0, 0, 1.05), (0, 0, 1.2)),
    "spine2": ((0, 0, 1.2), (0, 0, 1.33)),
    "spine3": ((0, 0, 1.33), (0, 0, 1.45)),
    "neck": ((0, 0, 1.45), (0, 0, 1.55)),
    "head": ((0, 0, 1.55), (0, 0, 1.8)),
    "upperarm_l": ((0.2, 0, 1.42), (0.48, 0, 1.42)),
    "forearm_l": ((0.48, 0, 1.42), (0.74, 0, 1.42)),
    "hand_l": ((0.74, 0, 1.42), (0.86, 0, 1.42)),
    "thigh_l": ((0.1, 0, 0.95), (0.1, 0, 0.5)),
    "shin_l": ((0.1, 0, 0.5), (0.1, 0, 0.08)),
    "foot_l": ((0.1, 0, 0.08), (0.1, -0.14, 0.02)),
}
for role in list(JOINTS):
    if role.endswith("_l"):
        (hx, hy, hz), (tx, ty, tz) = JOINTS[role]
        JOINTS[role[:-2] + "_r"] = ((-hx, hy, hz), (-tx, ty, tz))


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--scheme", choices=sorted(SCHEMES), default="ue")
    parser.add_argument("--out", required=True)
    parser.add_argument("--height", type=float, default=1.8)
    parser.add_argument("--no-hands", action="store_true", help="rig without hand bones")
    parser.add_argument("--no-armature", action="store_true", help="export the body with no skeleton")
    parser.add_argument("--walk-clip", action="store_true", help="add a 'Walk' action")
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def body_mesh(scale: float) -> bpy.types.Object:
    """Torso, hips, head, arms, legs, hands, and feet as one mesh."""
    bm = bmesh.new()
    s = Matrix.Diagonal((scale, scale, scale, 1))

    def box(center, size):
        bmesh.ops.create_cube(bm, size=1.0, matrix=s @ Matrix.Translation(center) @ Matrix.Diagonal((*size, 1)))

    def limb(a, b, radius):
        a, b = Vector(a), Vector(b)
        axis = b - a
        rot = Vector((0, 0, 1)).rotation_difference(axis.normalized()).to_matrix().to_4x4()
        bmesh.ops.create_cone(
            bm, cap_ends=True, segments=12, radius1=radius, radius2=radius, depth=axis.length,
            matrix=s @ Matrix.Translation((a + b) / 2) @ rot,
        )

    box((0, 0, 1.22), (0.38, 0.22, 0.5))   # torso
    box((0, 0, 0.95), (0.34, 0.2, 0.2))    # hips
    bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=0.12, matrix=s @ Matrix.Translation((0, 0, 1.67)))
    limb((0, 0, 1.45), (0, 0, 1.56), 0.05)  # neck
    for side in (1, -1):
        limb((0.19 * side, 0, 1.42), (0.75 * side, 0, 1.42), 0.045)   # arm
        box((0.8 * side, 0, 1.42), (0.1, 0.05, 0.08))                # hand
        limb((0.1 * side, 0, 0.92), (0.1 * side, 0, 0.06), 0.065)    # leg
        box((0.1 * side, -0.06, 0.03), (0.1, 0.24, 0.06))            # foot
    mesh = bpy.data.meshes.new("Body")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("Body", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def build_armature(names: dict, scale: float, hands: bool) -> bpy.types.Object:
    data = bpy.data.armatures.new("Armature")
    arm = bpy.data.objects.new("Armature", data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    made = {}
    for role in ROLES:
        name = names.get(role)
        if not name or (not hands and role.startswith("hand_")):
            continue
        bone = data.edit_bones.new(name)
        head, tail = JOINTS[role]
        bone.head = Vector(head) * scale
        bone.tail = Vector(tail) * scale
        parent = PARENT.get(role)
        while parent and parent not in made:
            parent = PARENT.get(parent)
        if parent:
            bone.parent = made[parent]
            bone.use_connect = False
        made[role] = bone
    bpy.ops.object.mode_set(mode="OBJECT")
    return arm


def skin(body: bpy.types.Object, arm: bpy.types.Object) -> None:
    """Rigid skinning: each vertex follows the nearest bone segment."""
    bones = [(b.name, b.head_local.copy(), b.tail_local.copy()) for b in arm.data.bones]
    groups = {name: body.vertex_groups.new(name=name) for name, _, _ in bones}

    def dist(p, a, b):
        ab = b - a
        t = 0.0 if ab.length_squared == 0 else max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
        return (p - (a + ab * t)).length

    for vert in body.data.vertices:
        name = min(bones, key=lambda bone: dist(vert.co, bone[1], bone[2]))[0]
        groups[name].add([vert.index], 1.0, "REPLACE")
    mod = body.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    body.parent = arm


def add_walk(arm: bpy.types.Object, names: dict) -> None:
    arm.animation_data_create()
    action = bpy.data.actions.new("Walk")
    arm.animation_data.action = action
    for frame, swing in ((1, 0.5), (12, -0.5), (24, 0.5)):
        for role, sign in (("thigh_l", 1), ("thigh_r", -1), ("upperarm_l", -1), ("upperarm_r", 1)):
            name = names.get(role)
            if not name or name not in arm.pose.bones:
                continue
            pose_bone = arm.pose.bones[name]
            pose_bone.rotation_mode = "QUATERNION"
            pose_bone.rotation_quaternion = Quaternion((1, 0, 0), swing * sign)
            pose_bone.keyframe_insert("rotation_quaternion", frame=frame)
    for pose_bone in arm.pose.bones:
        pose_bone.rotation_quaternion = Quaternion()
    bpy.context.scene.frame_set(1)


def main():
    args = parse_args()
    clear_scene()
    scale = args.height / 1.8
    names = SCHEMES[args.scheme]
    body = body_mesh(scale)
    if not args.no_armature:
        arm = build_armature(names, scale, hands=not args.no_hands)
        skin(body, arm)
        if args.walk_clip:
            add_walk(arm, names)
    bpy.ops.export_scene.gltf(filepath=args.out, export_format="GLB")
    print(f"RIG wrote {args.out} scheme={args.scheme} height={args.height} hands={not args.no_hands} armature={not args.no_armature} walk={args.walk_clip}")


if __name__ == "__main__":
    main()
