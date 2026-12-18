import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Play, Pause, SkipForward, Repeat, Repeat1, Volume2, VolumeX,
  ChevronDown, ChevronUp, ListVideo, X
} from 'lucide-react'
import websocketService from '../../services/websocket'
import useToastStore from '../../store/toast'
import { DECKS, useDeck, canSetVolume, expectedPosition, formatTime, playerAction, loadYouTubeAPI } from '../../services/player'

// YouTube player states
const ENDED = 0, PLAYING = 1, BUFFERING = 3, CUED = 5
const DRIFT_TOLERANCE = 1.0 // seconds before a device is pulled back to the shared timeline
const SYNC_INTERVAL = 1000
const BLOCKED_AFTER_MS = 3000 // not started by then: assume autoplay is blocked
// whether the video is folded away: the ambience one is, unless opened
const COLLAPSED = { music: ['obs-player-collapsed', '0'], ambience: ['obs-ambience-collapsed', '1'] }
const UNMUTE = 'player:unmute' // one click turns the sound on for both players

const REPEAT_NEXT = { off: 'all', all: 'one', one: 'off' }
const REPEAT_LABEL = { off: 'Repeat off', all: 'Repeat queue', one: 'Repeat this track' }

/**
 * PlayerDeck Component
 * One of the two shared players (music, ambience) in the overlay: YouTube videos and uploaded music.
 * The server owns the timeline; this keeps the local player in step with it.
 * A trimmed track's position counts from its start: the place in the video or file is start + position.
 */
