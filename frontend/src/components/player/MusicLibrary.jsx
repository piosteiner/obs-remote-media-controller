import { useEffect, useMemo, useRef, useState } from 'react'
import { Play, ListPlus, CloudRain, Music, Edit2, Trash2, Search, ExternalLink, RotateCw } from 'lucide-react'
import TrackThumb from './TrackThumb'
import TrimEditor, { validTrim } from './TrimEditor'
import Modal from '../common/Modal'
import useToastStore from '../../store/toast'
import { playerAPI } from '../../services/api'
import { DECKS, deckFor, otherDeck, playerAction, formatTime } from '../../services/player'
import { isDemo } from '../../demo/mode'

const SORTS = [['name', 'Name A–Z'], ['new', 'Newest first'], ['sound', 'Sound']]
const SORT_KEY = 'obs-library-sort'
const chip = (on) => `px-2.5 py-0.5 rounded-full text-xs border transition-colors ${on
  ? 'bg-primary-600 border-primary-600 text-white'
  : 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:border-primary-400'}`

/**
 * MusicLibrary Component
 * The player's library — the Grimoire's music section (grimoire.piogino.ch/music; in the demo, this browser's): search,
 * sort, filters by sound, setting and mood (all chosen ones must fit), and per track play now, queue, edit, delete.
 * Uploaded tracks are in the same list (kept on the controller's server); every track can be trimmed in its editor.
 * Ambience plays in the ambience player, everything else in the music one; either can be played in the other.
 * Reads it again when any device changes it ('library:changed'). editRequest: a track to open in the editor (a link
 * just saved from the form above).
 */
