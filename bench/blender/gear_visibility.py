"""Can a reviewer see the gear in each fit-check view?

  blender --background --python bench/blender/gear_visibility.py -- equipped-pass.glb

Loads the GLB a passing fit check shipped, puts the rig in rest pose, and
places the front, side, and back cameras the way fit_check.render_views does.
For each view it measures two things:

- unblocked: share of sampled gear vertices with no body mesh between them and
  the camera (ray cast, so materials do not matter).
- rendered: share of the frame the gear covers when it is rendered alone with
  the fit check's render settings. Near 0 while unblocked is high means the
  gear is there but draws nothing, for example a material with alpha 0.

It also lists every material whose alpha is under 0.05 (gear and body).

Prints one line:
  GEARVIS {"views": {"front": {"unblocked": 0.55, "rendered": 0.012}, ...},
           "gear": "GreenwoodSword", "clearMaterials": [{"object": ..., "material": ..., "alpha": 0.0}]}
or GEARVIS {"error": "..."} when the file cannot be measured.

This is bench tooling, not part of the shipped fit check. It reuses
fit_check.py's own helpers so gear, body, and camera placement match.
"""

import json
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "blender"))
import fit_check as fc  # noqa: E402

MAX_SAMPLES = 600


def gear_points(gear: bpy.types.Object) -> list[Vector]:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = gear.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    points = [evaluated.matrix_world @ v.co for v in mesh.vertices]
    evaluated.to_mesh_clear()
    step = max(1, len(points) // MAX_SAMPLES)
    return points[::step]


def material_alpha(material: bpy.types.Material) -> float:
    if material.use_nodes and material.node_tree:
        for node in material.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                socket = node.inputs.get("Alpha")
                if socket is not None and not socket.is_linked:
                    return float(socket.default_value)
                if socket is not None:
                    return 1.0  # driven by a texture: cannot judge from the socket
    return float(material.diffuse_color[3])


def clear_materials(objects: list[bpy.types.Object]) -> list[dict]:
    found = []
    for obj in objects:
        for material in obj.data.materials:
            if material is None:
                continue
            alpha = material_alpha(material)
            if alpha < 0.05:
                found.append({"object": obj.name, "material": material.name, "alpha": round(alpha, 3)})
    return found


def coverage(path: Path) -> float:
    image = bpy.data.images.load(str(path))
    alphas = image.pixels[:][3::4]
    share = sum(1 for a in alphas if a > 0.05) / max(len(alphas), 1)
    bpy.data.images.remove(image)
    return round(share, 4)


def main() -> None:
    args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not args:
        print('GEARVIS {"error": "no GLB given"}')
        return
    fc.clear_scene()
    bpy.ops.import_scene.gltf(filepath=args[0])
    armature = fc.find_armature()
    gear_objects = [obj for obj in bpy.data.objects if fc.is_gear(obj)]
    if not gear_objects:
        print('GEARVIS {"error": "no gear mesh in the shipped GLB"}')
        return
    gear = gear_objects[0]
    bodies = fc.body_meshes({obj.name for obj in gear_objects})
    fc.clear_pose(armature)
    bpy.context.view_layer.update()

    # Same camera placement and render settings as fit_check.render_views.
    low, high = fc.body_bounds(bodies)
    center = (low + high) / 2
    height = max(high.z - low.z, 1.0)
    facing = fc.facing_direction(armature)
    side = Vector((-facing.y, facing.x, 0))
    distance = height * 2.15
    shots = {
        "front": center + facing * distance,
        "side": center + side * distance,
        "back": center - facing * distance,
    }
    look = Vector((center.x, center.y, low.z + height * 0.48))
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = 540
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 50
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "TEXTURE"

    tree = fc.combined_body_bvh(bodies)
    points = gear_points(gear)
    eps = height * 0.002

    # Gear alone for the render pass.
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj not in gear_objects:
            obj.hide_render = True

    views = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name, origin in shots.items():
            seen = 0
            for point in points:
                ray = point - origin
                length = ray.length
                if length < 1e-6:
                    continue
                hit, _normal, _index, _dist = tree.ray_cast(origin, ray / length, length - eps)
                if hit is None:
                    seen += 1

            cam = bpy.data.objects.new(f"GearVis{name}", bpy.data.cameras.new(f"GearVis{name}"))
            cam.data.lens = 38
            scene.collection.objects.link(cam)
            cam.location = origin
            cam.rotation_euler = (look - origin).to_track_quat("-Z", "Y").to_euler()
            scene.camera = cam
            out = Path(tmp) / f"{name}.png"
            scene.render.filepath = str(out)
            bpy.ops.render.render(write_still=True)

            views[name] = {"unblocked": round(seen / max(len(points), 1), 3), "rendered": coverage(out)}

    payload = {
        "gear": gear.name,
        "views": views,
        "clearMaterials": clear_materials([obj for obj in bpy.data.objects if obj.type == "MESH" and (obj in gear_objects or obj in bodies)]),
    }
    print("GEARVIS " + json.dumps(payload))


main()
