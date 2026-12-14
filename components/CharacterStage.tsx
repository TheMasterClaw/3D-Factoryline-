"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export function CharacterStage({ src, label }: { src: string; label: string }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x07110c, 6, 14);
    const camera = new THREE.PerspectiveCamera(32, element.clientWidth / element.clientHeight, 0.1, 40);
    camera.position.set(1.6, 1.35, 3.1);
    camera.lookAt(0, 0.85, 0);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(element.clientWidth, element.clientHeight, false);
    element.appendChild(renderer.domElement);
    scene.add(new THREE.AmbientLight(0xc8d5bf, 1.1));
    const key = new THREE.DirectionalLight(0xffe1a8, 2.2);
    key.position.set(2, 4, 3);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x7dcea0, 1.1);
    rim.position.set(-3, 2, -2);
    scene.add(rim);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(2.2, 40), new THREE.MeshStandardMaterial({ color: 0x10261c, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);
    const group = new THREE.Group();
    scene.add(group);
    let mixer: THREE.AnimationMixer | null = null;
    const loader = new GLTFLoader();
    loader.load(src, (gltf) => {
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      // Scale first, then offset by the scaled centre so the model sits on the origin, feet on the ground.
      const scale = 1.7 / Math.max(size.y, 0.01);
      gltf.scene.scale.setScalar(scale);
      gltf.scene.position.copy(center).multiplyScalar(-scale);
      gltf.scene.position.y += (size.y * scale) / 2;
      group.add(gltf.scene);
      if (gltf.animations.length) {
        mixer = new THREE.AnimationMixer(gltf.scene);
        const clip = gltf.animations.find((item) => /idle/i.test(item.name)) ?? gltf.animations[0];
        if (clip) mixer.clipAction(clip).play();
      }
    });
    const clock = new THREE.Clock();
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const delta = clock.getDelta();
      mixer?.update(delta);
      group.rotation.y += delta * 0.45;
      renderer.render(scene, camera);
    };
    draw();
    const onResize = () => {
      if (!element) return;
      camera.aspect = element.clientWidth / element.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(element.clientWidth, element.clientHeight, false);
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
      element.removeChild(renderer.domElement);
    };
  }, [src]);

  return (
    <div>
      <div className="viewer" ref={host} role="img" aria-label={label} />
      <p className="note">{label}</p>
    </div>
  );
}
