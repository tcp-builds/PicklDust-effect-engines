# PicklDust Effects Engines

<img width="1344" height="552" alt="PicklDust's live trace beside the studio lights" src="https://github.com/user-attachments/assets/e0cbf483-1351-44d8-a5d7-d65810a161aa" />

\[Video description: A silent loop of code and video. A terminal shows a Stack engine: Oscillate `tide` revealing Wash `flow` beneath. Nine characters in a row—one per light—swell and fade with each light's color and brightness. Values for nine lights update live. A wave of color circles the studio, shifting through blue, magenta, and red.\]

Lighting effects engines from PicklDust, for smart lights.

## About PicklDust

What if changing the light in a room were as easy as making a playlist with friends?

These are the **effects engines** from PicklDust (pronounced "pickle dust"), a lighting system I'm developing that turns smart home bulbs into a collaborative, live theatrical instrument.

I'm Grant, an Access Artist and co-founder of The Curiosity Paradox, a worker-owned creative studio. I'm building PicklDust so Disabled people (and anyone curious) can play with light the way theater lighting designers do, without expensive pro gear or inaccessible pro tools.

The engines (step, chase, wash, oscillate, static, and stack) aren't tied to any one brand of light, so they can be adapted to other lights.

PicklDust's front end isn't public yet. I'm also working on it with a focus on accessibility, particularly for screen reader users and folks with flicker sensitivities. I'll release it once more Disabled artists have helped shape it.

## What You Need

- **Node.js** version 22 or newer. Tested on Node 22 and 26.
- **For real lights (for now):** a Philips Hue bridge and an entertainment area. An entertainment area is a group of color lights set up for streaming. You make one in the Hue app, under Settings, then Entertainment Areas. Hue's [Entertainment help page](https://www.philips-hue.com/en-us/support/topic/entertainment/100085) walks through it.

**No lights needed to try it.** Every effect can also play in the terminal (I even added twinkling characters if you have colors turned on).

## Quick Start

**\[Flicker Warning\]** Flashing lights pose a danger to some people: fast cuts and flickering can trigger seizures. If you or anyone nearby may be at risk, use the slow demo (`npm run demo -- --slow`), and check with the people around you before running the engines on bulbs. See [Photosensitivity](#photosensitivity) for more deets.

### Without Lights

```bash
git clone https://github.com/tcp-builds/PicklDust-effect-engines.git
cd PicklDust-effect-engines
npm install
npm run play
```

A slow wash plays in the terminal, one colored block per light. Press Ctrl+C to stop.

**Try another engine:**

```bash
npm run play -- --engine chase --patch spark
```

**Screen readers:** add `--plain` to write each light as text: its color as x and y (its place on the CIE color chart, which Hue uses) and its brightness. Output to a file or a pipe, or with `NO_COLOR` set, is plain text too. If this is messy or unpleasant, don’t hesitate to let me know—I’ll do my best to make it better.

**More:** `npm run play -- --help` lists every option. `npm test` runs the tests.

### With Lights

These engines were built and tested on Philips Hue bulbs. For now, running them on real lights takes Hue color bulbs (ideally at least 3) and a Hue Bridge.

1. Copy `config.example.json` to `config.json` and fill it in (see [Configuration](#configuration)).
2. Run `npm run play -- --output hue`.

Your lights start a slow wash. Ctrl+C stops it and hands the lights back to the bridge. Read [Photosensitivity](#photosensitivity) before running anything fast.

**One area at a time.** A Hue bridge streams to one entertainment area at a time. If another app is already streaming on your bridge, the program tells you which area before it starts. Stop that stream and try again.

## Configuration

`config.json` holds five settings and stays on your computer. `.gitignore` keeps it out of the repository.

- **`bridgeIp`:** your bridge's address on your network. The Hue app shows it under Settings, then My Hue system, then your bridge. Works best if you’ve assigned a fixed IP address.
- **`applicationKey` and `clientKey`:** the keys this program uses to talk to the bridge. Press the round button on top of the bridge, then within 30 seconds run the first command below. The reply's `username` is your `applicationKey`, and its `clientkey` is your `clientKey`. The `-k` is there because the bridge uses a self-signed certificate. Hue's [getting-started guide](https://developers.meethue.com/develop/get-started-2/) and [Entertainment guide](https://developers.meethue.com/develop/hue-entertainment/) explain more. Both need a free account on the [Hue developer site](https://developers.meethue.com/).
- **`entertainmentAreaId`:** the area to stream to. To list your areas, run the second command below. Use the `id` of the area you want.
- **`lights`:** one entry per light, like `{ "id": "light-1", "channel": 0 }`. The same reply lists each area's channels, usually numbered from 0. The `id` can be any name. Effects travel along the lights in the order you list them. To see which channel is which light, run a slow chase and watch: `npm run play -- --output hue --engine chase --patch spark --speed 2`.

```bash
curl -k -X POST https://YOUR_BRIDGE_IP/api -d '{"devicetype":"pickldust#my-computer","generateclientkey":true}'
```

```bash
curl -k -H "hue-application-key: YOUR_APPLICATION_KEY" https://YOUR_BRIDGE_IP/clip/v2/resource/entertainment_configuration
```

## Demo

```bash
npm run demo
```

**Five looks, about a minute.** The demo plays each engine for 12 seconds, then fades to dark:

1. **Step:** colors jump from light to light: red, blue, green and amber.
2. **Oscillate:** the lights swell to a bright warm white, then quickly dim.
3. **Wash:** the whole room shifts through blue, magenta and red.
4. **Chase:** an amber head paints the lights blue, then erases them on its way back.
5. **Stack:** an amber head paints across the lights, leaving behind it a shifting wash of blue, magenta and red.

**A warning comes first.** Before anything changes, the demo shows a seizure warning and waits for Enter. Type `slow` there for the slow version.

**Options** go after `npm run demo --`:

| Option | What it does |
| --- | --- |
| `--slow` | The slow version: no flashing and no cuts. |
| `--showcase` | Adds a look where every light glides through colors on its own. |
| `--score` | Ends with a short scene, made to watch with a performer in the room. |
| `--manual` | Each look plays until you press Enter, for presenting live or filming. |
| `--console` | Plays in the terminal instead of on lights. |
| `--trace` | Shows the values behind each frame (see [Tracing](#tracing)). |
| `--help` | Lists every option. |

**The slow version** has no flashing and no cuts. Every change glides, and no light changes faster than about once a second. It leaves out step, which only changes in hard steps.

**Lights off at the end.** When the demo ends, it turns your lights off with a regular Hue command, so the bridge doesn't bring back the look from before. Add `--no-off` to skip this.

**More detail:** [DEMO.md](DEMO.md) covers the score, presenting live, rehearsing one part, and changing the looks.

## Tracing

Tracing shows the values behind each frame, with the demo or with `npm run play`.

- **`--trace`:** a short block that updates in place, four times a second. It shows the time, frames sent per second, where each engine is, a row with one character per light by brightness, and each light's x, y and brightness.
- **`--trace-log`:** plain lines that scroll, one a second. This is the view to use with a screen reader. To read them at your own pace, save them to a file: `npm run demo -- --trace-log > trace.txt`.

Tracing only reads. The lights get the same frames with or without it. [Tracing in ENGINES.md](ENGINES.md#tracing) explains how it works.

## What Each Engine Does

Each engine has variations called patches. Pick one with `--patch`.

- **Step** makes colors jump from light to light, one hard change per tick. Patches: `blink` (all lights change together), `rotate` (colors move along the lights), `checker` (rotate for two colors, so neighbors swap), `mosaic` (a balanced random shuffle each tick).
- **Chase** moves a pattern along the lights in order: forward, reverse, back and forth, or at random (`--direction forward`, `reverse`, `pingpong` or `random`). Patches: `spark` (one or more points travel), `sweep` (a head paints the lights as it passes), `comet` (a bright head with a fading tail). For now, the comet's tail moves in visible steps; I hope to smooth it soon. Until then, oscillate's tide makes a smooth traveling band.
- **Wash** blends smoothly from color to color. It blends in OKLCh, a color space where equal steps look equal, so blue to yellow passes through a clear green. Patches: `flow` (all lights together), `carousel` (each light starts at a different color), `drift` (each light wanders on its own).
- **Oscillate** keeps one color and lets brightness rise and fall in a repeating wave. Patches: `breathe` (an even rise and fall), `swell` (a slow rise and a quick fall), `tide` (a wave that rolls along the lights).
- **Static** shows one fixed look, fading in from the one before. It has no patches.
- **Stack** stacks several engines on top of one another in layers, each on its own clock and its own lights. It has no patches of its own.

## Writing Your Own Output

**The engines aren't brand-loyal, but they have only been tested on Hue lights.** A loop runs an engine and hands each frame, the color of every light at one instant, to an output. An output is an object with a `send(frame)` method, plus optional `open()` and `close()` methods. The console and Hue outputs in `src/outputs/` are working examples. [How Engines Run](ENGINES.md) describes the frame, the loop, and what each engine expects.

## Photosensitivity

Flashing and fast effects can trigger seizures. The warning is for everyone who will see the lights: whoever is running them as much as whoever is watching.

- **What to watch for:** the step engine, fast chases and strobe-like settings. The default is a slow wash.
- **Check first:** before running anything fast, check with everyone in the room, yourself included.
- **Warnings:** before any step patch, or a setting that moves near these limits, the example prints "Warning: these effects can include flashing and fast changes that can trigger seizures." and waits for Enter. The demo does the same before it starts, with "Warning: this demo includes flashing and fast effects that can trigger seizures." `--yes` skips the wait in both.
- **Demo limits:** no look in the demo changes any light more than three times a second. With `--score`, the demo also switches whole groups of lights on and off: each light turns on and off once every 1.5 seconds, about 1.3 changes a second, then ends in one cut to dark.
- **Slow version:** no flashing and no cuts. Every change glides, and no light changes faster than about once a second. Type `slow` at the prompt or run the demo with `--slow` (see [Demo](#demo)). With `--slow`, the demo says "Slow version: no flashing and no cuts; every change glides." in place of the warning; typed at the prompt, it says so as the run begins.

## Why This Was Built

Last year I built a home studio for rehearsal and performance. Although I wanted to run my own lighting, I could only afford smart bulbs since DMX-centered pro lighting is expensive, as is pro software. So, I decided to start programming my own app to do this with smart bulbs (and decided to design with accessibility from the beginning).

![PicklDust illuminates the studio in sherbet](images/pickldust-banner.jpg)
\[Image description: Color photo. A black peacock chair surrounded with a sherbet pattern: pale green, blue, and pink on white drapes in a small studio.\]

I designed these engines with a background in theater and coding. I've worked as a performer and a master electrician, run light boards on and off over many years, and worked in Unix, HTML, CSS and JavaScript since high school. I use spec-driven development: I write the specification for each engine, and Claude writes the code under my direction. I review every change step by step and test it on a live rig of smart lights, holding the work to accessibility rules I wrote.

These engines were written with the Claude AI models Fable 5, as well as Opus 4.7, 4.8, and 5.5.

## Credits

The OKLab color space, used for blending colors, is the work of Björn Ottosson; see [his introduction to OKLab](https://bottosson.github.io/posts/oklab/).

Hue and Philips Hue are trademarks of Signify. This project is independent and not endorsed by Signify (at least not yet).

## License

Copyright 2026 The Curiosity Paradox.

This code is released under the GNU General Public License, version 3 or (at your option) any later version; the full text is in [LICENSE](LICENSE). You may use, study, change and share it. If you share it or a program built from it, changed or not, you must share it under the same license and make its source code available.

## Support This Work

PicklDust is made by The Curiosity Paradox, a worker-owned creative studio. Donations buy more lighting hardware for this testing phase, and will help get PicklDust to more Disabled artists and pay them to help shape it.

- [Donate to Curiosity Paradox Projects through our fiscal sponsor, Fractured Atlas](https://fundraising.fracturedatlas.org/curiosity-paradox-projects)
- [Get project updates, or set up a time to talk with us](https://thecuriosityparadox.com/lets-meet)
- [Report a problem or suggest an idea](https://github.com/tcp-builds/PicklDust-effect-engines/issues)

Can't give right now? Try the engines, report what breaks, or share the project with someone who'd play with it.
