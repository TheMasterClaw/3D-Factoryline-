"""Diagnostic: rename Tripo bones to the names equip.py/fit_check.py want, export a copy.

Blender bone rename also renames matching vertex groups, so skinning follows.
Local experiment only; the original GLB is untouched.
"""
import bpy, sys
src, dst = sys.argv[sys.argv.index('--')+1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
RENAME = {
    'R_Hand': 'hand_r', 'L_Hand': 'hand_l',
    'R_Upperarm': 'upperarm_r', 'L_Upperarm': 'upperarm_l',
    'Spine02': 'spine_02',
}
arm = [o for o in bpy.data.objects if o.type == 'ARMATURE'][0]
for b in arm.data.bones:
    if b.name in RENAME:
        b.name = RENAME[b.name]
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_animations=True, export_skins=True, export_yup=True)
print('renamed copy written', dst)
