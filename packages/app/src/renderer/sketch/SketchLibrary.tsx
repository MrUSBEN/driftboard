/* Sketch tab: the sketch library, a slide-in window on the left. Two sections: rough sketches and saved cut-outs (shown on a chequerboard
   so they are never mistaken for full pictures). Folders, search, tags, rename, trash: the same tools as the project Library. */
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../ui/Icon.tsx';
import { Button, Dialog, Empty, Field as FieldBox, IconButton, Notice, Seg } from '../ui/ui.tsx';
import { ContextMenu, ParamDialog, type Field, type MenuItem } from '../CanvasMenu.tsx';
import { confirmUser } from '../Ask.tsx';
import { addFolder, moveEntries, patchEntries, purgeEntries, removeFolder, renameEntry, renameFolder, tagEntries, trashEntries, useSketchLib, type LibEntry } from './library.ts';

type Section = 'all' | 'sketch' | 'cutout' | 'trash';
type Dlg = { title: string; fields: Field[]; ok: (v: Record<string, string>) => void; message?: string; okLabel?: string; danger?: boolean };
const MIME = 'application/x-sketch-entry';

export function SketchLibrary({ onClose, onOpen, onInsert, hasTab, notify }: { onClose: () => void; onOpen: (e: LibEntry) => void; onInsert: (e: LibEntry) => void; hasTab: boolean; notify: (m: string) => void }) {
  const L = useSketchLib();
  const [section, setSection] = useState<Section>('all');
  const [q, setQ] = useState(''); const [tag, setTag] = useState(''); const [folder, setFolder] = useState('');
  const [sel, setSel] = useState<string[]>([]); const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [fmenu, setFmenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [dlg, setDlg] = useState<Dlg | null>(null); const [bulk, setBulk] = useState<string[] | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);

  const text = (e: LibEntry) => `${e.name} ${(e.tags ?? []).join(' ')} ${e.note ?? ''}`.toLowerCase();
  const found = (e: LibEntry) => (!tag || e.tags?.includes(tag)) && (!q.trim() || text(e).includes(q.trim().toLowerCase()));
  const live = L.items.filter((e) => !e.trashed && found(e));
  const counts = { all: live.length, sketch: live.filter((e) => e.kind === 'sketch').length, cutout: live.filter((e) => e.kind === 'cutout').length, trash: L.items.filter((e) => e.trashed && found(e)).length };
  const trashView = section === 'trash'; const searching = !!q.trim() || !!tag;
  const list = L.items.filter((e) => found(e) && (trashView ? !!e.trashed : !e.trashed && (section === 'all' || e.kind === section) && (searching || (e.folder ?? '') === folder)));
  const parentOf = (f: string) => f.split('/').slice(0, -1).join('/'); const leaf = (f: string) => f.split('/').pop() ?? f;
  const subfolders = L.folders.filter((f) => parentOf(f) === folder);
  const inside = (f: string) => L.items.filter((e) => !e.trashed && (section === 'all' || e.kind === section) && ((e.folder ?? '') === f || (e.folder ?? '').startsWith(f + '/'))).length;
  const tags = useMemo(() => { const m = new Map<string, number>(); for (const e of L.items) if (!e.trashed) for (const t of e.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1); return [...m.entries()]; }, [L.items, L.rev]);   // eslint-disable-line react-hooks/exhaustive-deps
  const selSet = new Set(sel);
  const byId = (id: string) => L.items.find((e) => e.id === id)!;

  const click = (ev: React.MouseEvent, id: string) => {
    if (ev.shiftKey && anchor.current) { const a = list.findIndex((x) => x.id === anchor.current), b = list.findIndex((x) => x.id === id); if (a >= 0 && b >= 0) { const [lo, hi] = a < b ? [a, b] : [b, a]; setSel(list.slice(lo, hi + 1).map((x) => x.id)); return; } }
    if (ev.ctrlKey || ev.metaKey) { setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); anchor.current = id; return; }
    setSel([id]); anchor.current = id;
  };
  const askRename = (id: string) => setDlg({ title: 'Rename', okLabel: 'Rename', fields: [{ key: 'name', label: 'Name', type: 'text', value: byId(id).name }], ok: (v) => { setDlg(null); void renameEntry(id, v.name); } });
  const askDetails = (id: string) => { const e = byId(id); setDlg({ title: 'Details', okLabel: 'Save', fields: [{ key: 'name', label: 'Name', type: 'text', value: e.name }, { key: 'tags', label: 'Tags (comma separated)', type: 'text', value: (e.tags ?? []).join(', ') }, { key: 'note', label: 'Note', type: 'text', value: e.note ?? '' }], ok: (v) => { setDlg(null); void patchEntries([id], { name: v.name.trim() || e.name, tags: v.tags.split(',').map((t) => t.trim()).filter(Boolean), note: v.note }); } }); };
  const askTags = (ids: string[]) => setDlg({ title: `Add tags to ${ids.length} items`, okLabel: 'Add', fields: [{ key: 'tags', label: 'Tags (comma separated)', type: 'text', value: '' }], ok: (v) => { setDlg(null); const t = v.tags.split(',').map((x) => x.trim()).filter(Boolean); if (t.length) void tagEntries(ids, t); } });
  const askMove = (ids: string[]) => setDlg({ title: `Move ${ids.length} ${ids.length === 1 ? 'item' : 'items'} to a folder`, okLabel: 'Move', message: 'Pick a folder, or type a new one (use / for a subfolder). Leave both empty to take them out of every folder.',
    fields: [{ key: 'pick', label: 'Existing folder', type: 'select', value: '', options: [{ value: '', label: '(top level, no folder)' }, ...L.folders.map((f) => ({ value: f, label: f }))] }, { key: 'name', label: 'Or a new folder', type: 'text', value: '', placeholder: 'e.g. Characters/Heroes' }],
    ok: (v) => { setDlg(null); const to = v.name.trim() || v.pick; void moveEntries(ids, to); setSel([]); notify(to ? `Moved ${ids.length} to ${to}` : `Took ${ids.length} out of their folders`); } });
  const askNewFolder = (parent = folder) => setDlg({ title: parent ? `New folder in ${parent}` : 'New folder', okLabel: 'Create', fields: [{ key: 'name', label: 'Name', type: 'text', value: '' }], ok: (v) => { setDlg(null); const n = v.name.replace(/\//g, ' ').trim(); if (!n) return; const p = parent ? `${parent}/${n}` : n; addFolder(p); setFolder(p); } });
  const askRenameFolder = (f: string) => setDlg({ title: 'Rename folder', okLabel: 'Rename', fields: [{ key: 'name', label: 'Name', type: 'text', value: leaf(f) }], ok: (v) => { setDlg(null); const n = v.name.replace(/\//g, ' ').trim(); if (!n || n === leaf(f)) return; const to = parentOf(f) ? `${parentOf(f)}/${n}` : n; void renameFolder(f, to); if (folder === f || folder.startsWith(f + '/')) setFolder(to + folder.slice(f.length)); } });
  const askDeleteFolder = (f: string) => setDlg({ title: `Delete the folder “${leaf(f)}”?`, okLabel: 'Delete folder', danger: true, fields: [], message: `Only the folder goes. Its ${inside(f)} item${inside(f) === 1 ? '' : 's'} move up one level.`, ok: () => { setDlg(null); void removeFolder(f); if (folder === f || folder.startsWith(f + '/')) setFolder(parentOf(f)); } });
  const toTrash = (ids: string[]) => { void trashEntries(ids, true); setSel([]); notify(`Moved ${ids.length} to the Trash`); };
  const purge = async (ids: string[]) => { if (!(await confirmUser(`Delete ${ids.length} ${ids.length === 1 ? 'item' : 'items'} forever?`, 'This removes them from the edit library and the disk, together with the raw results of its AI edits. It cannot be undone. Pictures already sent to the canvas are not affected.', 'Delete forever', true))) return; await purgeEntries(ids); setSel([]); notify(`${ids.length} deleted forever`); };
  const dropTarget = (to: string) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(MIME)) { e.preventDefault(); setDropOn(to); } },
    onDragLeave: () => setDropOn((d) => (d === to ? null : d)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setDropOn(null); const id = e.dataTransfer.getData(MIME); if (!id) return; const ids = selSet.has(id) ? [...sel] : [id]; void moveEntries(ids, to); setSel([]); notify(`Moved ${ids.length} to ${to || 'the top level'}`); },
  });

  const one = sel.length === 1 ? byId(sel[0]!) : null;
  const items: MenuItem[] = trashView
    ? (sel.length ? [{ label: `Restore ${sel.length}`, icon: 'restore', onClick: () => { void trashEntries([...sel], false); setSel([]); } }, { sep: true }, { label: 'Delete forever…', icon: 'trash', danger: true, onClick: () => void purge([...sel]) }] : [{ label: 'Select all', icon: 'grid', onClick: () => setSel(list.map((x) => x.id)) }])
    : sel.length ? [
      ...(one ? [{ header: one.kind === 'cutout' ? 'Cut-out' : 'Edit' }, one.kind === 'sketch' ? { label: 'Open in a tab', icon: 'sketch' as const, onClick: () => onOpen(one) } : { label: 'Insert as a layer', icon: 'cutout' as const, disabled: !hasTab, onClick: () => onInsert(one) }, ...(one.kind === 'sketch' ? [{ label: 'Add to this sketch as a layer', icon: 'layers' as const, disabled: !hasTab, onClick: () => onInsert(one) }] : [])] : []),
      { header: 'Organise' },
      { label: one ? 'Rename…' : `Rename ${sel.length} in order…`, icon: 'pencil', onClick: () => (one ? askRename(one.id) : setBulk([...sel])) },
      ...(one ? [{ label: 'Details (tags, note)…', icon: 'tag' as const, onClick: () => askDetails(one.id) }] : [{ label: 'Add tags…', icon: 'tag' as const, onClick: () => askTags([...sel]) }]),
      { label: 'Move to folder…', icon: 'folder', onClick: () => askMove([...sel]) },
      { sep: true },
      { label: `Delete${sel.length > 1 ? ` ${sel.length}` : ''}…`, icon: 'trash', danger: true, sub: 'To the Trash', onClick: () => toTrash([...sel]) },
    ] : [{ label: 'Select all', icon: 'grid', onClick: () => setSel(list.map((x) => x.id)) }, { label: 'New folder…', icon: 'folder', onClick: () => askNewFolder() }];

  return (
    <div className="skLib" role="dialog" aria-label="Edit library" onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <div className="skPh"><b>Edit library</b><span className="sp" /><IconButton size="sm" icon="x" label="Close the library" onClick={onClose} /></div>
      <div className="skLibBody">
        <Seg label="Section" value={section} onChange={(v) => { setSection(v); setSel([]); }} options={[{ value: 'all', label: 'All', count: counts.all }, { value: 'sketch', label: 'Edits', count: counts.sketch }, { value: 'cutout', label: 'Cut-outs', count: counts.cutout }, { value: 'trash', label: 'Trash', icon: 'trash', count: counts.trash }]} />
        <div className="row"><Icon name="search" size="s" style={{ color: 'var(--faint)' }} /><input className="inp" placeholder="Search names, tags, notes" aria-label="Search the edit library" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {tags.length > 0 && !trashView && <div className="tags">{tags.map(([t, n]) => <button type="button" key={t} className={'chip' + (tag === t ? ' on' : '')} aria-pressed={tag === t} onClick={() => setTag(tag === t ? '' : t)}><Icon name="tag" size={11} />{t} <span className="faint">{n}</span></button>)}</div>}
        {!trashView && <div className="folderBar"><div className="row crumbs">
          {folder && <IconButton size="sm" icon="back" label="Up one folder" onClick={() => setFolder(parentOf(folder))} />}
          <button type="button" className={'crumb' + (dropOn === '' ? ' drop' : '')} aria-current={!folder} onClick={() => setFolder('')} {...dropTarget('')}><Icon name="sketch" size={12} />Edits</button>
          {folder.split('/').filter(Boolean).map((part, i, arr) => { const path = arr.slice(0, i + 1).join('/'); return <span key={path} className="row" style={{ gap: 2 }}><Icon name="chevR" size={11} style={{ color: 'var(--faint)' }} /><button type="button" className={'crumb' + (dropOn === path ? ' drop' : '')} aria-current={i === arr.length - 1} onClick={() => setFolder(path)} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setFmenu({ x: e.clientX, y: e.clientY, path }); }} {...dropTarget(path)}>{part}</button></span>; })}
          <span className="sp" /><Button size="sm" kind="quiet" icon="plus" onClick={() => askNewFolder()}>New folder</Button>
        </div></div>}
        {trashView && <Notice><span>Deleted items wait here. Restore them, or delete them forever.</span>{list.length > 0 && <Button size="sm" kind="danger" onClick={() => void purge(sel.length ? [...sel] : list.map((x) => x.id))}>{sel.length ? 'Delete selected forever…' : 'Empty the Trash…'}</Button>}</Notice>}
        {sel.length > 0 ? <div className="selBarP"><span className="small"><b>{sel.length}</b> selected</span><span className="sp" />
          {trashView ? <Button size="sm" icon="restore" onClick={() => { void trashEntries([...sel], false); setSel([]); }}>Restore</Button> : <>
            {one && <Button size="sm" kind="primary" icon={one.kind === 'sketch' ? 'sketch' : 'cutout'} disabled={one.kind === 'cutout' && !hasTab} onClick={() => (one.kind === 'sketch' ? onOpen(one) : onInsert(one))}>{one.kind === 'sketch' ? 'Open' : 'Insert'}</Button>}
            <IconButton size="sm" icon="folder" label="Move to a folder…" onClick={() => askMove([...sel])} />
            <IconButton size="sm" icon="pencil" label={one ? 'Rename…' : `Rename ${sel.length} in order…`} onClick={() => (one ? askRename(one.id) : setBulk([...sel]))} />
            <IconButton size="sm" icon="trash" kind="danger" label="Delete… (to the Trash)" onClick={() => toTrash([...sel])} />
          </>}
          <IconButton size="sm" icon="x" label="Clear the selection" onClick={() => setSel([])} /></div>
          : <span className="xs faint">{list.length} shown · {section === 'cutout' ? 'double-click inserts it as a layer' : section === 'all' ? 'double-click opens an edit or inserts a cut-out' : 'double-click opens it'} · right-click for more</span>}
        {!list.length && !(subfolders.length && !trashView && !searching) && <Empty icon={trashView ? 'trash' : section === 'cutout' ? 'cutout' : 'sketch'} title={trashView ? 'The Trash is empty' : section === 'cutout' ? 'No cut-outs yet' : section === 'all' ? 'Nothing saved yet' : 'No edits yet'}>{trashView ? undefined : section === 'cutout' || section === 'all' ? 'Select part of a layer, right-click, Save as cutout. Or right-click a layer.' : 'What you draw or change in Edit saves by itself and shows here.'}</Empty>}
        <div className="skGrid">
          {!trashView && !searching && subfolders.map((f) => <div key={'f:' + f} className={'skCard folder' + (dropOn === f ? ' drop' : '')} role="button" tabIndex={0} onClick={() => setFolder(f)} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setFmenu({ x: e.clientX, y: e.clientY, path: f }); }} {...dropTarget(f)}><div className="skTh"><Icon name="folder" size={30} /></div><div className="bd"><b>{leaf(f)}</b><span className="xs faint">{inside(f)} item{inside(f) === 1 ? '' : 's'}</span></div></div>)}
          {list.map((e) => <div key={e.id} className={'skCard' + (selSet.has(e.id) ? ' sel' : '') + (e.kind === 'cutout' ? ' cut' : '')} role="button" tabIndex={0} aria-pressed={selSet.has(e.id)} aria-label={e.name} draggable={!trashView}
            onDragStart={(ev) => { ev.dataTransfer.setData(MIME, e.id); ev.dataTransfer.effectAllowed = 'move'; }}
            onClick={(ev) => click(ev, e.id)} onDoubleClick={() => { if (trashView) return; if (e.kind === 'sketch') onOpen(e); else onInsert(e); }}
            onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); if (!selSet.has(e.id)) { setSel([e.id]); anchor.current = e.id; } setMenu({ x: ev.clientX, y: ev.clientY }); }}
            onKeyDown={(ev) => { if (ev.key === 'Enter') { if (e.kind === 'sketch') onOpen(e); else onInsert(e); } }}>
            <div className={'skTh' + (e.kind === 'cutout' ? ' skCheck' : '')}>{L.thumbs[e.id] ? <img src={L.thumbs[e.id]} alt="" draggable={false} /> : <Icon name={e.kind === 'cutout' ? 'cutout' : 'sketch'} size={26} />}
              <span className="flag">{e.kind === 'cutout' ? <i><Icon name="cutout" size={10} />cut-out</i> : e.layers ? <i><Icon name="layers" size={10} />{e.layers}</i> : null}</span>
              <span className="ck" aria-hidden="true">{selSet.has(e.id) && <Icon name="check" size={12} />}</span></div>
            <div className="bd"><b>{e.name}</b><span className="mono xs faint">{e.w}×{e.h}</span></div>
          </div>)}
        </div>
      </div>
      {fmenu && <ContextMenu x={fmenu.x} y={fmenu.y} onClose={() => setFmenu(null)} items={[{ label: 'Open', icon: 'folder', onClick: () => setFolder(fmenu.path) }, { label: 'New folder inside…', icon: 'plus', onClick: () => askNewFolder(fmenu.path) }, { label: 'Rename…', icon: 'pencil', onClick: () => askRenameFolder(fmenu.path) }, { sep: true }, { label: 'Delete folder…', icon: 'trash', danger: true, onClick: () => askDeleteFolder(fmenu.path) }]} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {dlg && <ParamDialog title={dlg.title} fields={dlg.fields} okLabel={dlg.okLabel} message={dlg.message} danger={dlg.danger} onOk={dlg.ok} onCancel={() => setDlg(null)} />}
      {bulk && <BulkRename ids={bulk} onCancel={() => setBulk(null)} onOk={(names) => { setBulk(null); for (const n of names) void renameEntry(n.id, n.name); notify(`Renamed ${names.length} items`); }} />}
    </div>
  );
}

