// Optional: a model file at /public/avatar/avatar.glb (or avatar.vrm, loaded as plain glTF).
// next.config.ts sets NEXT_PUBLIC_AVATAR_MODEL at build time only when such a file exists, so this
// module (and GLTFLoader) is never fetched otherwise. The model is used only when it has a mouth
// morph target for lip sync; anything else (no morphs, a load error) falls back to the coded avatar.
// Any file placed there must have its license recorded (see HANDOFF.md / README).
import { Box3, type Mesh, type Object3D, Vector3 } from "three";
import type { Pose } from "../logic/types";
import type { FrameExtras } from "./character";
import { disposeTree } from "./character";

const MOUTH_KEYS = ["aa", "a", "jawopen", "mouthopen", "vrc.v_aa", "fcl_mth_a", "viseme_aa", "mouth_a"];
const BLINK_KEYS = ["blink", "eyeblink", "eyesclosed", "fcl_eye_close", "eyeblinkleft", "eyeblinkright", "blink_l", "blink_r"];
const SMILE_KEYS = ["happy", "joy", "smile", "mouthsmile", "fcl_all_joy", "mouthsmileleft", "mouthsmileright"];

export interface LoadedModel {
  root: Object3D;
  /** Height (world units) to aim the camera at, and the framed height. */
  frame: { center: number; height: number };
  apply(pose: Pose, x: FrameExtras): void;
  dispose(): void;
}

interface MorphSlot {
  mesh: Mesh;
  index: number;
}

function findSlots(root: Object3D, keys: string[]): MorphSlot[] {
  const out: MorphSlot[] = [];
  root.traverse((o) => {
    const m = o as Mesh;
    const dict = m.isMesh ? m.morphTargetDictionary : undefined;
    if (!dict || !m.morphTargetInfluences) return;
    for (const [name, index] of Object.entries(dict)) {
      if (keys.includes(name.toLowerCase())) out.push({ mesh: m, index });
    }
  });
  return out;
}

const setSlots = (slots: MorphSlot[], v: number) => slots.forEach((s) => ((s.mesh.morphTargetInfluences as number[])[s.index] = v));

/** Load the model; returns null (never throws) when it is missing, broken or has no mouth morph. */
export async function loadModel(url: string): Promise<LoadedModel | null> {
  try {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const gltf = await new GLTFLoader().loadAsync(url);
    const root: Object3D = gltf.scene;
    const mouth = findSlots(root, MOUTH_KEYS);
    if (mouth.length === 0) {
      disposeTree(root);
      return null;
    }
    const blink = findSlots(root, BLINK_KEYS);
    const smile = findSlots(root, SMILE_KEYS);
    let head: Object3D | undefined;
    root.traverse((o) => {
      if (!head && /head/i.test(o.name) && !/top|end/i.test(o.name)) head = o;
    });
    // Frame the top of the model: head to chest.
    const box = new Box3().setFromObject(root);
    const size = box.getSize(new Vector3());
    const top = box.max.y;
    const frameHeight = size.y * 0.42;
    root.position.x -= (box.min.x + box.max.x) / 2;
    const baseRot = head ? head.rotation.clone() : null;
    return {
      root,
      frame: { center: top - frameHeight / 2, height: frameHeight * 1.05 },
      apply(pose, x) {
        setSlots(mouth, x.mouth);
        setSlots(blink, x.blink);
        setSlots(smile, Math.min(1, pose.smile * 0.6));
        if (head && baseRot) head.rotation.set(baseRot.x + pose.headPitch, baseRot.y + pose.headYaw, baseRot.z + pose.headRoll);
      },
      dispose() {
        disposeTree(root);
      },
    };
  } catch {
    return null;
  }
}
