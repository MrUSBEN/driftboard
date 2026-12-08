<div align="center">

<img src=".github/readme/icon.svg" width="112" alt="" />

<br />
<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/wordmark-light.svg" />
  <img src=".github/readme/wordmark.svg" height="44" alt="Driftboard" />
</picture>

### Make short AI films on your own computer

Plan, generate, edit and export in one desktop app.<br />It all runs on your PC, and nothing leaves it.

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-lightgrey)
![Status: early](https://img.shields.io/badge/status-early%20release-orange)

</div>

<p align="center"><img src=".github/readme/overview.png" alt="Driftboard: the canvas with pictures and clips, the preview and the timeline" width="100%" /></p>

## Contents

- [What it is](#what-it-is)
- [What you can do](#what-you-can-do)
- [What you need](#what-you-need)
- [Get started](#get-started)
- [Make your first film](#make-your-first-film)
- [Using your own models](#using-your-own-models)
- [Help](#help)
- [Privacy](#privacy)
- [Changelog](#changelog)
- [For developers](#for-developers)
- [Credits](#credits)
- [License](#license)

## What it is

Driftboard is a free, open-source app for making short AI films, about one to five minutes long. Your pictures and clips, your story and your timeline are all in one window.

It works with two free programs that run on your own computer:

- **[ComfyUI](https://github.com/comfyanonymous/ComfyUI)** makes the pictures and clips.
- **An AI writing assistant** ([LM Studio](https://lmstudio.ai), [Unsloth](https://unsloth.ai), [Ollama](https://ollama.com) or similar) helps you write prompts and stories.

Driftboard does not include or download any AI models.

## What you can do

### Create pictures and clips

- Make video from text, from a first and last frame, or from reference pictures, video and sound.
- Make and edit pictures.
- Write a short idea and press **Enhance** to turn it into a full prompt. You can always go back to your own words.
- Set the film's look, characters, camera and sound once, and every shot follows them.

<p align="center"><img src=".github/readme/generate.png" alt="The Create panel with a model, its inputs and the size" width="80%" /></p>
<p align="center"><img src=".github/readme/prompt-versions.png" alt="The prompt after Enhance, with Back, Forward and Original" width="40%" /></p>

### Keep shots consistent

- **Continue** a clip into the next shot, or **Bridge** the gap between two clips.
- **Check continuity** to find jumps in light, colour or sound between shots.
- Fix them with a click, compare before and after, and undo if you prefer the old one.

<p align="center"><img src=".github/readme/continuity.png" alt="Continuity of the timeline: the clips, what was measured, and a before and after view" width="80%" /></p>

### Plan your story

- Build your film shot by shot, and keep the best take of each.
- Paste a script and let the assistant suggest the shots.
- Keep pictures of your characters and places on a shelf, and type **@** in a prompt to use one.
- Chat with the assistant and attach pictures for it to look at.

### Edit pictures

- Draw, paint, add text and work with layers.
- Select an object and cut it out, or remove the background.
- Change only the selected part with AI. The rest stays exactly as it was.

<p align="center"><img src=".github/readme/edit.png" alt="Edit: a selection around a boat, with tools to cut it out or remove the background" width="80%" /></p>

### Finish the film

- Cut, trim, change speed and arrange sound on the timeline.
- Upscale a clip for a sharper picture.
- Export your film with the quality you want.

### Stay organised

- A large canvas where every result lands.
- A library with folders, tags and a Trash.
- Undo, project backups and a search for everything (**Ctrl+K**).
- Light and dark themes.

## What you need

| | Recommended |
|---|---|
| **Computer** | Windows 11 (Windows 10 should work), 64-bit |
| **Graphics card** | NVIDIA with 12 GB or more (tested on an RTX 4070) |
| **ComfyUI** | 0.45.0 or newer, no extra add-ons needed |
| **Writing assistant** | A model that can read pictures, for example Qwen4 35B A3B or Gemma 4 12B |

<details>
<summary><b>Model files to put in ComfyUI</b></summary>

All files end in `.safetensors` and go in ComfyUI's usual model folders. **Settings → ComfyUI** shows anything that is missing.

| For | Main model (`diffusion_models`) | Text encoder (`text_encoders`) | VAE (`vae`) |
|---|---|---|---|
| Video from text or frames | `minimax_h3_fl2va_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_video_vae_int8_convrot`, `minimax_h3_audio_vae_fp32` |
| Video from references | `minimax_h3_ref2va_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_video_vae_int8_convrot`, `minimax_h3_audio_vae_fp32` |
| Picture editing | `minimax_h3_image_pruned_int8_convrot` | `qwen3vl_32b_minimax_h3_nvfp4_awq` | `minimax_h3_image_vae_fp16` |
| Pictures from text | `moss_image_sft_int8_convrot_attn` | `MOSS_qwen3.5_9b_int8_convrot` | `flux2-vae` |

**Optional**

| For | File | Folder |
|---|---|---|
| Remove background | `birefnet` | `background_removal` |
| Snap a selection to an object | `sam3.1_multiplex_fp16` | `checkpoints` |

Faster video: install [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes) and the `sageattention` Python package to get a SageAttention switch.

</details>

## Get started

### 1. Install

Download `Driftboard-<version>-portable.exe` from the [Releases](../../releases) page and run it. There is nothing to install.

Windows may warn you the first time, because the app is not signed yet. Choose **More info → Run anyway**.

### 2. Start your two helpers

Start **ComfyUI** and your **writing assistant**. Their usual addresses are:

| Program | Address |
|---|---|
| ComfyUI | `http://127.0.0.1:8188` |
| LM Studio | `http://127.0.0.1:1234/v1` |
| Unsloth | `http://127.0.0.1:8888/v1` |
| Ollama | `http://127.0.0.1:11434/v1` |

### 3. Connect them

1. In Driftboard, make a new project in an empty folder.
2. Open **Settings → ComfyUI**. Each model should say *ready*.
3. Open **Settings → LLM** and choose your server and model.

<p align="center"><img src=".github/readme/settings-comfyui.png" alt="Settings → ComfyUI: connection, optional models and the list of workflows" width="80%" /></p>

<details>
<summary><b>Extra step for Unsloth users</b></summary>

Unsloth needs permission before Driftboard can load and unload its models. Pick one:

- **Use an API key (safer).** Create one in Unsloth and paste it into **Settings → LLM**. It is stored encrypted.
- **Use no key.** In Unsloth's *Keyless API access*, turn on *Chat and inference* and *Everything else*. Any program on your computer can then control Unsloth, including its files and settings. Keep *Allow tools* off.

</details>

## Make your first film

1. **Create a clip.** Open **Create**, pick a model, describe the action (*"The keeper climbs the stairs with a lantern"*), press **Enhance**, then **Generate**.
2. **Make the next shot.** Right-click the clip and choose **Continue**.
3. **Put it together.** Add your clips to the timeline and trim them.
4. **Check the joins.** Run **Check continuity** and fix what bothers you.
5. **Export.** Press **Export…**. Your film is saved in the project's `exports` folder.

## Using your own models

- **Add your own ComfyUI workflow** in **Settings → ComfyUI**. You choose which controls appear.
- **Change model files and defaults** on the same page.
- **Change how the assistant writes** in **Settings → Guides**. You can reset to the original at any time.
- **Other writing assistants** that work like OpenAI's service can chat, but you have to unload their models yourself.

## Help

| Problem | What to do |
|---|---|
| A model says something is missing | **Settings → ComfyUI** names the file. Add it, then press *Check again*. |
| Edited pictures look like noise | Use a larger size, at least 0.5 megapixels. |
| The assistant is slow or gives no answer | Turn thinking off in **Settings → LLM**. |
| Unsloth asks for an API key | See *Extra step for Unsloth users* above. |
| The graphics card runs out of memory | Keep *Unload before each ComfyUI job* on in **Settings → LLM**. |
| Something else | **Activity → Log** shows what happened. |

## Privacy

Driftboard only talks to the ComfyUI and assistant addresses you give it. No accounts, no tracking, no update checks, no cloud. Your projects are normal folders that you own.

## Changelog

<details open>
<summary><b>0.3.4</b> (8 Dec 2026): Unsloth support and Delete forever</summary>

- Works with Unsloth, including loading and unloading models.
- New API key field for servers that ask for one.
- **Delete forever** now removes generated files too, and is in the right-click menu of the canvas and the Library.

</details>

<details>
<summary><b>0.3.3</b> (7 Dec 2026): Upscale for video</summary>

- Upscale clips with RTX Video Super Resolution, SeedVR2 or ESRGAN models.

</details>

<details>
<summary><b>0.3.2</b> (7 Dec 2026): Prepare clips and sounds</summary>

- Trim and resize reference clips; trim and change the speed of sounds.

</details>

<details>
<summary><b>0.3.0</b> (2 Dec 2026): Edit area and your own workflows</summary>

- Picture editing with layers, cut-outs, background removal and AI edits.
- Add your own ComfyUI workflows and LoRAs.
- Plan shots from a script.
- Better continuity check, timeline and canvas.

</details>

<details>
<summary><b>0.2.0</b> (22 Nov 2026): Hands-on Story</summary>

- A new Story panel to build your film shot by shot.
- Mention pictures with **@**, add files from anywhere, folders and groups.

</details>

<details>
<summary><b>0.1.0</b> (18 Nov 2026): First release</summary>

- Canvas, creating pictures and clips, story tools, assistant, timeline and export.

</details>

## For developers

<details>
<summary><b>Run, build and test from source</b></summary>

Needs [Node.js](https://nodejs.org) 24 and Windows.

```bash
npm install
cd packages/app
npm start            # build and run
npm run dist         # portable exe in packages/app/release
```

Tests: `npm test` inside any package.

| Folder | What it is |
|---|---|
| `packages/core` | projects, database, assets, jobs, story |
| `packages/profiles` | model profiles: how form values go into a ComfyUI workflow |
| `packages/adapter-comfy` | ComfyUI client and job queue |
| `packages/adapter-llm` | LLM client and guides |
| `packages/media` | ffmpeg operations and continuity analysis |
| `packages/editor` | timeline editor (adapted from LTX-Desktop) |
| `packages/director` | script → shots → prompts |
| `packages/app` | the Electron app |
| `profiles/`, `guides/` | the bundled profiles and LLM guides |

A profile is a folder with a `manifest.json` and a `workflow.json`. Put your own in the user profiles folder; the same id replaces a built-in one.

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
