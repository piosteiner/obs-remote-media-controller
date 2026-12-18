import { useEffect, useRef, useState } from 'react'
import { Play, Pause, SkipForward } from 'lucide-react'
import useStore from '../../store'
import { expectedPosition, formatClock, parseClock } from '../../services/player'

const MIN_PART = 1 // seconds, as the server (shared/player.mjs)
const smallButton = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-300 dark:border-gray-600 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-40'

/**
 * TrimEditor Component
 * Where a track starts and ends (seconds; null: the track's own start or end). Nothing is cut: the file stays whole.
 * An uploaded track: its waveform with two handles, and a preview heard only on this device. A YouTube link: the two
 * times, also taken from the player while it plays that video.
 */
function TrimEditor({ track, start, end, onChange }) {
  const full = track.seconds || null
  const from = start ?? 0
  const to = end ?? full
  const setStart = (v) => onChange({ start: v > 0 ? v : null, end })
  const setEnd = (v) => onChange({ start, end: v == null || (full && v >= full - 0.05) ? null : v })

  // the preview: an own audio element, stopped at the end of the part
  const audioRef = useRef(null)
  const toRef = useRef(to)
  toRef.current = to
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(null)
  useEffect(() => {
    if (!track.audio) return
    const el = new Audio(track.audio)
    el.preload = 'metadata'
    audioRef.current = el
    const state = () => setPlaying(!el.paused)
    const events = ['play', 'pause', 'ended']
    events.forEach((e) => el.addEventListener(e, state))
    const timer = setInterval(() => {
      if (el.paused) return
      if (el.currentTime >= toRef.current) el.pause()
      setAt(el.currentTime)
    }, 50)
    return () => { clearInterval(timer); events.forEach((e) => el.removeEventListener(e, state)); el.pause(); el.removeAttribute('src'); el.load(); audioRef.current = null }
  }, [track.audio])
  const playFrom = (seconds) => {
    const el = audioRef.current
    if (!el) return
    el.currentTime = seconds
    setAt(seconds)
    el.play().catch(() => {})
  }

  // where "here" is: the preview, or the shared player when it plays this video
  const player = useStore((s) => s.player)
  const onAir = !track.audio && player?.current?.videoId === track.videoId ? player : null
  const here = () => Math.round((onAir ? (onAir.current.start || 0) + expectedPosition(onAir) : at) * 10) / 10
  const hasHere = onAir || (track.audio && at !== null)

  const percent = (v) => `${(v / full) * 100}%`
  return (
    <div>
      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Trim</p>
      {track.audio && (
        <>
          <div className="relative h-20 px-1.5 rounded-lg bg-gray-100 dark:bg-gray-900 select-none" data-testid="waveform">
            <div className="relative h-full cursor-pointer" title="Click to listen from here"
              onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); playFrom(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * full) }}>
              <svg viewBox={`0 0 ${track.peaks?.length || 1} 100`} preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
                {(track.peaks || []).map((p, i, all) => {
                  const t = ((i + 0.5) / all.length) * full
                  const h = Math.max(2, p * 0.9)
                  return <rect key={i} x={i + 0.15} width={0.7} y={50 - h / 2} height={h} className={t >= from && t <= to ? 'fill-primary-500' : 'fill-gray-300 dark:fill-gray-600'} />
                })}
              </svg>
              {at !== null && <div className="absolute inset-y-0 w-px bg-red-500 pointer-events-none" style={{ left: percent(at) }} />}
            </div>
            {/* the start on top in the second half, so it can always be taken back from the end */}
            <input type="range" min={0} max={full} step={0.1} value={from} aria-label="Start" aria-valuetext={formatClock(from)} className="trim-range" style={{ zIndex: from > full / 2 ? 2 : 1 }}
              onChange={(e) => setStart(Math.min(Number(e.target.value), Math.max(0, to - MIN_PART)))} />
            <input type="range" min={0} max={full} step={0.1} value={to} aria-label="End" aria-valuetext={formatClock(to)} className="trim-range" style={{ zIndex: 1 }}
              onChange={(e) => setEnd(Math.max(Number(e.target.value), Math.min(full, from + MIN_PART)))} />
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button type="button" className={smallButton} onClick={() => (playing ? audioRef.current?.pause() : playFrom(from))}>
              {playing ? <><Pause className="w-3 h-3" /> Stop</> : <><Play className="w-3 h-3" /> Listen</>}
            </button>
            <button type="button" className={smallButton} onClick={() => playFrom(Math.max(from, to - 5))}><SkipForward className="w-3 h-3" /> Last 5 seconds</button>
            <span className="text-xs text-gray-500 dark:text-gray-400">Only you hear this.</span>
          </div>
        </>
      )}
      <div className="grid grid-cols-2 gap-3 mt-2">
        <ClockField label="Starts at" value={from} onChange={(v) => setStart(v ?? 0)} onHere={hasHere ? () => setStart(here()) : null} />
        <ClockField label="Ends at" value={to} placeholder="the end" onChange={setEnd} onHere={hasHere ? () => setEnd(here()) : null} />
      </div>
      {to != null && to - from < MIN_PART && <p className="text-sm text-red-600 dark:text-red-400 mt-1">The end must be at least a second after the start.</p>}
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
        Minutes and seconds, e.g. 1:23.5. {to != null && to > from ? `Plays ${formatClock(to - from)}. ` : ''}Nothing is cut; used the next time it is played or queued.
        {!track.audio && !onAir && ' Play this video to take the times from the player.'}
      </p>
    </div>
  )
}

export const validTrim = (track, { start, end }) => {
  const to = end ?? track.seconds
  return to == null || to - (start ?? 0) >= MIN_PART
}

// a time typed as 1:23.5; what can't be read is put back on leaving the field
function ClockField({ label, value, placeholder, onChange, onHere }) {
  const [text, setText] = useState(null) // while typing
  const shown = text ?? (value == null ? '' : formatClock(value))
  return (
    <div>
      <label className="block">
        <span className="block text-xs text-gray-600 dark:text-gray-400 mb-1">{label}</span>
        <input type="text" inputMode="text" value={shown} placeholder={placeholder} onBlur={() => setText(null)}
          onChange={(e) => {
            setText(e.target.value)
            const v = e.target.value.trim() ? parseClock(e.target.value) : null
            if (v !== undefined) onChange(v)
          }}
          className="w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-primary-500" />
      </label>
      {onHere && <button type="button" onClick={onHere} className="mt-1 text-xs text-primary-600 dark:text-primary-400 hover:underline">Take the current position</button>}
    </div>
  )
}

export default TrimEditor
