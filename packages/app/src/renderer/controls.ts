/* Every mouse action, modifier and fixed key in the app, by area: Settings › Controls lists these under the shortcuts
   you can change (keys.ts). Keep this in step when an interaction is added or changed. */
import { TOOL_INFO } from './sketch/opts.ts';

export type Control = { keys: string; what: string };
export type ControlGroup = { group: string; items: Control[] };

export const FIXED_CONTROLS: ControlGroup[] = [
  { group: 'Anywhere', items: [
    { keys: 'Hold Alt over a picture or clip', what: 'Big preview of it (move the mouse to look at others)' },
    { keys: 'Right-click', what: 'Menu for what is under the pointer' },
    { keys: 'Esc', what: 'Close the open menu, dialog or window' },
    { keys: 'Enter', what: 'Confirm a name or a dialog' },
    { keys: 'Double-click a panel divider', what: 'Put the panel back to its size' },
  ] },
  { group: 'Canvas', items: [
    { keys: 'Drag empty canvas / middle button', what: 'Pan' },
    { keys: 'Wheel', what: 'Zoom' },
    { keys: 'Shift+drag', what: 'Select with a box' },
    { keys: 'Shift / Ctrl+click', what: 'Add to the selection' },
    { keys: 'Delete / Backspace', what: 'Delete the selected items (pointer over the canvas)' },
    { keys: 'Drag from the Library', what: 'Put a file on the canvas' },
  ] },
  { group: 'Timeline', items: [
    { keys: 'Ctrl+wheel', what: 'Zoom in and out' },
    { keys: 'Shift+Z', what: 'Fit the whole film' },
    { keys: 'Ctrl+A', what: 'Select every clip' },
    { keys: 'Click', what: 'Select a clip with its linked sound or video' },
    { keys: 'Alt+click', what: 'Select only this clip (not its linked part)' },
    { keys: 'Shift+click / Shift+drag', what: 'Add clips to the selection' },
    { keys: 'Backspace', what: 'Delete the selected clips' },
    { keys: 'Click or drag the ruler', what: 'Move the playhead' },
  ] },
  { group: 'Library', items: [
    { keys: 'Click', what: 'Select' },
    { keys: 'Ctrl+click', what: 'Add or remove one' },
    { keys: 'Shift+click', what: 'Select a range' },
    { keys: 'Drag onto the canvas', what: 'Place it' },
  ] },
  { group: 'Create form', items: [
    { keys: '@', what: 'Mention an input picture or clip in the prompt' },
    { keys: 'Up / Down, Enter or Tab', what: 'Pick from the @ list' },
  ] },
  { group: 'Project history', items: [
    { keys: 'Drag', what: 'Move around' },
    { keys: 'Wheel', what: 'Zoom' },
    { keys: 'Shift+wheel', what: 'Scroll sideways' },
    { keys: 'Click a file', what: 'Show its trail' },
    { keys: 'Right-click a file', what: 'Keep, clear, show on canvas…' },
    { keys: 'Clean up: click, Ctrl+click, Shift+click', what: 'Select one, add or remove one, select a run' },
    { keys: 'Clean up: drag', what: 'Select with a box (middle button moves the chart)' },
    { keys: 'Clean up: Ctrl+A / Delete', what: 'Select all shown / clear the selected files' },
  ] },
  { group: 'Batch', items: [
    { keys: 'Click a card', what: 'Open its form' },
    { keys: 'Ctrl+click or the round mark', what: 'Add or remove one' },
    { keys: 'Shift+click', what: 'Select a run' },
    { keys: 'Ctrl+A / Esc', what: 'Select all / none' },
    { keys: 'Delete', what: 'Remove the selected cards (the files stay)' },
    { keys: 'Drag cards', what: 'Set their order (used by To timeline)' },
    { keys: 'Drop files or Library items', what: 'New cards' },
  ] },
  { group: 'Join and continuity', items: [
    { keys: 'Left / Right', what: 'Move the compare line or the frame' },
    { keys: 'Double-click the compare line', what: 'Back to the middle' },
  ] },
  { group: 'Edit: view and files', items: [
    { keys: 'Wheel', what: 'Zoom' },
    { keys: 'Space+drag / middle button', what: 'Pan' },
    { keys: 'Ctrl+0', what: 'Fit the picture' },
    { keys: 'Ctrl+1', what: 'Actual size (100%)' },
    { keys: 'Ctrl+S', what: 'Save' },
    { keys: 'F2 / double-click a tab or layer', what: 'Rename' },
  ] },
  { group: 'Edit: selection', items: [
    { keys: 'Ctrl+A', what: 'Select all' },
    { keys: 'Ctrl+D', what: 'Select nothing' },
    { keys: 'Ctrl+I', what: 'Invert the selection' },
    { keys: 'Ctrl+J', what: 'Copy the selection to a new layer' },
    { keys: 'Ctrl+X', what: 'Cut the selection to a new layer' },
    { keys: 'Delete / Backspace', what: 'Clear the selected pixels' },
    { keys: 'Esc', what: 'Drop the selection (or reset the crop)' },
    { keys: 'Alt while selecting', what: 'Take away from the selection' },
  ] },
  { group: 'Edit: drawing', items: [
    { keys: '[ / ]', what: 'Smaller / bigger brush' },
    { keys: 'Shift+drag sideways', what: 'Brush, eraser or selection brush size' },
    { keys: 'Alt+click with the brush', what: 'Pick a colour' },
    { keys: 'Shift while drawing a shape', what: 'Square, circle, even triangle; lines snap to 15°' },
    { keys: 'Alt while drawing a shape', what: 'Draw from the centre' },
    { keys: 'Arrow keys (Move tool)', what: 'Nudge the layer 1 px, with Shift 10 px' },
    { keys: 'Ctrl+T', what: 'Resize and rotate' },
    { keys: 'Enter (Crop tool)', what: 'Apply the crop' },
    { keys: 'Ctrl+Enter (Text)', what: 'Finish the text; Esc cancels' },
  ] },
  { group: 'Edit: tools', items: Object.values(TOOL_INFO).map((t) => ({ keys: t.key, what: t.label })) },
];
