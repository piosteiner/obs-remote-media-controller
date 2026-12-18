import { useRef, useState } from 'react'
import { Upload, X } from 'lucide-react'
import { playerAPI } from '../../services/api'
import { isDemo } from '../../demo/mode'

/**
 * MusicUpload Component
 * Music files, or videos whose sound is taken out, into the player's library: chosen or dropped, one after the other.
 * The server gets the sound ready in the background (the library shows when). onUploaded(track): after a single file.
 */
function MusicUpload({ onUploaded }) {
  const [items, setItems] = useState([]) // { key, name, progress 0–1, error } — the waiting, running and failed ones
  const [over, setOver] = useState(false)
  const inputRef = useRef(null)
  const chain = useRef(Promise.resolve())

  const patch = (key, change) => setItems((list) => list.map((x) => (x.key === key ? { ...x, ...change } : x)))
  const drop = (key) => setItems((list) => list.filter((x) => x.key !== key))

  const add = (fileList) => {
    const files = [...fileList]
    const batch = files.map((file) => ({ key: crypto.randomUUID(), file }))
    setItems((list) => [...list, ...batch.map(({ key, file }) => ({ key, name: file.name, progress: 0 }))])
    for (const { key, file } of batch) {
      chain.current = chain.current.then(async () => {
        try {
          const r = await playerAPI.upload(file, (progress) => patch(key, { progress }))
          drop(key)
          if (files.length === 1) onUploaded?.(r.data)
        } catch (e) {
          patch(key, { error: e?.error?.message || e?.message || 'The upload failed' })
        }
      })
    }
  }

  return (
    <section
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files) }}
      className={`rounded-lg border p-4 ${over ? 'bg-primary-50 dark:bg-primary-900/40 border-primary-400' : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700'}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex-1">
          <h2 className="font-semibold text-gray-900 dark:text-gray-100">Upload music</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Music files, or videos: only their sound is kept. Drop them here or choose them{isDemo() ? ' — in the demo they stay in this browser' : ''}.
          </p>
        </div>
        <input ref={inputRef} type="file" multiple accept="audio/*,video/*,.m4a,.flac,.ogg,.opus,.mkv" className="hidden" aria-label="Music or video files"
          onChange={(e) => { add(e.target.files); e.target.value = '' }} />
        <button type="button" onClick={() => inputRef.current?.click()}
          className="flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 text-white rounded-lg font-medium hover:bg-primary-700">
          <Upload className="w-4 h-4" /> Choose files
        </button>
      </div>
      {items.length > 0 && (
        <ul className="mt-3 space-y-2">
          {items.map((x) => (
            <li key={x.key} className="text-sm">
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0 truncate text-gray-900 dark:text-gray-100">{x.name}</span>
                {x.error
                  ? <button type="button" onClick={() => drop(x.key)} title="Dismiss" aria-label="Dismiss" className="p-1 text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"><X className="w-4 h-4" /></button>
                  : <span className="text-gray-500 dark:text-gray-400 tabular-nums">{Math.round(x.progress * 100)} %</span>}
              </div>
              {x.error
                ? <p className="text-red-600 dark:text-red-400">{x.error}</p>
                : <div className="h-1 mt-1 rounded bg-gray-200 dark:bg-gray-700 overflow-hidden"><div className="h-full bg-primary-600" style={{ width: `${x.progress * 100}%` }} /></div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default MusicUpload
