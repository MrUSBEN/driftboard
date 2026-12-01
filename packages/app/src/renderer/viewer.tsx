/* Shared by the two viewers (Clip and Film): which copy of a clip they play, and the controls of the full-screen view. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { VolumeSlider } from './shared.tsx';
import { IconButton, Seg } from './ui/ui.tsx';

/* ---- preview quality: the light preview copy (default, back to it at every start) or the full-quality file ---- */
export type Quality = 'proxy' | 'full';
let quality: Quality = 'proxy';
const subs = new Set<() => void>();
export const getQuality = () => quality;
export const setQuality = (q: Quality) => { if (q === quality) return; quality = q; subs.forEach((f) => f()); };
export const useQuality = (): Quality => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, getQuality);
export function QualitySwitch() {
  const q = useQuality();
  return <Seg size="sm" label="Preview quality" value={q} onChange={setQuality} options={[{ value: 'proxy', label: 'Proxy', title: 'Play the light preview copies (smooth scrubbing)' }, { value: 'full', label: 'Full', title: 'Play the files at full quality, as they will be exported. Scrubbing may be slower.' }]} />;
}

/** Play/pause, seeking, time and volume over the full-screen picture. Shown on mouse movement, hidden after a moment; only drawn in full screen. */
export function FsControls({ playing, onToggle, value, max, step, onSeek, time, children }: { playing: boolean; onToggle: () => void; value: number; max: number; step: number; onSeek: (v: number) => void; time: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false), [show, setShow] = useState(true);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const wake = () => { setShow(true); clearTimeout(t); t = setTimeout(() => { if (!ref.current?.matches(':hover')) setShow(false); }, 2500); };
    const fs = () => { const st = ref.current?.closest('.stage'); const is = !!document.fullscreenElement && document.fullscreenElement === st; setOn(is); if (is) wake(); };
    document.addEventListener('fullscreenchange', fs); window.addEventListener('mousemove', wake); window.addEventListener('keydown', wake);
    return () => { clearTimeout(t); document.removeEventListener('fullscreenchange', fs); window.removeEventListener('mousemove', wake); window.removeEventListener('keydown', wake); };
  }, []);
  return (
    <div ref={ref} className={'fsBar' + (on ? ' on' : '') + (on && show ? ' show' : '')} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {on && <>
        <IconButton kind="quiet" icon={playing ? 'pause' : 'play'} label={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={onToggle} />
        <input className="scrub" type="range" aria-label="Position" min={0} max={Math.max(step, max)} step={step} value={Math.min(value, max)} onChange={(e) => onSeek(Number(e.target.value))} />
        <span className="mono xs">{time}</span>
        {children}
        <VolumeSlider />
        <IconButton kind="quiet" icon="x" label="Leave full screen (Esc)" onClick={() => void document.exitFullscreen()} />
      </>}
    </div>
  );
}