function PlayerDeck({ deck }) {
  const player = useDeck(deck)
  const { label } = DECKS[deck]
  const [collapsedKey, collapsedDefault] = COLLAPSED[deck]
  const act = (call) => playerAction(call, undefined, deck)
  const stateRef = useRef(player)
  stateRef.current = player

  const containerRef = useRef(null)
  const ytRef = useRef(null)
  const audioRef = useRef(null) // uploaded music
  const readyRef = useRef(false)
  const reportedRef = useRef(new Set())
  const stalledSinceRef = useRef(null) // when playback should have started but hasn't

  const [needsUnmute, setNeedsUnmute] = useState(false)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(muted) // kept from one track to the next, YouTube or not
  mutedRef.current = muted
  const [position, setPosition] = useState(0)
  const [dragPosition, setDragPosition] = useState(null)
  const [collapsed, setCollapsed] = useState(() => {
    try { return (localStorage.getItem(collapsedKey) ?? collapsedDefault) === '1' } catch { return collapsedDefault === '1' }
  })

  const [dragVolume, setDragVolume] = useState(null) // heard here while dragging, everywhere on letting go
  const volume = dragVolume ?? player?.volume ?? 100
  const volumeRef = useRef(volume)
  volumeRef.current = volume

  const current = player?.current

  const applyVolume = () => {
    const v = volumeRef.current
    const yt = ytRef.current
    if (audioRef.current && Math.abs(audioRef.current.volume - v / 100) > 0.001) audioRef.current.volume = v / 100
    if (yt && readyRef.current && yt.getVolume() !== v) yt.setVolume(v)
  }

  // The same for an uploaded track, in the page's own audio element
  const syncAudio = (state) => {
    const el = audioRef.current
    if (!el) return
    const { audio, start = 0, duration } = state.current
    if (el.dataset.src !== audio) {
      el.dataset.src = audio
      el.muted = mutedRef.current
      el.src = audio
    }
    if (el.readyState < 1 || el.seeking) return // onLoadedMetadata, onSeeked call again
    const expected = expectedPosition(state)
    const target = start + expected
    if (state.playing && duration && expected >= duration) { el.pause(); return } // the server starts what's next
    const drift = Math.abs(el.currentTime - target)
    if (!state.playing) {
      if (!el.paused) el.pause()
      if (drift > 0.5) el.currentTime = target
      return
    }
    if (el.ended && drift <= DRIFT_TOLERANCE) return
    if (drift > DRIFT_TOLERANCE || (el.paused && drift > 0.1)) el.currentTime = target
    if (!el.paused) return
    el.play().catch((error) => {
      // sound not allowed before a click on the page: play muted and offer to turn it on, as for YouTube
      if (error.name !== 'NotAllowedError' || el.muted) return
      el.muted = true
      setMuted(true)
      setNeedsUnmute(true)
      el.play().catch(() => {})
    })
  }
  const stopAudio = () => {
    const el = audioRef.current
    if (!el?.dataset.src) return
    el.pause()
    delete el.dataset.src
    el.removeAttribute('src')
    el.load()
  }

  // Bring the local player in line with the shared state
  const sync = () => {
    const state = stateRef.current
    applyVolume()
    if (state?.current?.audio) return syncAudio(state)
    stopAudio()
    const yt = ytRef.current
    if (!yt || !readyRef.current || !state?.current) return

    const { videoId, sessionId, duration, start = 0 } = state.current
    const expected = start + expectedPosition(state)
    const loadedId = yt.getVideoData?.()?.video_id

    if (loadedId !== videoId) {
      stalledSinceRef.current = null
      if (state.playing) yt.loadVideoById({ videoId, startSeconds: expected })
      else yt.cueVideoById({ videoId, startSeconds: expected })
      return
    }

    const ytState = yt.getPlayerState()
    const ytDuration = yt.getDuration?.() || 0
    if (!duration && ytDuration > 0 && !reportedRef.current.has(sessionId)) {
      reportedRef.current.add(sessionId)
      websocketService.reportDuration(sessionId, ytDuration, deck)
    }

    if (state.playing) {
      if (ytState === BUFFERING) return
      if (ytState === ENDED || Math.abs(yt.getCurrentTime() - expected) > DRIFT_TOLERANCE) {
        yt.seekTo(expected, true)
      }
      if (ytState !== PLAYING) {
        yt.playVideo()
        // Browsers block autoplay with sound until the user interacts with the
        // page; fall back to muted playback and offer a one-click unmute.
        // (onAutoplayBlocked usually reports this first; this is the backup.)
        // After any click on the page sound is allowed, so a slow start is just loading.
        const interacted = navigator.userActivation?.hasBeenActive
        stalledSinceRef.current ??= Date.now()
        const stalledFor = Date.now() - stalledSinceRef.current
        if (!interacted && stalledFor >= BLOCKED_AFTER_MS && !yt.isMuted()) {
          yt.mute()
          yt.playVideo()
          setMuted(true)
          setNeedsUnmute(true)
        }
      } else {
        stalledSinceRef.current = null
      }
    } else {
      stalledSinceRef.current = null
      if (ytState === PLAYING || ytState === BUFFERING) yt.pauseVideo()
      if (Math.abs(yt.getCurrentTime() - expected) > 0.5) {
        // seekTo would start a cued video, so re-cue at the new spot instead
        if (ytState === CUED) yt.cueVideoById({ videoId, startSeconds: expected })
        else yt.seekTo(expected, true)
      }
    }
  }

  // Create the YouTube player once there is something to play
  useEffect(() => {
    if (!current?.videoId || ytRef.current) return
    let cancelled = false
    loadYouTubeAPI().then((YT) => {
      if (cancelled || ytRef.current || !containerRef.current) return
      const mount = document.createElement('div')
      containerRef.current.appendChild(mount)
      ytRef.current = new YT.Player(mount, {
        // Privacy-enhanced mode: no YouTube cookies before playback
        host: 'https://www.youtube-nocookie.com',
        width: '100%',
        height: '100%',
        playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, iv_load_policy: 3, modestbranding: 1 },
        events: {
          onReady: () => {
            readyRef.current = true
            if (mutedRef.current) ytRef.current.mute()
            else setMuted(ytRef.current.isMuted())
            sync()
          },
          onStateChange: () => sync(),
          onAutoplayBlocked: () => {
            ytRef.current.mute()
            ytRef.current.playVideo()
            setMuted(true)
            setNeedsUnmute(true)
          }
        }
      })
    })
    return () => { cancelled = true }
  }, [current?.videoId])

  // React to every state change, and re-check regularly against drift
  useEffect(() => {
    sync()
  }, [player])

  useEffect(applyVolume, [volume])

  useEffect(() => {
    const interval = setInterval(() => {
      sync()
      setPosition(expectedPosition(stateRef.current))
    }, SYNC_INTERVAL / 2)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    setPosition(expectedPosition(player))
  }, [player])

  // The overlay unmounts its container when playback is stopped, and uploaded
  // music needs none, so drop the player too; a new one is created for the next video
  useEffect(() => {
    if (!current && needsUnmute) {
      setNeedsUnmute(false)
      setMuted(false)
    }
    if (current?.videoId || !ytRef.current) return
    ytRef.current.destroy?.()
    ytRef.current = null
    readyRef.current = false
    containerRef.current?.replaceChildren()
  }, [current])

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      try { localStorage.setItem(collapsedKey, value ? '0' : '1') } catch { /* ignore */ }
      return !value
    })
  }

  const toggleMute = () => {
    const yt = ytRef.current
    if (muted) yt?.unMute?.()
    else yt?.mute?.()
    if (audioRef.current) audioRef.current.muted = !muted
    setMuted(!muted)
    setNeedsUnmute(false)
  }

  const unmute = () => {
    if (!needsUnmute) return
    ytRef.current?.unMute()
    ytRef.current?.playVideo()
    if (audioRef.current) audioRef.current.muted = false
    setMuted(false)
    setNeedsUnmute(false)
  }

  useEffect(() => {
    if (!needsUnmute) return
    window.addEventListener(UNMUTE, unmute)
    return () => window.removeEventListener(UNMUTE, unmute)
  }, [needsUnmute])

  const commitVolume = async () => {
    if (dragVolume == null) return
    await act(api => api.setVolume(dragVolume))
    setDragVolume(null)
  }

  const commitSeek = () => {
    if (dragPosition == null) return
    const target = dragPosition
    setDragPosition(null)
    act(api => api.seek(target))
  }

  if (!current) return null

  const duration = current.duration || 0
  const shownPosition = dragPosition ?? position
  const showVideo = !!current.videoId && !collapsed
  const queueLength = player.queue?.length || 0
  const RepeatIcon = player.repeat === 'one' ? Repeat1 : Repeat

  return (
    <section aria-label={`${label} player`}>
      {/* Video (kept mounted while collapsed so playback continues) */}
      <audio
        ref={audioRef}
        preload="auto"
        className="hidden"
        onLoadedMetadata={() => sync()}
        onSeeked={() => sync()}
        onError={() => { if (audioRef.current?.dataset.src) useToastStore.getState().error('This track could not be loaded') }}
      />
      <div className={`relative bg-black ${showVideo ? 'aspect-video' : needsUnmute ? 'h-20' : 'h-0'}`}>
        <div ref={containerRef} className="absolute inset-0 [&>iframe]:w-full [&>iframe]:h-full" />
        {needsUnmute && (
          <button
            onClick={() => window.dispatchEvent(new Event(UNMUTE))}
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-white"
          >
            <VolumeX className="w-8 h-8" />
            <span className="text-sm font-medium">Click to turn on sound</span>
          </button>
        )}
      </div>

      <div className="px-3 pt-2 pb-3 space-y-2">
        {/* Title */}
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <p className="text-[10px] uppercase tracking-wide text-gray-400">{label}</p>
            <p className="text-sm font-medium truncate" title={current.title}>{current.title}</p>
          </div>
          <Link to="/player" className="p-1 text-gray-400 hover:text-white" title="Queue & saved links">
            <ListVideo className="w-4 h-4" />
          </Link>
          {current.videoId && (
            <button onClick={toggleCollapsed} className="p-1 text-gray-400 hover:text-white" title={collapsed ? 'Show video' : 'Hide video'}>
              {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          )}
          <button
            onClick={() => act(api => api.stop())}
            className="p-1 text-gray-400 hover:text-white"
            title={`Stop and close the ${label.toLowerCase()} player for everyone`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Seek bar */}
        <div className="flex items-center gap-2 text-[11px] text-gray-400 tabular-nums">
          <span>{formatTime(shownPosition)}</span>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={1}
            value={Math.min(shownPosition, duration || 1)}
            disabled={!duration}
            onChange={(e) => setDragPosition(Number(e.target.value))}
            onMouseUp={commitSeek}
            onTouchEnd={commitSeek}
            onKeyUp={commitSeek}
            className="flex-1 h-1 accent-red-500 cursor-pointer disabled:cursor-default"
            aria-label="Seek"
          />
          <span>{duration ? formatTime(duration) : '--:--'}</span>
        </div>

        {/* Controls */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            <button
              onClick={() => act(api => (player.playing ? api.pause() : api.play()))}
              className="p-2 rounded-full bg-white text-gray-900 hover:bg-gray-200"
              title={player.playing ? 'Pause for everyone' : 'Play for everyone'}
            >
              {player.playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>
            <button
              onClick={() => act(api => api.next())}
              disabled={queueLength === 0}
              className="p-2 text-gray-300 hover:text-white disabled:opacity-30"
              title={queueLength ? `Next (${queueLength} in queue)` : 'Queue is empty'}
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              onClick={() => act(api => api.setRepeat(REPEAT_NEXT[player.repeat] || 'off'))}
              className={`p-2 hover:text-white ${player.repeat === 'off' ? 'text-gray-500' : 'text-red-400'}`}
              title={REPEAT_LABEL[player.repeat] || 'Repeat off'}
            >
              <RepeatIcon className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {queueLength > 0 && <span className="text-[11px] text-gray-400">{queueLength} queued</span>}
            <button onClick={toggleMute} className="p-2 text-gray-300 hover:text-white" title={muted ? 'Unmute on this device' : 'Mute on this device'}>
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => setDragVolume(Number(e.target.value))}
              onPointerUp={commitVolume}
              onTouchEnd={commitVolume}
              onKeyUp={commitVolume}
              onBlur={commitVolume}
              className="w-20 h-1 accent-white cursor-pointer"
              aria-label={`${label} volume`}
              title={`Volume ${volume} % on every device${canSetVolume ? '' : ' — but this one plays at its own volume'}`}
            />
          </div>
        </div>
      </div>
    </section>
  )
}

export default PlayerDeck
