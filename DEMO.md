# The Demo, in Detail

The [README](README.md#demo) covers how to run the demo. This page covers the rest: running times, the slow version, the score, presenting live, rehearsing, and changing the looks.

## Running Times

| Command | Segments | Running time |
| --- | --- | --- |
| `npm run demo` | 5 | 1 min 1 s |
| `npm run demo -- --showcase` | 6 | 1 min 13 s |
| `npm run demo -- --score` | 6 | 1 min 46 s |
| `npm run demo -- --showcase --score` | 7 | 1 min 58 s |
| `npm run demo -- --slow` | 4 | 51 s |
| `npm run demo -- --slow --showcase` | 5 | 1 min 3 s |
| `npm run demo -- --slow --score` | 5 | 1 min 42 s |
| `npm run demo -- --slow --showcase --score` | 6 | 1 min 54 s |

## Starting and Stopping

- **The prompt.** Before anything changes, the demo prints the seizure warning and asks: "Press Enter to start, type slow and press Enter for a slow version with no flashing, or Ctrl+C to cancel." Ctrl+C there leaves the lights untouched.
- **Skipping the prompt.** `--yes` starts without waiting. So does running the demo from a script.
- **Running again.** `--again` asks at the end whether to run again (from a terminal only).
- **Stopping.** Ctrl+C fades the lights out at any point. So does the output closing early, as when the demo is piped into `head`.
- **At the end.** The lights fade to dark over one second (`fadeOutMs` in `demo.json`).

## Lights Off at the End

**Why the demo turns lights off.** When a stream closes, the Hue bridge goes back to its own record of how the lights were before. Other apps are told the old look is on, and the bridge may bring it back. So the demo also turns the lights off with a regular Hue command, while the stream still holds them dark.

**When they come back.** The lights come on again when you next turn them on, or when the next stream starts. Add `--no-off` to leave them to the bridge. `npm run play` never turns them off.

## The Slow Version

**How to choose it.** Type `slow` at the prompt, or add `--slow`. With `--slow` the demo skips the question, and it works with every other option.

**What changes:**

- **Step is left out,** since it only changes in hard steps.
- **Oscillate and wash play as usual,** since they already glide.
- **Chase becomes a slow spark.** Three lights at a time rise and fall over 4 seconds, in the chase's amber and blue.
- **The stack uses the same spark.** Groups of three lights fade up to show the shifting wash, then fade as the next group rises.
- **Every look crossfades** into the next over 3 seconds, and the demo ends with a 3-second fade to dark.
- **The showcase** moves one color every 2 seconds.
- **The score** crossfades between its groups 9 times, 2 seconds apart, and runs about 51 seconds.

**Its settings** are the `slow` block in `demo.json`. Each field there replaces the normal one.

## The Score

**What it is.** `--score` adds a short scene, about 46 seconds long, made to watch with a performer in the room.

**How it plays.**

1. The look before it glides into a warm white on every light, which holds while the performer walks in.
2. The warm white fades to dark.
3. Light rises on three groups of lights, one group at a time, cutting from group to group around the room.
4. On the last switch, every group comes on at once in its own color and holds.
5. That picture fades out while a slow drift fades in beneath it.
6. The drift holds at full for a few seconds, then the room cuts to dark.

**Nine lights work best.** The score splits the lights into three groups: lights 1 to 3, 4 to 6, and 7 to 9. List them in `config.json` so each group sits together, for example one group per wall. With another number of lights, the demo splits them as evenly as it can and says so before it starts. With fewer than three, it skips the groups. To try it without lights: `npm run demo -- --console --score --lights <n>`.

**Its settings** are the `finale` settings of the last segment in `demo.json`: the warm white and its timing, the groups and their colors, the switch speed, the fades, and the drift. Keep the group colors within the range of the drift's colors. A color opposite one of them on the color wheel can flip suddenly as the two blend (see [Known issues](ENGINES.md#known-issues)).

## The Showcase

**Why streaming matters.** Streaming updates every light about 50 times a second. Ordinary Hue commands are limited to about 10 a second for the whole bridge, and each light eases to a new color at its own pace. The showcase, added with `--showcase`, shows the difference: each light glides through saturated colors on its own, out of step with its neighbors.

## Presenting Live

```bash
npm run demo -- --manual --trace
```

- **One look at a time.** With `--manual`, each look plays until you press Enter, then hands over to the next.
- **What the keys do.** A plain line says it, for example "Enter: next effect. Ctrl+C: quit." It prints again as a new line whenever it changes, so a screen reader announces it.
- **The score keeps its own timing.** Once started, Enter does nothing until it has played through. It then holds at full until you press Enter for the cut to dark.
- **Needs a terminal.** `--manual` works with every other option.

**For a camera.** As each look starts, the terminal prints one plain sentence saying what the lights are doing, so a camera filming the terminal beside the lights can follow along.

## Rehearsing One Part

- **`--only <n>`** plays just segment n.
- **`--from <n>`** plays from segment n to the end.

**How segments count.** They're numbered as they print, counting the run you chose: 1 to 5, plus one each for `--showcase` and `--score`. The slow version counts its own segments, so `--only 3` is the chase in the slow version but the wash in the normal one.

**To rehearse the score over and over:**

```bash
npm run demo -- --only 6 --score --again
```

**Starting from the middle.** The score opens with a crossfade from the look before it, so a rehearsal starts from that look's last frame, worked out ahead of time. If that frame can't be worked out ahead (a drift's random paths, for example), it starts from dark and says so.

## Changing the Looks

**Edit `examples/demo.json`.** Each look's engine, patch, colors, speed, direction and length are there. A segment with `"enabled": false` is skipped.

**Keep the sentences true.** Each look's `description` in `demo.json` is the sentence the terminal prints. When you change a look, change its sentence too. The engine names in square brackets below each sentence are worked out from the settings, so they stay true on their own.

**Warm white.** A color given as `"warm white"` uses the score's warm white, so the two stay matched.

**Speed limits.** Every look stays within the limits in [Photosensitivity](README.md#photosensitivity): no light changes more than three times a second.
