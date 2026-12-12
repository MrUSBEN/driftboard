/* What a new Batch card starts as. */
import { assignAssets, videoModelFor, type Manifest } from '../shared.tsx';
import { newId, type Card } from './model.ts';

/** A picture model that makes a picture from words alone, else from pictures. */
export const pictureModel = (profiles: Manifest[]) => profiles.filter((p) => p.kind === 'image').find((p) => !p.slots.some((s) => s.type === 'image' && s.required)) ?? profiles.find((p) => p.kind === 'image');

/** The card for a file: one picture starts a clip, a clip or a sound is a reference. */
export function assetCard(assetId: string, kind: string, name: string, profiles: Manifest[]): Card | undefined {
  const p = videoModelFor(profiles, { image: kind === 'image' ? 1 : 0, video: kind === 'video' ? 1 : 0, audio: kind === 'audio' ? 1 : 0 }) ?? profiles[0];
  if (!p) return undefined;
  return { id: newId(), draft: { profileId: p.id, values: { prompt: '' }, inputs: assignAssets(p, [assetId], () => kind), pool: [assetId], title: name } };
}
/** A card from words alone. */
export function textCard(text: string, profiles: Manifest[], n: number): Card | undefined {
  const p = pictureModel(profiles) ?? profiles[0];
  if (!p) return undefined;
  return { id: newId(), draft: { profileId: p.id, values: { prompt: text }, inputs: {}, title: `Card ${n}` } };
}
