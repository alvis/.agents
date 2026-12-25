import * as THREE from "three@0.185.1";
import { describe, expect, it, vi } from "vitest";

import { ink, installDualQuaternionSkinning, paint } from "./drawn-look.js";

// the asset imports plain `three`, which the film project it is copied into provides
vi.mock("three", async () => import("three@0.185.1"));

/**
 * builds a one-bone character inside a group, bound at its natural size.
 * @returns the group, its bone, and the skeleton
 */
function createCharacter(): {
  group: THREE.Group;
  bone: THREE.Bone;
  skeleton: THREE.Skeleton;
} {
  const group = new THREE.Group();
  const bone = new THREE.Bone();
  bone.name = "hips";
  group.add(bone);
  const skeleton = new THREE.Skeleton([bone]);
  return { group, bone, skeleton };
}

describe("fn:installDualQuaternionSkinning", () => {
  it("should accept bones that turn and move, under a group that does too", () => {
    installDualQuaternionSkinning();
    const { group, bone, skeleton } = createCharacter();
    group.position.set(3, 0, -2);
    group.rotation.set(0.4, 2, 0);
    bone.position.set(0, 1, 0);
    bone.rotation.set(1, 2, 3);
    group.updateMatrixWorld(true);

    expect(() => skeleton.update()).not.toThrow();
  });

  it.each([
    ["a scaled bone", "bone", 1.1],
    ["a scaled group above it", "group", 0.5],
    ["a mirrored group above it", "group", -1],
  ] as const)("should refuse %s", (_, part, scale) => {
    installDualQuaternionSkinning();
    const { skeleton, ...parts } = createCharacter();
    parts[part].scale.x = scale;
    parts.group.updateMatrixWorld(true);

    expect(() => skeleton.update()).toThrow('bone "hips"');
  });
});

describe("shape keys", () => {
  // three.js's own material names every step that may move a point; leaving one out freezes that movement silently
  const steps = [
    ...THREE.ShaderChunk.meshlambert_vert.matchAll(
      /#include <((?:morph(?!color)|skin)\w+)>/g,
    ),
  ].map(([line]) => line);

  it.each([
    ["paint", (): string => paint().vertexShader],
    [
      "ink",
      (): string =>
        (
          ink(new THREE.Mesh(new THREE.BoxGeometry()))
            .material as THREE.ShaderMaterial
        ).vertexShader,
    ],
  ])("should move the points of %s as three.js moves its own", (_, shader) => {
    const included = shader().match(/#include <(?:morph|skin)\w+>/g);

    expect(steps).toContain("#include <morphtarget_vertex>");
    expect(included).toEqual(steps);
  });

  it("should draw the ink with the weights of its mesh", () => {
    const geometry = new THREE.BoxGeometry();
    geometry.morphAttributes.position = [
      geometry.getAttribute("position").clone(),
    ];
    const mesh = new THREE.Mesh(geometry);

    const shell = ink(mesh);
    mesh.morphTargetInfluences![0] = 0.7;

    expect(shell.morphTargetInfluences).toEqual([0.7]);
  });
});
