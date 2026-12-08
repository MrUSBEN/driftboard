<div align="center">

<img src=".github/readme/icon.svg" width="112" alt="" />

<br />
<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/wordmark-light.svg" />
  <img src=".github/readme/wordmark.svg" height="44" alt="Driftboard" />
</picture>

### Make short AI films on your own computer

Canvas, story, timeline and export in one desktop app. Your own ComfyUI makes the pictures and clips,<br />your own local LLM writes the prompts. Nothing leaves your machine.

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-lightgrey)
![Status: early](https://img.shields.io/badge/status-early%20release-orange)

</div>

<p align="center"><img src=".github/readme/overview.png" alt="Driftboard: the canvas with pictures and clips, the preview and the timeline" width="100%" /></p>

<p align="center"><sub>Screenshots show the current early interface; a full redesign is on the way.</sub></p>

## Contents

- [What it is](#what-it-is)
- [What it offers](#what-it-offers)
- [What you need](#what-you-need)
- [Install](#install)
- [First start](#first-start)
- [How to use it](#how-to-use-it)
- [Making it your own](#making-it-your-own)
- [Privacy](#privacy)
- [Run and build from source](#run-and-build-from-source)
- [Troubleshooting](#troubleshooting)
- [Changelog](#changelog)
- [Credits](#credits)
- [License](#license)

## What it is

Driftboard is a free, open-source desktop app for making films of about one to five minutes with AI image and video models. It puts everything in one place: an infinite canvas where every picture and clip lands, a story with scenes, shots and takes, a timeline editor with a preview and export, and an LLM that turns short ideas into full prompts.

It does not generate anything itself and has no built-in models. It drives two programs you run yourself:

- **[ComfyUI](https://github.com/comfyanonymous/ComfyUI)** runs the image and video workflows.
- **A local LLM server** ([LM Studio](https://lmstudio.ai), [Unsloth](https://unsloth.ai), [Ollama](https://ollama.com), or any OpenAI-compatible server) writes and checks prompts, reads pictures, and helps with the story.

Models are described by small **profiles** (a ComfyUI workflow plus a manifest), so the app itself has no model knowledge and new models can be added without changing the code.

## What it offers

**Generate**
- One form for every model, with an exact size chooser (aspect, resolution, megapixels, or your own width × height), batch runs with a new seed each, and variations.
- Text to video, first/last frame to video, reference to video (pictures, video and audio references), text to image and image editing, all with sound where the model makes it.
- **Film blocks:** decide the film look, location, characters, camera style, sound, background music and dialogue language once per story. Every prompt carries them, so you only write the action of each shot. Writing the story bible fills them from the script's tone (film look, camera style, sound, music, dialogue language); what you wrote yourself is never replaced.
- **Enhance:** the LLM writes the full prompt for the chosen model from your action, the film blocks and the previous clip, following an editable guide for that model. Every version is kept (what you wrote, each Enhance, your edits in between): step back and forth or go back to the original.

<p align="center"><img src=".github/readme/generate.png" alt="The Create panel with a model, its inputs and the size" width="80%" /></p>
<p align="center"><img src=".github/readme/prompt-versions.png" alt="The prompt after Enhance, with Back, Forward and Original" width="40%" /></p>

**Continuity between shots**
- **Continue** and **Bridge** from any clip: from its last frame, or with *held frames* (the end of one clip anchors the start of the next, so motion, light and place carry over; the held frames are added to the length you choose and marked on the timeline). The new shot keeps the earlier clip's film blocks and prompt, and the pictures it was made from (first frame, reference pictures) go along as references, so the characters, their clothing and the place stay the same.
- Clips go on the timeline whole: a mark shows where the held frames end, and you decide where to cut.
- **Check continuity** of clips or the whole timeline: brightness and colour drift, jumps at joins, flashes inside a clip, soft joins, sound level jumps, with one-click fixes (smooth the join, smooth a flash, add a dissolve, even out the sound). Every fix is a copy and can be undone.

<p align="center"><img src=".github/readme/continuity.png" alt="Continuity of the timeline: each clip with what was measured, fixes and Undo fix" width="80%" /></p>
- Prepare any input: pictures show their real size and can be scaled up or down or edited with an image model first; reference clips can be trimmed and resized; reference sounds can be trimmed and sped up (pitch stays). Each option makes a new copy and the original stays.
- Sounds on the canvas can be trimmed and sped up from their menu.
- **Upscale any clip** (canvas menu, Inspector, Prepare on a clip input, Ctrl+K): RTX Video Super Resolution (fast), SeedVR2 (best quality, slow) or ESRGAN models (stock nodes), to a size you pick (megapixels or exact width × height). It runs as a normal ComfyUI job, the new clip lands on the canvas and the original stays. A method is greyed out with what is missing; Driftboard never downloads models or nodes.

**Story workspace**
- **Story (manual) and Auto:** the **Story** panel is now the hands-on way to make a film: shots in an ordered list, each a card with **Frame** and **Clip** tabs that share one strip of pictures (each picture can be Both, Frame or Clip, On or Off, and numbered as the model receives it). Type **@** in a prompt to pick a picture; it becomes a chip that turns into "Picture N" when the step runs. Each tab has the model and a folded Settings section (sampler, size, advanced) so you never need the Create form. Import any clip or picture as a shot's pick, send clips from the canvas, the Library or the timeline to the Story, set seams between shots (cut, last frame, held frames) and send the picks to the timeline. With **Script** in its header you paste a script, the LLM plans the shots, and the ones you tick become cards. The previous LLM-driven system (**Auto**, described below) is off unless you switch it on in *Settings › Appearance*.
- **Add anywhere:** every + / Add button offers the selection on the canvas, picking on the canvas (the app waits), the Library in a small picker, or an upload from your computer.
- Stories, scenes, shots and takes, with picks that go straight to the timeline.
- One Story workspace with four stages: **Script**, **Bible**, **Board** and **Shots**. The LLM turns a script (or any text) into a screenplay, a bible of characters, places and props with reference pictures, scenes, shots and prompts; or start from your own storyboard pictures. The plan reaches the story's shots by itself, and takes, picks and edited prompts stay.
- **Shots are planned like an editor would:** a new shot only where a film would cut; moments one camera move can follow share one clip with timed beats. A shot longer than the longest clip (10 s by default, so it stays affordable on a 12 GB card) is cut into parts that continue the same take: Run all makes each part from the last frames of the part before as soon as it has a take, and its prompt carries on from the previous one. Cuts start fresh but know how the previous shot ended (who is where, holding what).
- **Storyboard before video:** writing the bible also makes a reference picture for every character, place and prop. The Board then makes one storyboard frame per cut, from those pictures and the frame of the shot before, so people, clothing and light match across cuts. Check, remake, edit or replace frames in seconds; each frame becomes its shot's first frame (on the reference model it is pinned as frame 0, so the reference pictures still go along), and the video starts from it.
- An Assistant chat that can see pictures you attach and proposes generations you can run with one click.

**Edit and export**
- **Edit:** layers, brushes, shapes, text, cut-outs, and AI edits of a selected part that stay editable. Everything outside the selection stays exactly as it was.
- **Cut things out:** select with any tool: box, ellipse, freehand, selection brush, or *Quick selection*, which grows into what you paint over and stops at its edges (no AI, worked out when you let go, so it never slows the brush down). With *Auto-snap* on (the default), each Quick selection stroke is also snapped by SAM3 to the exact object; the other tools stay as you drew them, and *Snap to object* snaps any selection on demand. Every selection can be grown, shrunk, bordered, smoothed and feathered (*Modify*), with *Smooth edges* (anti-aliasing) on by default, so cuts, painting and fills get soft edges. *Remove background* on a selection puts the subject on its own layer. Buttons that use a model show its name (SAM3.1, BiRefNet). Cuts, copies, cut-outs and background removal take what you see in the selection (every visible layer up to the active one), not just the active layer. A layer, or any picture on the canvas or in the Library, can lose its background in one click.

<p align="center"><img src=".github/readme/edit.png" alt="Edit: a Quick selection snapped to the boat, with Snap to object, Modify, Cut to layer and Remove background in the bar" width="80%" /></p>

- Timeline with ripple editing, split, trim, speed, linked audio, a clip menu (regenerate, replace, continue, bridge into a gap), zoom and full-screen preview.
- Export with quality, resolution, frame rate and audio settings.
- Crop, trim, resize and upscale on the canvas; nothing is ever overwritten (every edit is a new copy).
- Library with names, tags, trash and bulk rename; a queue; projects with backups; undo everywhere.

## What you need

| | Tested with | Notes |
|---|---|---|
| **Windows** | Windows 11, 64-bit | Windows 10 64-bit should work. |
| **Graphics card** | NVIDIA RTX 4070, 12 GB | Video models need a lot of video memory; less than 12 GB is untested. |
| **ComfyUI** | 0.45.0 | A plain install is enough: the bundled workflows use only ComfyUI's own nodes. |
| **LLM server** | Unsloth with Qwen4 35B A3B, LM Studio with Gemma 4 12B | Ollama and other OpenAI-compatible servers also work. A model that can read pictures is recommended. |

**Model files** for the bundled profiles. Put them in ComfyUI's usual model folders; Settings → ComfyUI shows what is missing. You can switch any profile to other files (a fine-tune, for example).

| Profile | Main model (`diffusion_models`) | Text encoder (`text_encoders`) | VAE (`vae`) |
|---|---|---|---|
| H3 video: text, first/last frame | `minimax_h3_fl2va_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_video_vae_int8_convrot`, `minimax_h3_audio_vae_fp32` |
| H3 video: references, held frames | `minimax_h3_ref2va_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_video_vae_int8_convrot`, `minimax_h3_audio_vae_fp32` |
| H3 image edit | `minimax_h3_image_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_image_vae_fp16` |
| MOSS text to image | `moss_image_sft_int8_convrot_attn` | `MOSS_qwen3.5_9b_int8_convrot` | `flux2-vae` |

(All files end in `.safetensors`.) Optional cut-out models: background removal uses `birefnet` (`background_removal` folder), Snap to object and Auto-snap use `sam3.1_multiplex_fp16` (`checkpoints` folder). Driftboard never downloads models: when one is missing, its buttons are greyed out with a warning that names the file, the folder and the page to get it from (also in *Settings → ComfyUI → Optional tools*). Quick selection and the other selection tools need no model. Optional: with [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes) and the `sageattention` Python package installed, a SageAttention switch appears for the video profiles (faster).

## Install

1. Download `Driftboard-<version>-portable.exe` from the [Releases](../../releases) page.
2. Run it. There is no installer; the app keeps its settings in `%APPDATA%\Driftboard`.

The exe is not code-signed yet, so Windows SmartScreen may warn the first time: choose **More info → Run anyway**. ffmpeg is included.

## First start

1. Start **ComfyUI** (default address `http://127.0.0.1:8188`) and your **LLM server** (LM Studio: `http://127.0.0.1:1234/v1`, Unsloth: `http://127.0.0.1:8888/v1`, Ollama: `http://127.0.0.1:11434/v1`).
2. Start Driftboard and create a project in an empty folder (**📁 Projects → New project…**). A project is a normal folder: pictures, clips, exports and backups all live in it.
3. Open **⚙ Settings → ComfyUI**: every profile should say *ready*. If something is missing it names the node or model file.
4. Open **⚙ Settings → LLM and guides**: pick the server and the model. The app loads the model when it needs it and frees the graphics card before ComfyUI generates.

<p align="center"><img src=".github/readme/settings-comfyui.png" alt="Settings → ComfyUI: connection, optional cut-out models, workflow profiles" width="80%" /></p>

## How to use it

**Make a first clip**
1. Open **Create**, choose a model, write only the action (*"The keeper climbs the stairs with a lantern"*) and press **Enhance**. The LLM writes the full prompt with your blocks. **Assemble** puts them together without the LLM.
2. Choose the size and press **Generate**. The result lands on the canvas; failed jobs never do.

**Build a sequence**
- Right-click a clip on the canvas: **Continue with held frames** makes the next shot from the end of this one; **Bridge** fills the space between two clips. The film blocks and the previous prompt come along: write only what happens next.
- Make shots in Story › Shots, pick the best take of each, then **Picks → timeline**.
- On the timeline, right-click a clip or a gap for regenerate, replace, continue or bridge; **Check continuity of the whole timeline** finds jumps, flicker and flashes between shots and fixes them; each fix can be undone.

**From a script**
- **Story › Script**: paste it, *Plan the shots*, make or choose pictures of the characters and places, tick shots, *Add to the story*.

**With the old Auto panel** (switch it on in Settings › Appearance)
- **Script**: paste a script or a short story. *Interpret* turns it into a screenplay you can check; then the Bible, the shots and the prompts are written step by step. The shots appear in the Shots stage as soon as they are planned.
- **Board**: once the shots are planned (*Plan the shots* is right there too), it shows one storyboard frame per cut. *Make the missing frames* makes them in order, each from the bible's pictures and the frame before it; view them as a grid (small, medium, large) or as a list with every beat, and click a frame to see it full size.
- **Board, from your own pictures**: drop your own pictures in order, let the LLM describe them and build the story, then write the prompts. Pictures can be chained so each one ends where the next begins.

**Cut something out (Edit)**
- Open a picture in **Edit**, take **Quick selection** (A) and paint over the thing; let go and it fills to its edges (Alt takes parts off). With Auto-snap on, SAM3 then snaps it to the whole object. For a box, ellipse or freehand selection, press **Snap to object** when you want the same.
- **Modify** grows, shrinks, smooths or feathers the edge. **Cut to layer**, **Copy to layer** or **Remove background** then put it on its own layer; **Send to canvas** brings the result back.
- Snap to object and Remove background need two optional model files on your ComfyUI; *Settings → ComfyUI → Optional tools* says which and where. Driftboard never downloads them.

**Export**: **Export…** on the timeline writes the film to the project's `exports` folder.

Everything can be undone (Ctrl+Z works on the area under the mouse pointer; the Undo button in the top bar names that area). **Ctrl+K** opens the command palette: any action, story, shot, file or settings page by name. Light and dark themes are in the top-right corner, and keyboard shortcuts can be changed in Settings.

## Making it your own

- **Guides** (*Settings → Guides*): every LLM task follows a plain text guide (one per model, plus the Director, Assistant and storyboard steps). Edit one and your version is used from then on; *Reset to built-in* brings the original back. Your edits stay in your user folder.
- **Profiles** (*Settings → ComfyUI*): choose the model files of each profile, set defaults (steps, CFG, speed-ups) for every generation, switch profiles off, or reset them to stock. To add a model, use *Add a ComfyUI workflow…* on the same page: any workflow of yours becomes a form you set up by ticking fields. (By hand: a folder with a `manifest.json` and a `workflow.json` in the user profiles folder; the same id replaces a built-in one.)
- **LLM servers**: LM Studio, Unsloth and Ollama are detected automatically and get full control (load with the right context size, unload to free the graphics card). Other OpenAI-compatible servers (llama.cpp server, KoboldCpp, Jan, text-generation-webui, vLLM...) work for chat; unload their model yourself before generating if memory is tight.
- **Using Unsloth**: it lets other programs chat without a key, but loading and unloading models need one of two things:
  - **An API key** (the narrower choice): create one in Unsloth and paste it into *Settings → LLM*. Driftboard stores it encrypted by Windows and sends it only to the address you saved it for.
  - **No key**: in Unsloth's *Keyless API access*, switch on *Chat and inference* and *Everything else*. Any program on your computer can then control Unsloth, including its files and settings. Leave *Allow tools* off; Driftboard does not need it.

## Privacy

Driftboard talks only to the ComfyUI and LLM addresses you give it (by default on your own computer). There are no accounts, no telemetry, no update checks and no cloud services. Projects are plain folders you own.

## Run and build from source

Needs [Node.js](https://nodejs.org) 24 and Windows.

```bash
npm install
cd packages/app
npm start            # build and run
npm run dist         # portable exe in packages/app/release
```

Tests: `npm test` inside any package (`packages/core`, `profiles`, `adapter-comfy`, `adapter-llm`, `media`, `editor`, `director`, `app`).

| Folder | What it is |
|---|---|
| `packages/core` | projects, database, assets, jobs, story, film blocks |
| `packages/profiles` | profile manifests and how values go into a workflow |
| `packages/adapter-comfy` | ComfyUI client and job queue |
| `packages/adapter-llm` | LLM client (LM Studio, Unsloth, Ollama, OpenAI-compatible) and guides |
| `packages/media` | ffmpeg operations and continuity analysis |
| `packages/editor` | timeline editor (adapted from LTX-Desktop) |
| `packages/director` | script → bible → scenes → shots → prompts |
| `packages/app` | the Electron app |
| `profiles/`, `guides/` | the bundled profiles and LLM guides |

## Troubleshooting

- **A profile says "missing parts".** Settings → ComfyUI names the node or model file. Put the file in ComfyUI's model folder and press *Check again*, or pick another file in the profile's settings.
- **The image edit gives noise.** Use at least about 0.5 megapixels; smaller sizes are below what the model can do.
- **The LLM answers nothing or is very slow.** Turn thinking off for that task in Settings → LLM, or give the model more context there.
- **Unsloth: "needs an API key".** Add a key or allow keyless access (see *Using Unsloth* above).
- **Out of graphics memory.** Keep *Unload before each ComfyUI job* on (Settings → LLM), and with servers that cannot unload (see above) close the model yourself.
- **Logs.** *Activity → Log* shows everything the app did; *Show file* opens the folder of the log file.

## Changelog

<details open>
<summary><b>0.3.4</b> (8 Dec 2026): Unsloth support</summary>

- **Unsloth** is detected and controlled like LM Studio: models are listed, loaded with your context length, and unloaded to free the graphics card before ComfyUI generates. Pictures, thinking levels and growing the context for long prompts work too.
- **API key field** in Settings → LLM, for servers that ask for one. The key is stored encrypted and only sent to the address it was saved for.

</details>

<details>
<summary><b>0.3.3</b> (7 Dec 2026): Upscale for video</summary>

- **Upscale…** for clips with three methods (RTX Video Super Resolution, SeedVR2, ESRGAN models) and the same size choices as Prepare. Each method is a bundled tool profile (`upscale-rtx`, `upscale-seedvr2`, `upscale-esrgan`) that stays out of the model pickers but shows in Settings › ComfyUI.
- Smaller number and length capsules on clip and sound input tiles, so nothing covers Prepare or the remove cross. Seeds now respect a workflow's own maximum.

</details>

<details>
<summary><b>0.3.2</b> (7 Dec 2026): Prepare for video and sound inputs</summary>

- **Prepare on every reference:** clips and sounds in Create and in the Story shots now have the Prepare button pictures had. Clips: Trim and Resize (0.1–2 MP presets or an exact size). Sounds: Trim and Speed (×0.5 to ×2 presets or any value from 0.25 to 4, pitch kept). A new copy is made and replaces the input; the original stays.
- **Sounds on the canvas:** Trim… and Speed… in the sound's menu and selection bar (new `.wav` copy next to the original).
- The length chip on an input tile moved to the top centre so it no longer hides Prepare.

</details>

<details>
<summary><b>0.3.0</b> (2 Dec 2026): Edit area with cut-outs, your own workflows, Script panel, LoRAs</summary>

- **Your own ComfyUI workflows:** *Settings › ComfyUI › Add a ComfyUI workflow…* takes a JSON (both formats), a picture or clip ComfyUI made, one of ComfyUI's saved workflows, or a paste. It finds the prompt, size, pictures, seed, models and LoRA place; you tick, name and order what the form shows. Built-in workflows can be copied and changed.
- **Cut-outs and backgrounds:** Quick selection (no AI, computed once when you let go, so big strokes and Alt removals stay smooth), SAM3 *Auto-snap* for Quick selection and *Snap to object* for any selection, selection *Modify* (grow, shrink, border, smooth, feather, invert) and *Smooth edges*, new selection icons, model names on the buttons that use one, missing-model warnings (the app never downloads), *Remove background* among the cut options, for a layer and for pictures on the canvas and in the Library, *Select subject*. Scale slider for resizing. Cuts take what you see from every visible layer up to the active one. The Edit tool bar wraps to a second row when its options do not fit. Library items can be dragged into folders.
- **Edit** (was Sketch): one workspace for pictures, with layers. Draw and paint, cut out, scale and rotate, text, and **AI edit**: select a part (box, ellipse, freehand, brush; add and remove), say what should change, and only that changes, as a layer of its own that stays editable (prompt, references, results, how it blends in). Everything saves by itself in the edit library; only *Send to canvas* (or *Use in place*) puts the finished picture somewhere.
- **Story › Script:** paste a script; the LLM plans the shots, you tick the ones that become cards, and pictures of its characters and places go to the shelf. The old **Auto** panel is off unless switched on in *Settings › Appearance*.
- **LoRA cards** for every model, with strength, on/off and saved defaults.
- **Inputs:** one References strip; one picture means first frame, two or more mean reference video; inputs stay when the model changes; **@** works in every prompt box; every Continue shows the last frame to enhance, pin or mention.
- **Sizes:** draft to 10 MP choices, rounding to 8/16/32/64; Enhance and Prepare work at the size you choose.
- **Timeline:** clips go on whole with a mark where held frames end (no cut ends, no smoothing copies); proxy or full quality; no black frames; export cannot stick at 100 %, exports are listed in Activity; a zip of the source files in timeline order, with sound options.
- **Continuity:** clip by clip, with measurements kept; a view for every fix (light and colour, join, flash) with a before/after line, seek bars under both clips with their brightness and marks where something was found, values before and after, separate controls for brightness, contrast, colour, warmth and tint, and all versions of a clip to go back to.
- **Canvas:** new results land beside what they came from, in grids; borders by kind, a glow on the newest, a *Latest* button; Show on canvas everywhere; full-screen controls; Alt shows a silent preview of any picture or clip.
</details>

<details>
<summary><b>0.2.0</b> (22 Nov 2026): manual Story, Add menu, folders and groups</summary>

- New manual **Story** panel; the old Director/Story system is now **Auto**. Shots and dividers in one list; each shot a card with Frame and Clip tabs, one shared Pictures strip (Both/Frame/Clip, On/Off, order, numbers as the model gets them), takes, picks, seams (cut, last frame, held frames), batch Make frames / Make clips / Picks to timeline, Write for me per step.
- **@ mentions** in prompts: pick a picture of the shot, the shelf or the canvas selection; chips become "Picture N" for the model. No tags.
- Per-tab model and a folded **Settings** section (all the Create form's settings, advanced and size), saved per shot.
- Pinned reference shelf with groups; clips and pictures can be imported as a shot's pick, with First/Last frame buttons.
- **Send to Story** from the canvas, Library and timeline menus.
- One **Add** control app-wide: canvas selection, select on the canvas (with a waiting banner), Library picker, upload. Existing drag and drop is unchanged.
- **Project defaults** (top-bar film chip, also Settings › Defaults): the project's aspect, resolution and lengths, plus a size for Pictures, for Clips and for single models, as cards with one line each. A step takes its size from the shot, then its model, then Pictures/Clips, then the project; the Story has no size chip of its own. Prepare's Replace, Director's voice sample, frame import and the timeline's Replace use the shared Add menu.
- Library folders; canvas groups fold to a small bar and open without overlapping; Bookmarks (formerly views).
- Story card: ink header with Frame/Clip tabs, a coral Generate button, a Write for me button, bigger clip takes with the picked one outlined and tagged "On timeline", and a **To timeline** button; picking another clip replaces it on the timeline by itself. Clips made with held frames show and send their trimmed length (an 8 s clip is 8 s). The Alt preview is ink, picks a side with room and never runs off the window; the hover scrubber is a thin coral line.
- A new shot starts with the models, sizes, settings and length of the shot before it. Shot cards take clips and sounds as references too (V1, A1 in prompts as Video 1, Audio 1) when the video model has those inputs; clearer section headings; a thinner scrubber line.
- Held frames and the last-frame seam: the last frame of the shot before is taken automatically and shown as a tile you can enhance (Prepare: upscale, or edit with the image model using an editable default prompt). On a held shot the enhanced frame is pinned at the last held frame, so the clip carries the motion on but continues from a sharp picture (in a 3-clip test the detail held up where held-only frames lost about 60%). With the last-frame seam it is the clip's first frame. The last frame can be mentioned with @ in the frame prompt.
- Prepare: resize is a plain Lanczos resample (no new detail); "Enhance with the edit model" sharpens a picture with the image-edit model and an editable default prompt. @ chips show their number; the last frame of the shot before can be referenced and removed (X); every input has a remove control; arranging a grid inside a canvas group grows the group so it still folds.
- Timeline clip menu "To the canvas" (the cut as clip, picture or sound); Activity shows time taken and waited; more sampler and scheduler options in profiles.
</details>

<details>
<summary><b>0.1.0</b> (18 Nov 2026): first early version</summary>

- Canvas, Generate form with exact sizes, batches and variations; crop, trim, resize, upscale.
- Profiles for MiniMax H3 (text, first/last frame and reference to video with sound; image edit) and MOSS (text to image), running on a plain ComfyUI.
- Settings → ComfyUI: model choice per profile, defaults, profile on/off, your own profiles folder, health check.
- LLM: LM Studio, Ollama and other OpenAI-compatible servers; editable guides; Enhance; Assistant chat with pictures.
- Film blocks per story; Continue and Bridge (also with held frames) carry blocks and the previous prompt.
- Continuity check and fixes (seam match, dissolves, sound levels).
- Story (stories, scenes, shots, takes, picks), Director (script, bible, scenes, shots, prompts) and Storyboard.
- Timeline editor with ripple editing, regenerate/replace/bridge, preview and export.
- Library, queue, notifications, log, projects screen with backups, undo everywhere, editable shortcuts.

Sand Atelier redesign and fixes from testing:


- New look in light (default) and dark, local fonts, one line icon set.
- Top bar with project, film settings, an Undo that names the area it acts on, ComfyUI and LLM status; panels Create, Story, Assistant, Library and Activity (queue, messages, log) float over the canvas; Settings and Projects as sheets.
- Story and Director merged into one Story workspace (Script, Bible, Board, Shots) that keeps the story up to date by itself.
- Inspector next to the viewer, grouped timeline toolbar, Library with Trash and Rename in order, command palette (Ctrl+K).
- Create: optional inputs grouped in cards (Motion and sound references, Continue or bridge, Storyboard anchors) whose settings appear only once the input is filled; held frames no longer shorten the new part of a clip; Prepare can scale a picture down.
- Every LLM task can be cancelled and shows in the status bar; lineage wires run under the nodes (all, or only the selection's); one Fold all / Open all toggle and a back-to-top button in long panels.
- Joins: per-frame smoothing after held frames (no more flicker after a continue or bridge); a bridge's held frames at the end are trimmed too (it no longer repeats the start of the next clip) and are added to its length, so it still fills the gap.
- Continuity check: finds flashes inside a clip, Smooth the flash, Remake for clips made by the older join fix, Undo fix per clip and Undo all; fixes from the timeline no longer put copies on the canvas; "Match whole clip to clip 1" only for real drift, against clip 1's settled look.
- Enhance keeps every version of the prompt (Back, Forward, Original); right-click in a text box offers spelling suggestions; Show on canvas in Activity jumps to the result.
- One style setting: the bible's style is the story's Film look block (writing the bible fills it, editing it updates the reference-picture style); shot prompts no longer get the style twice. Film blocks sit at the top of the Bible.
- Storyboard frames per cut on the Board (from the bible's pictures and the previous frame, made in order), used as each shot's first frame; the bible makes its reference pictures by itself; continuing parts carry the previous part's pictures when they have none of their own.
- Shot planning in clips of timed beats; long shots cut into parts of at most the longest clip (default 10 s) that Run all chains through held frames; each shot's end state carries to the next shot of the scene; the bible also fills camera, sound, music and language blocks.
- Story stages say when you do not need them: the Board points to Shots for a story started from a script, Script and Bible explain themselves for a story started from pictures. The "Looks right" checkbox is gone.
- Storyboard frames: a scene's frames no longer stop after the second one; the Board can plan the shots itself; frames have list and grid views in three sizes and a full-size view.
- Storyboard anchors explain what they do in the Create form; the status dot of a shot without takes is round again.
</details>


## Credits

Driftboard builds on the work of many others:

- **[LTX-Desktop](https://github.com/Lightricks/LTX-Desktop)** by Lightricks: the timeline editor core (Apache-2.0, see `packages/editor/NOTICE.md`).
- **[ComfyUI](https://github.com/comfyanonymous/ComfyUI)**, which runs every workflow, and the **MiniMax H3** and **MOSS** model teams.
- **[LM Studio](https://lmstudio.ai)**, **[Unsloth](https://unsloth.ai)** and **[Ollama](https://ollama.com)** for local LLMs.
- **[FFmpeg](https://ffmpeg.org)** (GPL build by [gyan.dev](https://www.gyan.dev/ffmpeg/builds/), via [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static)).
- **[Electron](https://www.electronjs.org)**, **[React](https://react.dev)**, **[React Flow](https://reactflow.dev)**, **[Vite](https://vite.dev)**, **[esbuild](https://esbuild.github.io)**, **[Zod](https://zod.dev)**, **[Zustand](https://github.com/pmndrs/zustand)**, **[Lucide](https://lucide.dev)**.
- Ideas re-implemented from **IV Studio** and **OpenField** (MIT) for robust LLM answers.

Every adapted file and bundled binary is listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## License

Driftboard is free software under the [GNU General Public License v3.0](LICENSE). The Driftboard name, logo and icon are not covered by that license; see [BRAND.md](BRAND.md).
