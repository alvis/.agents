// drawn look for three.js: joints that keep their volume, two flat tones per color, and an ink line.
// copy into the film project and import it from the scene module; needs only `three`.
import * as THREE from 'three';

// dual quaternion skinning: blends the four bone transforms as rigid motions, so an elbow does not cave in and a twisted
// arm does not pinch. a rigid motion holds no scale, so size a character by its geometry when the body is built, never by
// a bone or by a group above the bones once the body is bound to them.
const DUAL_QUATERNION = /* glsl */ `
#ifdef USE_SKINNING
  {
    mat2x4 dqX = dualQuaternion( boneMatX );
    mat2x4 dqY = dualQuaternion( boneMatY );
    mat2x4 dqZ = dualQuaternion( boneMatZ );
    mat2x4 dqW = dualQuaternion( boneMatW );
    // q and -q are the same rotation: flip the ones on the far side, or the blend takes the long way round
    mat2x4 dq = dqX * skinWeight.x
      + dqY * skinWeight.y * ( dot( dqX[0], dqY[0] ) < 0.0 ? -1.0 : 1.0 )
      + dqZ * skinWeight.z * ( dot( dqX[0], dqZ[0] ) < 0.0 ? -1.0 : 1.0 )
      + dqW * skinWeight.w * ( dot( dqX[0], dqW[0] ) < 0.0 ? -1.0 : 1.0 );
    boneMatX = rigidMatrix( dq / length( dq[0] ) );
    boneMatY = boneMatX;
    boneMatZ = boneMatX;
    boneMatW = boneMatX;
  }
#endif
`;

const DUAL_QUATERNION_FUNCTIONS = /* glsl */ `
#ifdef USE_SKINNING
  vec4 rotationOf( mat4 m ) {
    float t = m[0][0] + m[1][1] + m[2][2];
    vec4 q;
    if ( t > 0.0 ) q = vec4( m[1][2] - m[2][1], m[2][0] - m[0][2], m[0][1] - m[1][0], 1.0 + t );
    else if ( m[0][0] > m[1][1] && m[0][0] > m[2][2] ) q = vec4( 1.0 + m[0][0] - m[1][1] - m[2][2], m[0][1] + m[1][0], m[0][2] + m[2][0], m[1][2] - m[2][1] );
    else if ( m[1][1] > m[2][2] ) q = vec4( m[0][1] + m[1][0], 1.0 - m[0][0] + m[1][1] - m[2][2], m[1][2] + m[2][1], m[2][0] - m[0][2] );
    else q = vec4( m[0][2] + m[2][0], m[1][2] + m[2][1], 1.0 - m[0][0] - m[1][1] + m[2][2], m[0][1] - m[1][0] );
    return normalize( q );
  }
  mat2x4 dualQuaternion( mat4 m ) {
    vec4 r = rotationOf( m );
    vec3 p = m[3].xyz;
    return mat2x4( r, 0.5 * vec4( r.w * p + cross( p, r.xyz ), - dot( p, r.xyz ) ) );
  }
  mat4 rigidMatrix( mat2x4 dq ) {
    vec4 r = dq[0], d = dq[1];
    vec3 p = 2.0 * ( r.w * d.xyz - d.w * r.xyz + cross( r.xyz, d.xyz ) );
    vec3 x = r.xyz * 2.0, a = r.xyz * x;
    float xy = r.x * x.y, xz = r.x * x.z, yz = r.y * x.z;
    vec3 w = r.w * x;
    return mat4(
      1.0 - a.y - a.z, xy + w.z, xz - w.y, 0.0,
      xy - w.z, 1.0 - a.x - a.z, yz + w.x, 0.0,
      xz + w.y, yz - w.x, 1.0 - a.x - a.y, 0.0,
      p, 1.0 );
  }
#endif
`;

// share by which a bone matrix may miss length 1; it absorbs rounding in long bone chains and stays far below a visible change
const SCALE_TOLERANCE = 0.001;

/** throws when a bone was scaled or mirrored after binding, because the shader above would drop that without a sign */
function assertRigid(skeleton) {
  const matrix = new THREE.Matrix4();
  const axes = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  skeleton.bones.forEach((bone, index) => {
    matrix.fromArray(skeleton.boneMatrices, index * 16).extractBasis(...axes);
    const rigid = matrix.determinant() > 0 && axes.every((axis) => Math.abs(axis.length() - 1) < SCALE_TOLERANCE);
    if (!rigid) throw new Error(`bone "${bone.name}" or a parent of it is scaled or mirrored; scale the geometry instead`);
  });
}