function MusicLibrary({ editRequest }) {
  const [lib, setLib] = useState(null)
  const [error, setError] = useState(null)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState(() => { try { return localStorage.getItem(SORT_KEY) || 'name' } catch { return 'name' } })
  const [f, setF] = useState({ sound: '', settings: [], moods: [] })
  const [editing, setEditing] = useState(null)

  const load = (fresh) => playerAPI.library(fresh).then((r) => { setLib(r.data); setError(null) }).catch((e) => setError(e?.error?.message || e?.message || 'The library could not be loaded'))
  useEffect(() => {
    load()
    const again = () => load(true)
    window.addEventListener('library:changed', again)
    return () => window.removeEventListener('library:changed', again)
  }, [])
  useEffect(() => { if (editRequest) setEditing(editRequest) }, [editRequest])

  const chooseSort = (v) => { setSort(v); try { localStorage.setItem(SORT_KEY, v) } catch { /* private window */ } }
  const toggle = (key, v) => setF((x) => ({ ...x, [key]: x[key].includes(v) ? x[key].filter((y) => y !== v) : [...x[key], v] }))

  const tracks = lib?.tracks || []
  // only the settings and moods some track has, in the section's order, with their numbers
  const used = (key) => (lib?.options?.[key] || []).map((o) => [o, tracks.filter((t) => t[key].includes(o)).length]).filter(([, n]) => n)
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const sounds = lib?.options?.sounds || []
    return tracks
      .filter((t) => (!f.sound || t.sound === f.sound) && f.settings.every((s) => t.settings.includes(s)) && f.moods.every((m) => t.moods.includes(m)))
      .filter((t) => { const hay = [t.name, t.channel, t.sound, ...t.settings, ...t.moods].join(' ').toLowerCase(); return words.every((w) => hay.includes(w)) })
      .sort((a, b) => (sort === 'new' ? (b.addedAt || '').localeCompare(a.addedAt || '')
        : sort === 'sound' ? (sounds.indexOf(a.sound) - sounds.indexOf(b.sound)) || a.name.localeCompare(b.name)
          : a.name.localeCompare(b.name)))
  }, [tracks, q, f, sort, lib])
  const filtering = !!(q || f.sound || f.settings.length || f.moods.length)

  const remove = async (t) => {
    if (!window.confirm(`Delete “${t.name}” from the library${isDemo() ? '' : t.upload ? ' and its file from the server' : ' (the Grimoire’s music section)'}?`)) return
    const r = await playerAction((api) => api.removeSaved(t.id))
    if (r?.success) useToastStore.getState().success('Deleted')
  }

  return (
    <section className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className="font-semibold text-gray-900 dark:text-gray-100 flex-1">
          Library <span className="font-normal text-gray-500 dark:text-gray-400">({filtering ? `${shown.length} of ${tracks.length}` : tracks.length})</span>
        </h2>
        {!isDemo() && <a href="https://grimoire.piogino.ch/music" target="_blank" rel="noreferrer" className="text-xs text-gray-500 dark:text-gray-400 hover:text-primary-600 dark:hover:text-primary-400 inline-flex items-center gap-1">in the Grimoire <ExternalLink className="w-3 h-3" /></a>}
        <button type="button" onClick={() => load(true)} title="Load the library again" className="p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700"><RotateCw className="w-4 h-4" /></button>
      </div>

      <div className="flex flex-col sm:flex-row gap-2 mb-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" />
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names, channels, settings, moods…" aria-label="Search the library"
            className="w-full pl-9 pr-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500" />
        </div>
        <select value={sort} onChange={(e) => chooseSort(e.target.value)} aria-label="Sort" className="px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg">
          {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {lib && (
        <div className="space-y-1.5 mb-3 text-xs">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sound">
            {(lib.options.sounds || []).map((s) => <button key={s} type="button" className={chip(f.sound === s)} aria-pressed={f.sound === s} onClick={() => setF((x) => ({ ...x, sound: x.sound === s ? '' : s }))}>{s}</button>)}
          </div>
          {[['settings', 'Setting'], ['moods', 'Mood']].map(([key, label]) => (
            <div key={key} className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
              {used(key).map(([o, n]) => <button key={o} type="button" className={chip(f[key].includes(o))} aria-pressed={f[key].includes(o)} onClick={() => toggle(key, o)}>{o} <span className="opacity-60">{n}</span></button>)}
            </div>
          ))}
          {filtering && <button type="button" onClick={() => { setQ(''); setF({ sound: '', settings: [], moods: [] }) }} className="text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white underline">Clear filters</button>}
        </div>
      )}

      {lib?.warning && <p className="mb-2 text-sm text-amber-700 dark:text-amber-400">{lib.warning}</p>}
      {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        : !lib ? <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
          : !tracks.length ? <p className="text-sm text-gray-500 dark:text-gray-400">No links yet. Use “Save” on a link to keep it here, or upload music.</p>
            : !shown.length ? <p className="text-sm text-gray-500 dark:text-gray-400">Nothing matches.</p>
              : (
                <ul className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
                  {shown.map((t) => (
                    <li key={t.id} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 p-2 rounded-lg border border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700">
                      <TrackThumb videoId={t.videoId} className="w-20" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate" title={t.name}>{t.name}</p>
                        {t.upload && t.status !== 'ready' ? (
                          <p className={`text-xs truncate ${t.status === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`} title={t.error}>
                            {t.status === 'failed' ? t.error : 'Getting the sound ready…'}
                          </p>
                        ) : <p className="text-xs text-gray-500 dark:text-gray-400 truncate" title={[t.sound, ...t.settings, ...t.moods, lengthOf(t), t.channel].filter(Boolean).join(' · ')}>
                          {[t.sound, [...t.settings, ...t.moods].join(', '), lengthOf(t)].filter(Boolean).join(' · ') || 'no details yet'}
                        </p>}
                      </div>
                      <div className="flex items-center justify-end w-full sm:w-auto">
                        <IconButton title={`Play now as ${name(deckFor(t))}`} disabled={!playable(t)} onClick={() => play(t, deckFor(t))}><Play className="w-4 h-4" /></IconButton>
                        <IconButton title={`Play as ${name(otherDeck(deckFor(t)))} instead`} disabled={!playable(t)} onClick={() => play(t, otherDeck(deckFor(t)))}>{deckFor(t) === 'music' ? <CloudRain className="w-4 h-4" /> : <Music className="w-4 h-4" />}</IconButton>
                        <IconButton title={`Add to the ${name(deckFor(t))} queue`} disabled={!playable(t)} onClick={() => playerAction((api) => api.queueTrack(t), undefined, deckFor(t))}><ListPlus className="w-4 h-4" /></IconButton>
                        <IconButton title="Edit name, sound, setting and mood, or trim" onClick={() => setEditing(t)}><Edit2 className="w-4 h-4" /></IconButton>
                        <IconButton title="Delete from the library" danger onClick={() => remove(t)}><Trash2 className="w-4 h-4" /></IconButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

      {editing && lib && <TrackEditor track={tracks.find((t) => t.id === editing.id) || editing} options={lib.options} onClose={() => setEditing(null)} />}
    </section>
  )
}

const name = (deck) => DECKS[deck].label.toLowerCase()
const play = (t, deck) => playerAction((api) => api.loadTrack(t), undefined, deck)
const playable = (t) => !t.upload || t.status === 'ready'
// how long it plays: an upload's is known; a trimmed link's says from where to where
const lengthOf = (t) => {
  const trimmed = t.start || t.end
  if (t.seconds) return formatTime((t.end ?? t.seconds) - (t.start || 0)) + (trimmed ? ' (trimmed)' : '')
  return trimmed ? `${formatTime(t.start || 0)}–${t.end ? formatTime(t.end) : 'end'}` : t.length
}

// name, sound, settings, moods and trim of a track — saved to the library. track: as the library has it now, so an
// upload can be trimmed here as soon as its sound is ready
function TrackEditor({ track, options, onClose }) {
  const [v, setV] = useState({ name: track.name, sound: track.sound || '', settings: track.settings || [], moods: track.moods || [], start: track.start ?? null, end: track.end ?? null })
  const [busy, setBusy] = useState(false)
  // an upload's name is taken from the file once that is read, unless it was changed here
  const named = useRef(track.name)
  useEffect(() => {
    const before = named.current
    named.current = track.name
    setV((x) => (x.name === before ? { ...x, name: track.name } : x))
  }, [track.name])
  const toggle = (key, o) => setV((x) => ({ ...x, [key]: x[key].includes(o) ? x[key].filter((y) => y !== o) : [...x[key], o] }))
  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    const r = await playerAction((api) => api.updateSaved(track.id, { ...v, name: v.name.trim(), sound: v.sound || null }))
    setBusy(false)
    if (r?.success) { useToastStore.getState().success('Saved'); onClose() }
  }
  const group = (key, label, list) => list.length > 0 && (
    <div>
      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{label}</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {list.map((o) => <button key={o} type="button" className={chip(key === 'sound' ? v.sound === o : v[key].includes(o))} aria-pressed={key === 'sound' ? v.sound === o : v[key].includes(o)}
          onClick={() => (key === 'sound' ? setV((x) => ({ ...x, sound: x.sound === o ? '' : o })) : toggle(key, o))}>{o}</button>)}
      </div>
    </div>
  )
  return (
    <Modal isOpen onClose={onClose} title={track.upload ? 'Edit track' : 'Edit link'} maxWidth="max-w-xl">
      <form onSubmit={save} className="space-y-4">
        <div className="flex gap-3 items-center">
          <TrackThumb videoId={track.videoId} className="w-24" />
          <label className="flex-1 block">
            <span className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Name</span>
            <input type="text" value={v.name} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} autoFocus
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500" />
          </label>
        </div>
        {playable(track) ? <TrimEditor track={track} start={v.start} end={v.end} onChange={(trim) => setV((x) => ({ ...x, ...trim }))} />
          : track.status === 'failed' ? <p className="text-sm text-red-600 dark:text-red-400">{track.error}</p>
            : <p className="text-sm text-gray-500 dark:text-gray-400">Getting the sound ready… Then it can be played and trimmed here.</p>}
        {group('sound', 'Sound', options.sounds || [])}
        {group('settings', 'Setting', options.settings || [])}
        {group('moods', 'Mood', options.moods || [])}
        <div className="flex gap-3">
          <button type="button" onClick={onClose} className="flex-1 px-4 py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg font-medium hover:bg-gray-200 dark:hover:bg-gray-600">Cancel</button>
          <button type="submit" disabled={busy || !v.name.trim() || !validTrim(track, v)} className="flex-1 px-4 py-2 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700 disabled:opacity-50">Save</button>
        </div>
      </form>
    </Modal>
  )
}

export function IconButton({ title, onClick, disabled, danger, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`p-2 rounded-lg text-gray-500 dark:text-gray-400 disabled:opacity-30 ${danger ? 'hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30' : 'hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700'}`}
    >
      {children}
    </button>
  )
}

export default MusicLibrary
