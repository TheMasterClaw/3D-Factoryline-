"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

type Stats = { meshes: number; triangles: number; bones: number; height: number; clips: Array<{ name: string; seconds: number }> };

/** Orbitable GLB preview with an animation picker, for reviewing Blender job outputs. */
export function ModelViewer({ src, label }: { src: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const playRef = useRef<(clip: string | null) => void>(() => undefined);
  const [status, setStatus] = useState("Loading model…");
  const [stats, setStats] = useState<Stats | null>(null);
  const [clip, setClip] = useState<string | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    setStatus("Loading model…");
    setStats(null);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, element.clientWidth / Math.max(element.clientHeight, 1), 0.01, 200);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(element.clientWidth, element.clientHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    element.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xdde8d8, 0x223322, 1.4));
    const key = new THREE.DirectionalLight(0xfff0d8, 2.4);
    key.position.set(2, 4, 3);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fd8b8, 1.0);
    rim.position.set(-3, 2, -3);
    scene.add(rim);
    const grid = new THREE.GridHelper(4, 16, 0x3c6b52, 0x1d3a2a);
    scene.add(grid);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.2;
    controls.addEventListener("start", () => (controls.autoRotate = false));

    let mixer: THREE.AnimationMixer | null = null;
    let clips: THREE.AnimationClip[] = [];
    let root: THREE.Object3D | null = null;
    playRef.current = (name) => {
      if (!mixer || !root) return;
      mixer.stopAllAction();
      const chosen = clips.find((item) => item.name === name);
      if (chosen) mixer.clipAction(chosen).reset().play();
      else mixer.setTime(0);
    };

    new GLTFLoader().load(
      src,
      (gltf) => {
        if (disposed) return;
        root = gltf.scene;
        scene.add(root);
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const radius = Math.max(size.x, size.y, size.z, 0.1);
        controls.target.copy(center);
        camera.position.set(center.x + radius * 0.9, center.y + radius * 0.25, center.z + radius * 1.9);
        camera.near = radius / 200;
        camera.far = radius * 50;
        camera.updateProjectionMatrix();
        grid.position.y = box.min.y;
        let meshes = 0;
        let triangles = 0;
        const bones = new Set<string>();
        root.traverse((object) => {
          if (object instanceof THREE.Mesh) {
            meshes += 1;
            const geometry = object.geometry as THREE.BufferGeometry;
            triangles += geometry.index ? geometry.index.count / 3 : (geometry.attributes.position?.count ?? 0) / 3;
          }
          if (object instanceof THREE.Bone) bones.add(object.name);
        });
        clips = gltf.animations;
        mixer = clips.length ? new THREE.AnimationMixer(root) : null;
        setStats({ meshes, triangles: Math.round(triangles), bones: bones.size, height: size.y, clips: clips.map((item) => ({ name: item.name, seconds: item.duration })) });
        const first = clips.find((item) => /idle/i.test(item.name)) ?? clips[0];
        setClip(first?.name ?? null);
        playRef.current(first?.name ?? null);
        setStatus("");
      },
      undefined,
      (error) => {
        if (!disposed) setStatus(`Could not load the model: ${error instanceof Error ? error.message : "request failed"}`);
      },
    );

    const clock = new THREE.Clock();
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      mixer?.update(clock.getDelta());
      controls.update();
      renderer.render(scene, camera);
    };
    draw();
    const observer = new ResizeObserver(() => {
      camera.aspect = element.clientWidth / Math.max(element.clientHeight, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(element.clientWidth, element.clientHeight, false);
    });
    observer.observe(element);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      element.removeChild(renderer.domElement);
    };
  }, [src]);

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <div className="viewer" ref={host} role="img" aria-label={label} style={{ height: 380, position: "relative" }} />
      {status ? <span className="mono">{status}</span> : null}
      {stats ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span className="mono">
            {label} · {stats.meshes} mesh{stats.meshes === 1 ? "" : "es"} · {stats.triangles.toLocaleString()} tris · {stats.bones} bones · {stats.height.toFixed(2)} m tall
          </span>
          {stats.clips.length ? (
            <label className="mono">
              Animation{" "}
              <select
                className="field"
                value={clip ?? ""}
                onChange={(event) => {
                  const next = event.target.value || null;
                  setClip(next);
                  playRef.current(next);
                }}
              >
                <option value="">Rest pose</option>
                {stats.clips.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} ({item.seconds.toFixed(1)} s)
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="mono">No animations</span>
          )}
        </div>
      ) : null}
    </div>
  );
}
