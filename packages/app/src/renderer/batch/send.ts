/* Send pictures and clips to the Batch from anywhere (canvas, Library, timeline cut): each one becomes a card. */
import { api, type Asset } from '../shared.tsx';
import { addCards, getBatch } from './store.ts';
import { assetCard } from './make.ts';

export async function sendToBatch(ids: string[], assets: Map<string, Asset>, nameOf: (a: Asset) => string): Promise<{ cards: number; error?: string }> {
  const list = ids.map((id) => assets.get(id)).filter((a): a is Asset => !!a);
  if (!list.length) return { cards: 0, error: 'Pick a picture or a clip to send.' };
  if (!getBatch().loaded) return { cards: 0, error: 'The project is still loading: try again.' };
  const profiles = (await api.profiles()).filter((p) => p.enabled && !p.tool);
  const n = addCards(list.map((a) => assetCard(a.id, a.kind, nameOf(a), profiles)));
  if (!n) return { cards: 0, error: 'Turn a model on in Settings › ComfyUI first.' };
  window.dispatchEvent(new CustomEvent('driftboard-open-panel', { detail: 'batch' }));
  return { cards: n };
}
