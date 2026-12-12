import { confirmUser } from './Ask.tsx';
import { api } from './shared.tsx';

/** Ask, then delete files from the disk. Clips on the timeline are left alone: the film would lose them. */
export async function deleteForever(ids: string[], usage: Map<string, number>, notify: (m: string) => void): Promise<boolean> {
  const used = ids.filter((id) => (usage.get(id) ?? 0) > 0), free = ids.filter((id) => !used.includes(id));
  const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;
  if (!free.length) { notify(`${used.length === 1 ? 'This file is' : 'These files are'} on the timeline. Remove ${used.length === 1 ? 'it' : 'them'} there first.`); return false; }
  const ok = await confirmUser(`Delete ${files(free.length)} forever?`,
    `This removes ${free.length === 1 ? 'the file' : 'the files'} from the disk and cannot be undone. ${free.length === 1 ? 'It also leaves' : 'They also leave'} the canvas and anything else that uses them.${used.length ? ` ${files(used.length)} on the timeline will be kept.` : ''}`,
    'Delete forever', true);
  if (!ok) return false;
  const r = await api.libraryPurge(free);
  const kept = r.kept + used.length;
  notify(`${r.deleted} deleted forever${kept ? `, ${kept} kept (${used.length ? 'on the timeline' : 'in use by a job'})` : ''}`);
  return true;
}
