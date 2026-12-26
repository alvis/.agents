# Move the character

<purpose>
Read from `SKILL.md` step 4. Give each character weight and intention with recorded movement, key poses, and simulation, each used where it is strongest.
</purpose>

## Pose as a function of time

<rules>
`poseAt(seconds)` returns the whole pose: root place and heading, hip height, one rotation per bone, and gaze. Layer it in this order, so a later layer corrects the earlier ones:

1. recorded or keyed movement;
2. style: how large arms, trunk, legs, and bounce are;
3. contact: planted feet, held hands, props;
4. looks and expression;
5. keeping parts out of each other;
6. hair and cloth.

Keep every layer free of state from the picture before. Write timing in beats when music leads, otherwise in seconds, never in picture numbers.
</rules>

## Choose the source of each movement

<sources>
| Movement | Source |
| --- | --- |
| Steps, grooves, turns, walks, runs | Recorded human movement; invented limb movement reads as a puppet |
| Jumps, landings, pulling, hugging, freezes, jokes | Key poses, because no recording fits the prop, partner, or body |
| Any keyed passage | Keep 12 to 25 % of a calm recording's trunk movement underneath; none looks dead, and more makes the pose twitch |
| Hair, skirt, scarf, tail, bag | Simulation |
| Small animals and mascots | [Functions of time](#small-animals-and-mascots) on the beat |

Recordings come from three places:

- **CMU motion capture**: free for research and commercial projects. Take the BVH conversion from `https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/master/data/<subject, 3 digits>/<subject>_<take>.bvh`, for example `data/093/93_03.bvh` for a Charleston, and search `cmu-mocap-index-text.txt` there for the action. Print the credit: "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217."
- **The user's own movement**, from a camera-based body tracker. A take whose JSON says `"format": "motion-tracker"` comes with a matching BVH: metres, Y up, facing +Z with the performer's left at +X, 30 pictures a second, and the same limb bone names as the CMU files.
  - **Joints**: look them up by name, never by index, and use what the take holds, because newer versions add parts. Every take has the 22 body joints; `version` 2 adds three per finger, `Jaw`, `LeftEye`, and `RightEye`; `version` 3 adds three hair joints each for left, back, and right.
  - **What only the JSON holds**: per picture, `planted` for the left and right foot, `confidence` per joint, and from `version` 2 `face`, weights from 0 to 1 in the order of `faceShapes`, with one `faceConfidence`. The names are ARKit's, so the weights drive a character with ARKit shape keys directly; map them to the character's own mouth, lid, and brow shapes otherwise. `jawOpen` and the `eyeLook` weights repeat the jaw and eye bones, so use one or the other. From `version` 3 `performer` describes the person's hair and face proportions; use it only when the character should resemble them.
  - **What to distrust**: `confidence` says whether the camera saw a joint, not whether the pose is good. At 0 it was worked out: from `version` 3 unseen legs and arms move believably, so watch them before replacing them, while in older takes they rest in a neutral pose and need a recording or keys. Unseen fingers and faces are neutral in every version. Hair is always worked out from the head's movement, so prefer the character's own [simulation](#simulate-hair-and-cloth). Toes, tongue, and puffed cheeks are not tracked, movement towards the camera is the least reliable, and a finger can jump for a single picture.
  - From `version` 4, `touches` lists each `{hand, part, on, from, to}` in seconds, such as a right index finger on the right cheek. The recorded arms reach that spot on the recorded body only, so on other proportions solve the arm again for those seconds until the same finger meets the same place. A hand held just in front of the face can be listed as touching it: look before keeping one.
  - A tracker that gives only joint positions needs each limb's direction turned into a rotation first, with the roll taken from the plane of the bend.
- **Any other library**, after reading whether its licence covers a finished film.

Cut a library of short named clips. For each, note the source, beats, whether it loops, how far and which way it travels, its best viewing side, and its worst foot slip, so choreography can pick by name. Kicks that swing forward and back, as in a Charleston, vanish from the front: turn the body 30 to 45 degrees.
</sources>

## Small animals and mascots

<mascots>
A frog on a drum or a bird on a hat needs no recording. Write each part as a function of the beat, so it repeats exactly and stays with the music:

- **Breath and sway**: `size · sin(2π · beat / period + offset)`, with a period of 1 or 2 beats and a different offset for each part, or the whole animal moves as one block.
- **Hop**: `height · |sin(π · beat)|` leaves and meets the ground on every beat. Squash the body by about 10 % for one or two pictures at each landing: enough to show weight, too little to look like another shape.
- **Blink**: as [the face](character.md#draw-the-face) sets it.
- **Reaction**: one keyed pose at a named beat, laid over the functions. Fade them down first, or the pose trembles.
</mascots>

## Fit a recording to the body

<retarget>
Copy how far each joint turns, never lengths, and repair what the new proportions break.

1. Load the BVH with three.js `BVHLoader`. CMU files run at 120 pictures a second, and picture 0 is an added T-pose facing +Z, not movement: use it as the source's rest pose and start the clip after it. In a tracker take picture 0 is already movement, and the rest pose is the loaded skeleton before any picture is applied. The dancer may face any way, so turn the whole clip until its average heading suits the shot. `BVHLoader` names bones `LeftArm`, `LeftForeArm`, `LeftUpLeg`, `LeftLeg`, and so on.
2. For each bone, with world rotations: `target = source(t) · source(rest)⁻¹ · A · target(rest)`. For limbs, `A` is the shortest rotation from the target bone's rest direction to the source bone's rest direction; without it, a body resting with lowered arms carries that offset through the whole clip. For hips, spine, neck, and head, which rest upright in both, leave `A` out. Convert to local rotations from the root outwards.
3. Scale the hip path by the ratio of hip heights.
4. Stretch the clip so its steps land on the beat, resample to 60 samples a second, and blend the last beat into the start for a loop.
5. Style the swings around the clip's average pose, before any foot is planted. A small body needs larger ones: for a character whose legs were a third of the dancer's, legs ×1.7, arms ×1.8, and bounce ×1.5 made a Charleston readable. Reduce the arms again on fast steps (×0.7 there), because large arms on a fast clip bring the puppet back.
6. Find when each foot stands (`planted` in a tracker take, otherwise low and slow in the source), then solve each leg again for those stretches so the shoe stays on one spot. When a short leg cannot reach, let the hips sink a little or the foot take a step; never stretch the leg.
7. Push hands out of hat, head, skirt, thighs, and tail, moving the elbow with them.
8. Slow pirouettes to about 0.7 of the recorded speed. At full speed the eye loses the face and the hair turns to ropes.

To add a turn to a step recorded on the spot, rotate the whole body around the ball of whichever foot stands, and change feet with the step. Turning around the hips makes both feet skate.
</retarget>

## Set key poses

<keyframes>
- **A jump has five parts**: crouch, push, flight, landing with knees that give, recovery. The hips follow a thrown curve, and height belongs to air time: `height = 1.23 × seconds²` in metres, so 0.4 s goes with 0.20 m. Without crouch and give, the character hangs on a string.
- **Weight moves first**: hips lead a step, the chest counters, the head and wrists arrive late. A character whose feet stay planted, knees stay straight, and hips stay still reads as not moving, even when every picture differs.
- **Hands travel in a bow and the elbow leads.** Always solve an arm with a direction for the elbow, or it folds into the chest. Give the two hands different places and different moments, and return to bent arms between big poses; both arms held straight out is a scarecrow.
- **Hands on something**: attach the hand to the prop or partner for the whole contact, and let the body adapt.
- **Two dancers are not mirror twins.** Let one be 0.1 to 0.3 beat later and a little smaller.
- **Dress and age decide the range**: keep knees together and forward in a skirt, and cap how high recorded kicks lift.
</keyframes>

## Touch and pass

<contact>
- **Held hands**: use the hands nearest each other, or the same hand when both walk round a circle. Bring the shoulders close enough for the arms' real length before solving the arms.
- **Hug**: near arms go behind each other, far arms in front; the bodies lean so the heads meet while the feet stay apart; squeeze once on an accent, then let go one arm at a time. Arms too short for this read as crossed arms, so test the hug in step 3 of `SKILL.md`.
- **Crossing**: plan it. Send one in front and one behind, and swing the camera with the one behind, so a hidden face returns within about four pictures.
</contact>

## Simulate hair and cloth

<simulation>
- Hang a few invisible points on the body and let the visible surface follow them: a chain of about 4 for each hair lock, scarf, or tail, and a net of about 24 around by 6 down for a skirt. A spring pulls each point to its modelled place; add gravity, air drag, and links that hardly stretch.
- Replace the body with about 16 rounded shapes (hips, belly, chest, head, and each limb segment) and push out any point that enters one. Send long hair out through the back of the body, never the front, and keep side locks beside the cheek.
- Step at a fixed 1/144 s, six steps per picture at 24 a second. Simulate each stretch between two restarts once, starting about a second early so it has settled, store it, and read the stored result: that keeps a simulated picture a function of time.
- Restart at every camera cut that moves or re-poses a character, or hair whips across the shot. Never restart on a landing.
- Bring any rule that changes the cloth's shape, such as laying a skirt over raised thighs, in and out over about four pictures. Switched on at once, it snaps the skirt into torn trousers for a few pictures.
- Repair a remaining fault in the pose first (a lower knee, a hand a few centimetres further forward), then in the simulation.
</simulation>
