/* Two things every picture, clip and sound in the app has, wherever it is shown (mounted once, in the app):
   hold Alt over it to see it large (always silent), and right-click it for Show on canvas (where it has no menu of its own). */
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { C, api, assetUrl, proxyUrl, thumbUrl, type Asset } from './shared.tsx';
import { openEditArea } from './editArea/open.ts';
import { Menu, type MenuItem } from './ui/ui.tsx';

const ID = /^driftboard-(?:thumb|asset|proxy):\/\/([^/?#]+)/;
const idOf = (url: string | null | undefined) => ID.exec(url ?? '')?.[1];
const urlIn = (css: string) => /url\(["']?([^"')]+)/.exec(css)?.[1];

/** Put an asset on the canvas when it is not there yet, then go to it. */
export const showOnCanvas = (assetId: string) => window.dispatchEvent(new CustomEvent('driftboard-show-canvas', { detail: assetId }));
/** What Alt and the right-click menu point at: the asset (or plain picture) under an element. Big viewers and drawing surfaces are left alone. */
export function mediaUnder(el: Element | null): { el: Element; id?: string; src?: string } | null {
  if (!el || el.closest('.stage, .mPeek, .noPeek, canvas, .cropBox')) return null;
  for (let n: Element | null = el, i = 0; n && i < 5; n = n.parentElement, i++) {
    const own = (n as HTMLElement).dataset?.peek; if (own) return { el: n, id: own };
    if (n instanceof HTMLImageElement || n instanceof HTMLVideoElement) { const s = n.currentSrc || n.src; const id = idOf(s); if (id) return { el: n, id }; if (n instanceof HTMLImageElement && /^(data|blob):/.test(s)) return { el: n, src: s }; }
    const bg = (n as HTMLElement).style?.backgroundImage; if (bg) { const id = idOf(urlIn(bg)); if (id) return { el: n, id }; }
    // a small frame around exactly one picture (tiles, canvas nodes, chips): the picture itself may not take the pointer
    const r = n.getBoundingClientRect(); if (r.width > 420 || r.height > 420) return null;
    const pics = n.querySelectorAll('img, video');
    const ids = [...new Set([...pics].map((x) => idOf((x as HTMLImageElement).currentSrc || (x as HTMLImageElement).src)).filter(Boolean))];
    if (ids.length === 1) return { el: n, id: ids[0] };
    if (ids.length > 1) return null;
  }
  return null;
}

function Peek({ asset, src, r }: { asset?: Asset; src?: string; r: DOMRect }) {
  const [natural, setNatural] = useState<number | null>(null);
  const vw = window.innerWidth, vh = window.innerHeight, M = 8, G = 10;
  const ar = asset?.width && asset.height ? asset.width / asset.height : natural ?? 16 / 9;
  const pref = Math.min(vw * 0.4, 720);
  const fit = (aw: number, ah: number) => { let w = Math.min(pref, aw); let h = w / ar; if (h > ah) { h = ah; w = h * ar; } return { w: Math.max(0, w), h: Math.max(0, h) }; };
  const opts = [
    { side: 'right', ...fit(vw - r.right - G - M, vh - 2 * M) }, { side: 'left', ...fit(r.left - G - M, vh - 2 * M) },
    { side: 'below', ...fit(vw - 2 * M, vh - r.bottom - G - M) }, { side: 'above', ...fit(vw - 2 * M, r.top - G - M) },
  ];
  const best = opts.reduce((a, o) => (o.w * o.h > a.w * a.h + 1 ? o : a));
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  const { w, h } = best;
  const left = best.side === 'right' ? r.right + G : best.side === 'left' ? r.left - G - w : clamp(r.left + r.width / 2 - w / 2, M, vw - M - w);
  const top = best.side === 'below' ? r.bottom + G : best.side === 'above' ? r.top - G - h : clamp(r.top + r.height / 2 - h / 2, M, vh - M - h);
  return createPortal(
    <div className="mPeek" style={{ left, top, width: w, height: h }} aria-hidden="true">
      {asset?.kind === 'video' ? <video src={proxyUrl(asset.id)} autoPlay muted loop playsInline /> : <img src={src ?? (asset!.kind === 'image' ? assetUrl(asset!.id) : thumbUrl(asset!.id))} alt="" onLoad={(e) => setNatural(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))} />}
    </div>, document.body);
}

export function MediaPeek({ showInLibrary }: { showInLibrary: (id: string) => void }) {
  const { assets } = useContext(C);
  const [peek, setPeek] = useState<{ el: Element; id?: string; src?: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const at = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const look = (x: number, y: number) => setPeek((cur) => { const m = mediaUnder(document.elementFromPoint(x, y)); return m && cur && m.el === cur.el && m.id === cur.id ? cur : m; });
    const move = (e: MouseEvent) => { at.current = { x: e.clientX, y: e.clientY }; if (e.altKey && !e.buttons) look(e.clientX, e.clientY); else setPeek((c) => (c ? null : c)); };
    const down = (e: KeyboardEvent) => { if (e.key === 'Alt' && !e.repeat) look(at.current.x, at.current.y); else if (e.key !== 'Alt') setPeek(null); };
    const up = (e: KeyboardEvent) => { if (e.key === 'Alt') { setPeek(null); e.preventDefault(); } };   // without this Windows gives the focus to the window menu
    const off = () => setPeek(null);
    const ctx = (e: MouseEvent) => {
      if (e.defaultPrevented) return;   // this place has its own menu
      const t = e.target as HTMLElement | null; if (!t || t.closest('input, textarea, [contenteditable=true]')) return;
      const m = mediaUnder(t); if (!m?.id) return;
      e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, id: m.id });
    };
    window.addEventListener('mousemove', move); window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', off); window.addEventListener('wheel', off, { passive: true }); window.addEventListener('contextmenu', ctx);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', off); window.removeEventListener('wheel', off); window.removeEventListener('contextmenu', ctx); };
  }, []);
  const a = peek?.id ? assets.get(peek.id) : undefined;
  const items: MenuItem[] = menu ? [
    ...(assets.get(menu.id)?.kind === 'image' ? [{ label: 'Edit area…', icon: 'brush' as const, sub: 'Change only a selected part of the picture', onClick: () => openEditArea({ assetId: menu.id }) }] : []),
    { label: 'Show on canvas', icon: 'pin', onClick: () => showOnCanvas(menu.id) },
    { label: 'Show in Library', icon: 'image', onClick: () => showInLibrary(menu.id) },
    { label: 'Show in Explorer', icon: 'ext', onClick: () => void api.assetReveal(menu.id) },
  ] : [];
  return <>
    {peek && peek.el.isConnected && (a || peek.src) && <Peek asset={a} src={peek.src} r={peek.el.getBoundingClientRect()} />}
    {menu && assets.get(menu.id) && <Menu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
  </>;
}