/** makes every skinned material, shadows included, bend with dual quaternions; call once before the first render */
export function installDualQuaternionSkinning() {
  const chunk = THREE.ShaderChunk;
  if (chunk.skinbase_vertex.includes('dualQuaternion')) return;
  chunk.skinning_pars_vertex += DUAL_QUATERNION_FUNCTIONS;
  chunk.skinbase_vertex += DUAL_QUATERNION;
  const update = THREE.Skeleton.prototype.update;
  THREE.Skeleton.prototype.update = function updateRigid() {
    update.call(this);
    assertRigid(this);
  };
}

/** shared by paint and ink, so both read the same light; it points from the character towards the lamp */
export const lamp = { value: new THREE.Vector3(0.5, 0.8, 0.6).normalize() };

/**
 * one light tone and one warm shadow tone, with a slightly wobbly edge between them.
 * raise `wobble` for a rougher hand; on a large smooth head a strong one looks like dripping paint.
 * the light tone is the painted color itself, so the screen shows the color picked from the style sheet.
 */
export function paint({ map = null, color = '#ffffff', shade = '#d9a08f', edge = 0.05, wobble = 0.03, side = THREE.FrontSide } = {}) {
  return new THREE.ShaderMaterial({
    side,
    defines: map ? { USE_MAP: '' } : {},
    uniforms: {
      map: { value: map },
      tint: { value: new THREE.Color(color) },
      shade: { value: new THREE.Color(shade) },
      edge: { value: edge },
      wobble: { value: wobble },
      lamp,
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      varying vec3 vWorldNormal;
      varying vec3 vRest;
      varying vec2 vPaint;
      void main() {
        #include <beginnormal_vertex>
        #include <morphinstance_vertex>
        #include <morphnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vWorldNormal = mat3( modelMatrix ) * objectNormal;
        vRest = position;
        vPaint = uv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec3 tint, shade, lamp;
      uniform float edge, wobble;
      varying vec3 vWorldNormal;
      varying vec3 vRest;
      varying vec2 vPaint;
      void main() {
        vec4 base = vec4( tint, 1.0 );
        #ifdef USE_MAP
          base *= texture2D( map, vPaint );
        #endif
        if ( base.a < 0.5 ) discard;
        // the wobble is fixed to the resting body, so the edge travels with the character instead of swimming
        float hand = sin( vRest.x * 61.0 ) * sin( vRest.y * 47.0 + 1.3 ) * sin( vRest.z * 53.0 + 2.1 );
        vec3 n = normalize( vWorldNormal ) * ( gl_FrontFacing ? 1.0 : -1.0 );
        float lit = smoothstep( -edge, edge, dot( n, lamp ) - 0.1 + wobble * hand );
        gl_FragColor = vec4( base.rgb * mix( shade, vec3( 1.0 ), lit ), 1.0 );
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * the ink line: a second copy of the body, puffed up and turned inside out, so only its rim shows.
 * `width` is in metres. an optional vertex attribute `ink` (0 to 1) thins the line on small parts such as fingers.
 * the mesh needs smooth normals: a hard edge splits the shell open. change shape keys in place, `influences[i] = x`.
 */
export function ink(mesh, { width = 0.004, color = '#5a3322', heavier = 0.5 } = {}) {
  const thinned = mesh.geometry.hasAttribute('ink');
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    defines: thinned ? { INK: '' } : {},
    uniforms: { width: { value: width }, color: { value: new THREE.Color(color) }, heavier: { value: heavier }, lamp },
    vertexShader: /* glsl */ `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      uniform float width, heavier;
      uniform vec3 lamp;
      #ifdef INK
        attribute float ink;
      #endif
      void main() {
        #include <beginnormal_vertex>
        #include <morphinstance_vertex>
        #include <morphnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        float line = width * ( 1.0 - heavier * dot( normalize( mat3( modelMatrix ) * objectNormal ), lamp ) );
        #ifdef INK
          line *= ink;
        #endif
        transformed += normalize( objectNormal ) * line;
        #include <project_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      void main() {
        gl_FragColor = vec4( color, 1.0 );
        #include <colorspace_fragment>
      }`,
  });
  const shell = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(mesh.geometry, material) : new THREE.Mesh(mesh.geometry, material);
  if (mesh.isSkinnedMesh) shell.bind(mesh.skeleton, mesh.bindMatrix);
  // shape keys live on the mesh, so the shell reads the same weights, or the line stays behind when the face moves
  shell.morphTargetInfluences = mesh.morphTargetInfluences;
  shell.morphTargetDictionary = mesh.morphTargetDictionary;
  shell.frustumCulled = mesh.frustumCulled;
  mesh.add(shell);
  return shell;
}
