/** Files an open form holds right now (the Create form's inputs): the clean-up never clears them. */
const holds = new Map<string, { ids: string[]; why: string }>();
const HEX = /[0-9a-f]{64}/g;
/** Remember what a form holds; `value` may be anything (its asset ids are found inside). */
export function setFormHold(key: string, value: unknown, why: string) {
  const ids = [...new Set(JSON.stringify(value ?? null).match(HEX) ?? [])];
  if (ids.length) holds.set(key, { ids, why }); else holds.delete(key);
}
export const formHolds = (): { assetId: string; why: string }[] => [...holds.values()].flatMap((h) => h.ids.map((assetId) => ({ assetId, why: h.why })));
