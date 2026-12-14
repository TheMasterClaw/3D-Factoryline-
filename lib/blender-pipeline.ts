/**
 * Character pipeline: chained Blender jobs, one sandbox and one Droid per stage. Each stage reads
 * the previous stage's GLB from inputs/ and writes its own GLB to out/. A stage only hands off
 * when its Droid exits 0 and out/result.json says ok.
 */

export type StageId = "model" | "texture" | "rig" | "animate" | "outfit" | "gear";

export type Stage = {
  id: StageId;
  label: string;
  /** File the stage must write in out/, passed to the next stage as inputs/<same name>. */
  output: string;
  brief: (character: string, input: string | null) => string;
};

export const DEFAULT_CHARACTER =
  "An adult Greenwood ranger: a lean, athletic woman about 1.72 m tall, stylised-realistic proportions (about 7.5 heads tall), short practical hair, calm face.";

/** Bone names equip.py and fit_check.py already recognise (Unreal mannequin style). */
const BONES =
  "root, pelvis, spine_01, spine_02, spine_03, neck_01, head, clavicle_l, upperarm_l, lowerarm_l, hand_l, clavicle_r, upperarm_r, lowerarm_r, hand_r, thigh_l, calf_l, foot_l, ball_l, thigh_r, calf_r, foot_r, ball_r";

const FRONT = "The character faces Blender -Y (glTF +Z), stands with feet on Z = 0, and is centred on X = 0 and Y = 0.";