function BulkRename({ ids, onOk, onCancel }: { ids: string[]; onOk: (names: { id: string; name: string }[]) => void; onCancel: () => void }) {
  const [base, setBase] = useState(''); const [start, setStart] = useState(1); const [pad, setPad] = useState(2);
  const names = ids.map((id, i) => ({ id, name: `${base.trim()} ${String(start + i).padStart(Math.max(1, pad), '0')}` }));
  return (
    <Dialog title={`Rename ${ids.length} items in order`} icon="pencil" onClose={onCancel} footer={<><Button onClick={onCancel}>Cancel</Button><Button kind="primary" disabled={!base.trim()} onClick={() => onOk(names)}>Rename</Button></>}>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <FieldBox label="Base name" style={{ flex: 2 }}><input className="inp" autoFocus value={base} placeholder="e.g. Tree" onChange={(e) => setBase(e.target.value)} /></FieldBox>
        <FieldBox label="Start at" style={{ flex: 1 }}><input className="inp mono" type="number" value={start} onChange={(e) => setStart(Number(e.target.value) || 1)} /></FieldBox>
        <FieldBox label="Digits" style={{ flex: 1 }}><input className="inp mono" type="number" min={1} max={6} value={pad} onChange={(e) => setPad(Number(e.target.value) || 1)} /></FieldBox>
      </div>
      <div className="lines">{names.slice(0, 6).map((n) => <div key={n.id} className="row"><b>{base.trim() ? n.name : '…'}</b></div>)}{names.length > 6 && <span className="xs faint">+{names.length - 6} more</span>}</div>
    </Dialog>
  );
}
