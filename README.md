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

Driftboard is a free, open-source app for making short AI films, about one to five minutes long. Your pictures and clips, your batch of work and your timeline are all in one window.

It works with two free programs that run on your own computer:

- **[ComfyUI](https://github.com/comfyanonymous/ComfyUI)** makes the pictures and clips.
- **An AI writing assistant** ([LM Studio](https://lmstudio.ai), [Unsloth](https://unsloth.ai), [Ollama](https://ollama.com), Basalt or similar) helps you write prompts.

Driftboard does not include or download any AI models.

## What you can do

### Create pictures and clips

- Make video from text, from a first and last frame, or from reference pictures, video and sound.
- Make and edit pictures.
- Chat with the assistant and attach pictures for it to look at.
- Write a short idea and press **Enhance** to turn it into a full prompt. You can always go back to your own words.
- Set the film's look, characters, camera and sound once, and every clip follows them. Type **@** in a prompt to point at one of its pictures.

<p align="center"><img src=".github/readme/generate.png" alt="The Create panel with a model, its inputs and the size" width="80%" /></p>
<p align="center"><img src=".github/readme/prompt-versions.png" alt="The prompt after Enhance, with Back, Forward and Original" width="40%" /></p>

### Keep shots consistent

- **Continue** a clip into the next shot, or **Bridge** the gap between two clips.
- **Check continuity** to find jumps in light, colour or sound between shots.
- Fix them with a click, compare before and after, and undo if you prefer the old one.

<p align="center"><img src=".github/readme/continuity.png" alt="Continuity of the timeline: the clips, what was measured, and a before and after view" width="80%" /></p>

### Make many at once

The **Batch** tab holds a card for every picture, clip or idea you want to work on.

- Drop in pictures and clips, start cards from words with **+ Add**, or right-click anything and choose **Send to the Batch**.
- Click one card to open its full form. Select several to set the model, length, size and a shared line for all of them.
- Press **Enhance**, **Generate**, or **Enhance + Generate**. Ask for anything at any time: it all waits its turn in one queue.
- Upscale many results together, or send them to the timeline in card order.

<p align="center"><img src=".github/readme/batch.png" alt="The Batch: a grid of cards with three selected and their shared settings" width="80%" /></p>

<details>
<summary>More</summary>

- Save several batches in one project.
- Each card shows its state: waiting, writing, running, done or failed. Cancel stops the selected ones.
- **Use as input** turns results into new cards, for example pictures into clips.
- Clips are upscaled with the AI upscalers, pictures with the image-edit model.
- The assistant looks at a card's picture when it writes its prompt, if your model can see pictures.

</details>

### Edit pictures

- Draw, paint, add text and work with layers.
- Select an object and cut it out, or remove the background.
- Change only the selected part with AI. The rest stays exactly as it was.

<p align="center"><img src=".github/readme/edit.png" alt="Edit: a selection around a boat, with tools to cut it out or remove the background" width="80%" /></p>

### Finish the film

- Cut, trim, change speed and arrange sound on the timeline.
- Upscale a clip for a sharper picture.
- Export your film with the quality you want.
- Upscale as you export: the whole film, or every clip in a zip.

### Stay organised

- A large canvas where every result lands.
- A library with folders, tags and a Trash.
- **Films:** each video of a project has its own timeline. Start a new one from the Films menu on the timeline; the old one stays.
- **Project history:** everything you made, as it happened, as one flow from left (oldest) to right (newest). Click a file to see what it was made from and what was made from it.
- **Clean up:** clear what you no longer need, for example before you archive a project. **Pick for archive** selects the clips in your films and the pictures they were made from; add anything else you like, then press **Keep selected, clear the others**. Select in the graph with a click, Ctrl, Shift or by dragging a box. Files in a film are never cleared. A cleared file keeps its recipe, so you can make it again from Library › Cleared. Pick a folder first to clean up only that folder.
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
| Basalt | `http://127.0.0.1:8089/v1` (or the port you start it with). |

### 3. Connect them

1. In Driftboard, make a new project: give it a name, then pick where it goes. Driftboard makes the project's own folder there.
2. Open **Settings → ComfyUI**. Each model should say *ready*.
3. Open **Settings → LLM** and choose your server and model.

<p align="center"><img src=".github/readme/settings-comfyui.png" alt="Settings → ComfyUI: connection, optional models and the list of workflows" width="80%" /></p>

<details>
<summary><b>Basalt: let Driftboard run it</b></summary>

You do not need to start Basalt yourself. In **Settings → LLM** click **Basalt**, then choose your `basalt.exe`. Driftboard looks for your models folder nearby; if it does not find it, choose the folder with your `.basalt` files.

- Pick the model and context length on the same page. **More** has the port and any extra Basalt options.
- The LLM button at the top says **On-Demand** until Basalt is needed. It starts with your first request and closes with Driftboard.
- If you prefer to start Basalt yourself, leave the program empty. Driftboard then uses it with the settings you gave it.

</details>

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

- **Add your own ComfyUI workflow** in **Settings → ComfyUI**. Three steps: pick it, choose which controls appear, then **Test run** it and save.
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
| Basalt does not start | The message says why. Try a smaller context length or another chat memory format in **Settings → LLM**. |
| The graphics card runs out of memory | Keep *Unload before each ComfyUI job* on in **Settings → LLM**. |
| Something else | **Activity → Log** shows what happened. |

## Privacy

Driftboard only talks to the ComfyUI and assistant addresses you give it. No accounts, no tracking, no update checks, no cloud. Your projects are normal folders that you own.

## Changelog

<details open>
<summary><b>0.4.7</b> (26 Dec 2026): a new Clean up, and Basalt run by the app</summary>

- **Basalt** is detected and controlled like Unsloth: its models are listed, loaded when the app needs them, and unloaded to free the graphics card before ComfyUI generates. If Basalt is busy with another request, the app waits up to a minute for it. A Basalt you start yourself keeps the context size you gave it.
- **The app can run Basalt for you.** Choose `basalt.exe` in Settings › LLM; the models folder is found when it is nearby, or you choose it. Model, context length, chat memory format, picture support, port and any extra options are then settings in the app, with no commands to remember. Until it is needed, the LLM capsule at the top says On-Demand. Basalt starts when the app first needs it, starts again when you change a setting, grows its context when a prompt does not fit (up to your maximum), and closes with the app. If one you started yourself is already on that port, the app uses it as it is and leaves it running.
- A prompt that is too long for a server with a fixed context now reports it straight away.

**Clean up**
- **Pick for archive** selects what an archive needs: every clip on a film's timeline and the pictures those clips were made from directly (it looks through trims, upscales and join copies to the original generation). Everything else fades and is optional: click what you like to add it. Then **Keep selected, clear the others**. In Grid, the files are sorted into In your films, Pictures that made them, Optional: worth a look, and Optional: other tries.
- **Normal selection** in Flow, List and Grid: click for one file, Ctrl+click to add or remove, Shift+click for a run, drag a box for everything it touches, Ctrl+A for all, Delete to clear. A click on a generation's header selects all its results. In Flow the middle mouse button moves the chart, or switch dragging from Select to Move at the bottom left.
- **Two buttons:** clear the selected files, or keep them and clear the others. Nothing starts selected; **Leftovers** selects what the app suggests, and **Invert** swaps the selection for every file shown, files in a film and kept files included (a film's files are still never cleared, and kept files are left out until you tick them in the question).
- **On a timeline / Not on a timeline** filter, for all films of the project.
- **Clean up one folder.** Pick a folder (or canvas group) at the start of the filter bar and only its files, subfolders included, are shown and cleared. There is also **Not in a folder**. Files hidden by a folder or a filter are never cleared.
- **Fewer locked files.** Only files in a film, or needed by a waiting or running job, always stay. New files (last 24 hours) and files used by an Edit document, a Batch card, the open Create form or the chat can now be cleared. Data left from the old Story screen no longer holds files.
- **The question before clearing** leaves out your own files, files used elsewhere and files that made something that stays, until you tick each group. When you clear for an archive, earlier steps are included from the start.
- **Grid** is a new layout next to Flow and List, and a stack of results in Flow opens to show all its files.

</details>

<details>
<summary><b>0.4.5</b> (16 Dec 2026): adding a workflow in three steps</summary>

**A simpler screen**
- **Pick, Set up, Test and save.** You see the form the app made; every setting in the workflow is behind **Advanced: all settings**.
- An (i) on each field says why the app chose it.
- The notes written in a workflow are shown, and settings they mention are marked "in notes".

**Before you save**
- A list of checks shows what is missing and what to do about it, including ComfyUI's own errors from **Test run**. Save asks first if something is still open.
- A workflow that saves no result can be given ComfyUI's own save node, when you click.

**Choose the edit model**
- **Prepare** and **Batch upscale** let you pick which edit model to use.

**Fixes**
- The settings list no longer disappears in a small window, and long names no longer push the screen sideways.
- The Prepare popup and the LoRA list no longer overflow, and the canvas toolbar wraps when narrow.
- Removed leftover mentions of the old Story screen.

**Removed**
- **Film blocks** and the **Assemble** button, left over from the old Story screens. Continue and Bridge still hand the previous clip's prompt to **Enhance**.

</details>

<details>
<summary><b>0.4.3</b> (16 Dec 2026): your ComfyUI workflows import properly</summary>

**Edit models work like the built-in ones**
- A workflow with a picture to edit (for example Ideogram 4.6 Edit) keeps picture 1 as the one being edited and the others as references. Every part of the workflow reads your picture, not the one it was saved with.
- Where the result takes its size from that picture, you get the usual size chooser; the picture is scaled before it is sent.
- Workflows you added earlier are brought up to date when the app loads them.

**Fewer dead ends when adding a workflow**
- **Test run** tries it once in ComfyUI and shows ComfyUI's own error if it fails.
- A LoRA you do not have is left out, and the screen says which. Other missing files get a chooser.
- A node that needs an LLM server to write the prompt can be swapped for a plain prompt box. It is only done when you click, and can be put back.
- The prompt is no longer guessed from an instruction text, a LoRA trigger word or a setting.
- Nodes that are given the same pictures share one field.
- Parts switched off in ComfyUI are left out, and a resize step goes with its optional picture.
- Workflows that run in a loop, or make no picture, clip or sound, say so.

</details>

<details>
<summary><b>0.4.1</b> (12 Dec 2026): clean-up after the Batch tab</summary>

- Leftovers of the removed Story and Auto screens are gone: the take badges and Pick / Approve / Reject, **Arrange canvas by scene**, the Director and Storyboard guides, the Director thinking setting and old wording in menus, hints and dialogs.
- The Assistant is told the film blocks.
- Project history names a film once per file, however many clips of it the film holds.

</details>

<details>
<summary><b>0.4.0</b> (12 Dec 2026): the Batch tab</summary>

**Batch replaces Story and Auto**
- A new **Batch** panel on the side rail: a grid of cards (S/M/L), each one a full Create form of its own (model, inputs, prompt, settings, number of results). Cards are made from dropped files, the **+ Add** menu (a picture or clip from words, many from a list, a copy of the selected ones; canvas, Library, computer), **Send to the Batch** (canvas, Library, timeline cut) or **Use as input** on results. Several saved batches per project.
- One card selected opens the real Create form beside the grid, with the card's results above it (play, choose the one that counts, show on canvas).
- Several selected open the shared settings: narrow to one model with the chips, change model (each card's picture moves into the new model's input), length, results each, size, settings and LoRAs; differing values read **Mixed** and stay until changed. **Add to each** / **Replace** for a shared prompt line.
- **Enhance**, **Generate** or **Enhance + Generate** (the button remembers which) for the selection. A selection's prompts are written first, then queued. Cards that miss an input or prompt say so and are skipped. **Cancel** stops the selected ones.
- **Upscale** many at once (clips through the AI upscalers, pictures through the image-edit model with a prompt you can change), **To timeline** in card order, remove with undo.
- Select by kind or state (pictures, clips, text cards, without results, prompt not written, failed), All / Selected switch, search, drag to reorder, and a button in the top right corner to use the whole window.

**One queue for the graphics card**
- LLM work asked for while ComfyUI is busy (Enhance, chat, the assistant's steps) is no longer refused: it waits its turn, in the order you asked, and ComfyUI jobs asked for later let it go first. Waiting tasks show as queued in Activity and can be cancelled one by one.
- **Activity › Jobs** is one compact list: the queue in the order it will happen (running first), then what is finished, newest first. Filter by kind (generate, LLM, export) and state; click a line for its details.
- Create's **Enhance + Generate** can be pressed again while an earlier one still waits.

**Also**
- **Undo / redo** work in the Batch (cards added, removed, moved, edited or written; batches created, renamed, deleted); removing cards asks first.
- **To timeline** shows the results to choose from when a card has several. Selecting on the canvas from the Batch hides it until you are done.
- Sounds can be added to the timeline (canvas and Batch): they go in at the playhead on a free sound track.
- **Edit** can be a side panel: the button in its top right corner switches between the whole working area and a panel whose width you drag.
- Create has an **Enhance + Generate** button, and Enhance can look at the input pictures when the model can see.
- Film blocks are one set per project, filled in and changed in Create (**Add…** / **Edit…** beside the chips), also when still empty.
- The film preview shows clips again after a picture on the timeline.
- The preview volume is remembered in the Batch's result player too, and unmute returns to the earlier level.
- The **Story** and **Auto** screens are removed. Their data stays in the project files but is no longer shown.

</details>

<details>
<summary><b>0.3.6</b> (10 Dec 2026): Films, project history and clean-up</summary>

- **Films:** a Films menu on the timeline (next to the time) holds several timelines per project: New film (starts empty, keeps the current one), switch, Duplicate, Rename, Delete (Undo brings it back). Clear all now points to New film. Everything any film uses counts as used by the clean-up.
- **Project history** (clock button in the top bar, logo menu, Library, Ctrl+K, canvas right-click › Show in project history): every generation, edit and import of the project from the job records, also for projects made before this version. Time runs left to right with day marks; arrows show what was made from what; each chain of work gets its own row, and chains that do not overlap in time share rows. One recipe tried several times in a row (a batch) is one stack. Drag to move, wheel to zoom, Fit and Newest buttons; it opens on the newest work and only draws what is on screen, so big projects stay quick. Click a file: its whole trail lights up and the side panel says why it stays or goes, with its prompt, the rest of its generation, what it was made from and what was made from it. Right-click: Show on the canvas, Show in Explorer, Show its trail.
- **What each file is for**, worked out with no tagging and no tab-specific rules: *In a film* (on any film's timeline), *In use* (a waiting or running job, an open Create form, or any part of the project that names it, such as a Story pick or an Edit document; lists of takes do not count), *Needed* (something that stays was made from it, any number of steps back), *Kept* (you chose it in the clean-up), *New* (the last 24 hours), *Probably used* (signs such as files made from it, a name or tags you gave it, being the newest of its generation; folders and canvas groups count a little), *Leftover*, *Working copy* (held-frame cuts, join copies, cut-outs the app makes again by itself) and *Your file* (imports and sketches: no recipe).
- **Clean up** (the same window in Clean up mode, or the status bar chip that appears when 2 GB or more could go): leftovers and working copies start ticked; probably-used files and your own files never start ticked; files in a film, in use or new cannot be ticked at all. Smart filters: Leftovers, Probably used, Working copies, Your files, Staying; Pictures, Clips, Sounds; Older tries, Dead ends, Not on the canvas, In the Library trash, Big; age; folder or canvas group. Tick shown, Untick shown, Keep shown. A Flow or List view (one row per generation, biggest first, with a tick for the whole generation). Right-click a file: Keep it, Tick, Keep it and tick the rest of its generation, Tick everything made from it, Untick what it was made from.
- **Before clearing**, a summary says what stays and why, and names the files that were used to make something that stays (left out unless you tick Clear these too); your own files are flagged because they cannot be made again.
- **Clearing** deletes the files from the disk and removes them from the canvas; a canvas group left empty goes too. The recipe (model, prompt, settings, seed, inputs) and a small picture stay. The window then reminds you that ComfyUI keeps its own copies in its `input` and `output` folders, which you can empty yourself when no job is running.
- **Library › Cleared:** cleared files with their recipe and when they were cleared. Make again (one or several) runs the same recipe and seed; the result lands on the canvas. Files whose inputs were cleared too, or whose model setup is gone, say so.
- **New project** asks for the name first, then where to put it, and makes a folder with that name there ("My film 2" when the name is taken), so files never land loose in the folder you picked. Characters Windows does not allow in folder names become spaces. Picking an empty folder that already has the project's name uses it as it is. The next New project starts in the same place.
- **Cleaner Settings › ComfyUI:** each optional model (SAM3.1, BiRefNet) is one line: state, name, and icon buttons for the download page, copying the file name and checking again. What it is for shows on hover; where to put the file sits behind a (!) icon. The notes under Server address, Optional tools, Workflows, Models and Your workflows, and a workflow's missing parts, moved behind (i)/(!) help icons. A new shared help icon (`InfoTip`) does this anywhere in the app: hover shows it, a click keeps it open.
- **Settings › Controls** (was Keyboard): the shortcuts you can change, then every mouse action, modifier and fixed key by area: anywhere (hold Alt for a big preview, right-click, Esc), canvas, timeline, Library, Create, project history, Story, join and continuity, and Edit (view, selection, drawing, and every tool's key). A search box finds any control. The logo menu item and Ctrl+K now say Controls.
- **Clean screens everywhere:** explanations that sat as paragraphs moved behind (i) help icons next to their heading or label, across Settings (LLM, Guides, Keyboard, Appearance, Defaults), the Create form, Library, Projects, History, Activity, the film panel, Edit's AI panel, Assistant, the Make again / Trim / Prepare input / Upscale / workflow import dialogs, and the Story screens. Errors and warnings you need to act on still show in place, shortened where they were long.
- **Timeline width:** the tracks always fill the whole width of the timeline and reach half a view past the end of the film; before, a short film or zooming out left the right part empty (the tracks had a fixed 800 px minimum and ruler labels stuck out past them).
- **Window layout:** the flow chart fills the whole window in both modes (History mode used to squeeze it into a thin strip, because it has no filter bar). It opens on the newest work, at the right and centred on its row; Newest jumps back there.
- After a film export, a short message offers Review… when 500 MB or more is not used by anything.
- Toasts can carry an action button.

</details>

<details>
<summary><b>0.3.5</b> (8 Dec 2026): Upscale when you export</summary>

- **Upscale on export:** tick the AI upscale box in the Export window, for the film or for the zip of clips. Same three methods (RTX Video Super Resolution, SeedVR2, ESRGAN models) and size choices as the Upscale dialog; a method that is not installed says what is missing.
- **Film:** rendered at the timeline size, then upscaled. Both files are kept, the normal one and one marked "(upscaled WxH)". If the upscale fails or is cancelled, the normal film is still there.
- **Zip:** every video clip is upscaled on its own, each file once; clips already that big go in unchanged. The upscaled copies exist only in the zip, and your originals stay.
- **Memory:** *In pieces* upscales a long video a few seconds at a time, cut at clip cuts where possible, and joins it again; *In one go* sends it whole. The sound is copied from the source.
- Activity shows which piece or clip is being upscaled.

</details>

<details>
<summary><b>0.3.4</b> (8 Dec 2026): Unsloth support and Delete forever</summary>

- **Unsloth** is detected and controlled like LM Studio: models are listed, loaded with your context length, and unloaded to free the graphics card before ComfyUI generates. Pictures, thinking levels and growing the context for long prompts work too.
- **API key field** in Settings → LLM, for servers that ask for one. The key is stored encrypted and only sent to the address it was saved for.
- **Delete forever** removes generated files too (before, only unused imports could go), and is in the right-click menu of the canvas and of the Library. Files on the timeline or used by a running job are kept.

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
| `packages/director` | prompt writing: Enhance |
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