export const STAGES: Stage[] = [
  {
    id: "model",
    label: "Model",
    output: "body.glb",
    brief: (character) => `Stage 1 of 6: **Model** a base body for this character:

> ${character}

This is a clothing-ready base mesh for a game. Model the body wearing simple fitted underwear (a sports top and briefs, modelled as part of the mesh or as tight separate meshes). Keep it non-explicit: no genital or nipple detail.

- Pose: A-pose, arms about 45 degrees down from horizontal, palms facing the thighs, legs straight and slightly apart. ${FRONT}
- Topology: one connected, manifold body mesh named \`Body\`, symmetric on X, smooth shaded, 8,000 to 30,000 triangles. Fingers may be a mitten with a separate thumb. Clean shoulders, elbows, hips, and knees, because the Rig stage will bend them.
- Methods that work headless: a Skin modifier on a vertex skeleton, then Subdivision and Voxel Remesh, then shaping with bmesh or proportional moves; or metaballs converted to a mesh and remeshed. Apply every modifier before export.
- Materials: plain placeholder colours (skin, underwear). The Texture stage replaces them.
- Deliver \`out/body.glb\` (the mesh only: no armature and no camera or lights).
- Renders: front, side, back, and three-quarter views.
- Checks: height (1.65 to 1.80 m), triangle count, manifold (no non-manifold edges), symmetry, feet on the ground.`,
  },
  {
    id: "texture",
    label: "Texture",
    output: "body.glb",
    brief: (character, input) => `Stage 2 of 6: **Texture** the base body in \`inputs/${input}\` (from the Model stage). The character:

> ${character}

- Keep the mesh shape and the vertex count. Add clean UVs (marked seams or Smart UV Project) with no overlapping islands.
- Make a skin material (subtle colour variation, slightly redder at cheeks, knuckles, and knees) and an underwear fabric material. Procedural nodes are fine while you work.
- Bake everything to image textures at 2048 x 2048: base colour, roughness, and a tangent-space normal map (Cycles bake on CPU). Rebuild the final material as Principled BSDF fed only by those images, so glTF exports it exactly.
- Deliver \`out/body.glb\` with the textures embedded, and copy the baked PNGs to \`out/textures/\`.
- Renders: front, side, back, plus a close-up of the face and hands.
- Checks: UVs present with 0 overlaps, 3 images embedded after re-import, vertex count unchanged from the input, no black or pink areas in the renders.`,
  },
  {
    id: "rig",
    label: "Rig",
    output: "rigged.glb",
    brief: (character, input) => `Stage 3 of 6: **Rig** the textured body in \`inputs/${input}\` (from the Texture stage). The character:

> ${character}

- Build one armature named \`Armature\` with exactly these deform bones: ${BONES}. The fit check and Equip scripts look for these names. Put joints where the mesh bends: measure the mesh (cross-section slices) to find the knees, elbows, wrists, shoulders, and hips. Do not guess from proportions alone. Bone rolls must be consistent, so mirrored poses mirror.
- Skin the body with automatic weights (Armature Deform). If the bone heat fails, fix the mesh (merge by distance, recalculate normals) and retry; fall back to envelope weights plus smoothing only if it still fails. Every vertex must have a weight, and no vertex may have more than 4 influences.
- Keep the textures. Leave the rest pose in A-pose.
- Test poses: arms raised, a deep squat, a mid-stride step, and a 90-degree elbow and knee bend. Render each one from the front and the side into \`out/renders/\`. Look for candy-wrapper twists, collapsed joints, or skin that stays behind.
- Deliver \`out/rigged.glb\` (armature plus skinned mesh, rest pose, no animations).
- Checks: bone names present, every vertex weighted, at most 4 influences, the worst edge stretch in the test poses (ratio to rest), and a pass from a visual review of the test-pose renders.`,
  },
  {
    id: "animate",
    label: "Animate",
    output: "animated.glb",
    brief: (character, input) => `Stage 4 of 6: **Animate** the rigged character in \`inputs/${input}\` (from the Rig stage). The character:

> ${character}

- Make these actions on the armature, at 30 fps, with keys on the deform bones:
  - \`Idle\`: 60 frames, looping. Breathing, a slight weight shift, a small head turn.
  - \`Walk\`: a 32-frame in-place loop. Contact, down, passing, and up poses, arm swing opposite the legs, and hips that rise and fall.
  - \`Run\`: a 20-frame in-place loop.
  - \`BowDraw\`: 45 frames, not looping. Raise the left arm forward, draw the right hand back to the cheek, then hold.
- Loops must be seamless (the last frame matches the first). Feet must not sink below Z = 0, and the planted foot must not slide much during the walk contact frames.
- Export every action as its own glTF animation: push each one to an NLA track, or use the exporter's actions mode. Keep the textures and skin.
- Deliver \`out/animated.glb\`.
- Renders: for each action, a contact sheet of 8 evenly spaced frames from the side view, as \`out/renders/<Action>-sheet.png\`.
- Checks: 4 animations with the right names and frame counts after re-import, loop error (the largest bone rotation difference between the first and last frames), the lowest foot height, foot slide in centimetres during walk contact.`,
  },
  {
    id: "outfit",
    label: "Outfit",
    output: "outfitted.glb",
    brief: (character, input) => `Stage 5 of 6: **Outfit** the animated character in \`inputs/${input}\` (from the Animate stage). The character:

> ${character}

- Dress them as a Greenwood ranger: a linen shirt, a fitted leather jerkin, a belt with a pouch, trousers, knee-high soft boots, and leather bracers. Optional: a short hood or shoulder mantle. Each garment is its own mesh, modelled to follow the body with a small offset (shrinkwrap-based or modelled), with real thickness (a solidify modifier, applied) and believable seams and folds.
- Give each garment UVs and a material: baked image textures, or simple Principled BSDF colours with roughness. Earthy greens and browns.
- Skin every garment to the same \`Armature\`: transfer the weights from \`Body\` (a Data Transfer modifier with nearest face interpolated, applied), then fix the problem areas. Keep all 4 animations working.
- Body poke-through: across Idle, Walk, Run, and BowDraw (sample 8 frames each), count the body vertices that end up outside the garment that covers them. Fix it by adjusting the offset or weights, or by deleting body faces that are fully hidden under clothes (keep a note of which).
- Deliver \`out/outfitted.glb\` (body, garments, armature, all 4 animations).
- Renders: front, side, and back in the rest pose, and an 8-frame Walk contact sheet with the clothes on.
- Checks: garment list, triangle total (under 60,000), animations still present after re-import, poke-through count per action (0 is the goal; report the real number).`,
  },
  {
    id: "gear",
    label: "Gear + fit check",
    output: "equipped.glb",
    brief: (character, input) => `Stage 6 of 6: **Gear and fit check** for the outfitted, animated character in \`inputs/${input}\` (from the Outfit stage). The character:

> ${character}

1. Equip a bow with the project's script: \`blender --background --python-exit-code 1 --python scripts/blender/equip.py -- --character inputs/${input} --out out/equipped.glb --gear bow\`. Read its docstring first.
2. Add a quiver of arrows on the back: your own script in \`work/\`, parented to \`spine_03\`, sized to the body, and clear of the cloak or hood.
3. Run the fit check: \`blender --background --python-exit-code 1 --python scripts/blender/fit_check.py -- --character out/equipped.glb --out-dir fit-out --name "Greenwood ranger" --gear bow\`. It uses the Walk clip, because there is one.
4. If the fit check fails, read \`fit-out/report.json\`, fix the placement (equip.py arguments, or a fixed copy of equip.py in \`work/\`), and run it again. Up to 3 rounds. Never edit \`scripts/blender/fit_check.py\` or loosen its rules.
5. Confirm the 4 animations survived in \`out/equipped.glb\`.
- Deliver \`out/equipped.glb\`, \`out/fit-report.json\` (a copy of the last report), and the last attempt's fit-check renders in \`out/renders/\`, plus one front render of the final character holding the bow with the quiver on the back.
- \`ok\` is true only when the fit check passed. Record the number of fit-check rounds and every placement change in \`notes\`.`,
  },
];

const STAGE_SUFFIX = /-s(\d)(?:r(\d))?$/;
export const PIPELINE_ID = /^bj-[a-z0-9-]{3,50}$/;
export const MAX_ATTEMPT = 9;

export function stageName(pipelineId: string, stage: number, attempt = 0): string {
  return `${pipelineId}-s${stage}${attempt ? `r${attempt}` : ""}`;
}

export function parseStageName(name: string): { id: string; stage: number; attempt: number } | null {
  const match = STAGE_SUFFIX.exec(name);
  if (!match) return null;
  const stage = Number(match[1]);
  if (stage >= STAGES.length) return null;
  return { id: name.slice(0, match.index), stage, attempt: Number(match[2] ?? 0) };
}

export function stageTitle(title: string, stage: number): string {
  return `${title} · ${stage + 1}/${STAGES.length} ${STAGES[stage].label}`;
}

export type PipelineState = "running" | "complete" | "handoff" | "blocked" | "stopped";

export type PipelineView<J> = {
  id: string;
  title: string;
  createdAt: number;
  state: PipelineState;
  /** The stage of the newest attempt. */
  current: number;
  /** Every attempt of every stage, oldest attempt first. Stages never run have no attempts. */
  stages: Array<{ index: number; label: string; output: string; attempts: J[] }>;
};

type StageJob = {
  name: string;
  title: string;
  state: string;
  createdAt: number;
  pipeline: { id: string; stage: number; attempt: number } | null;
};

/**
 * Groups stage jobs into pipelines, newest first. "handoff" means the newest stage passed but the
 * next one has not started yet: the next poll starts it, or Continue does if the handoff failed.
 */
export function groupPipelines<J extends StageJob>(jobs: J[]): Array<PipelineView<J>> {
  const byId = new Map<string, J[]>();
  for (const job of jobs) {
    if (!job.pipeline) continue;
    byId.set(job.pipeline.id, [...(byId.get(job.pipeline.id) ?? []), job]);
  }
  const views = [...byId.entries()].map(([id, list]) => {
    const order = (job: J) => (job.pipeline?.stage ?? 0) * 100 + (job.pipeline?.attempt ?? 0);
    const sorted = [...list].sort((a, b) => order(a) - order(b));
    const latest = sorted[sorted.length - 1];
    const current = latest.pipeline?.stage ?? 0;
    let state: PipelineState;
    if (sorted.some((job) => job.state === "starting" || job.state === "running")) state = "running";
    else if (latest.state === "done") state = current === STAGES.length - 1 ? "complete" : "handoff";
    else if (latest.state === "stopped") state = "stopped";
    else state = "blocked";
    return {
      id,
      title: latest.title,
      createdAt: Math.min(...sorted.map((job) => job.createdAt)),
      state,
      current,
      stages: STAGES.map((stage, index) => ({
        index,
        label: stage.label,
        output: stage.output,
        attempts: sorted.filter((job) => job.pipeline?.stage === index),
      })),
    };
  });
  return views.sort((a, b) => b.createdAt - a.createdAt);
}
