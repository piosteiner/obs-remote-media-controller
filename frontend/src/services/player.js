import { playerAPI, ambienceAPI } from './api'
import websocketService from './websocket'
import useStore from '../store'
import useToastStore from '../store/toast'

// The two players, heard at the same time. key: where its state is in the store
export const DECKS = {
  music: { label: 'Music', key: 'player', api: playerAPI },
  ambience: { label: 'Ambience', key: 'ambience', api: ambienceAPI },
}
export const useDeck = (deck) => useStore((s) => s[DECKS[deck].key])
// where a track of the library belongs, by its sound
export const deckFor = (track) => (track.sound === 'Ambience' ? 'ambience' : 'music')
export const otherDeck = (deck) => (deck === 'music' ? 'ambience' : 'music')

// iPhones and iPads play media at the device's volume only: pages can't change it
export const canSetVolume = (() => { const el = new Audio(); el.volume = 0.5; return el.volume === 0.5 })()

// Position on the shared timeline right now (seconds)
export function expectedPosition(state) {
  if (!state?.current) return 0
  const elapsed = state.playing ? (websocketService.serverNow() - state.updatedAt) / 1000 : 0
  const position = Math.max(0, state.position + elapsed)
  return state.current.duration ? Math.min(position, state.current.duration) : position
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

// the same to a tenth of a second, where it matters: 1:23.5
export function formatClock(seconds) {
  const tenths = Math.round((seconds || 0) * 10)
  return formatTime(Math.floor(tenths / 10)) + (tenths % 10 ? `.${tenths % 10}` : '')
}

// "1:23.5", "83.5", "1:02:03" → seconds; undefined: not a time
export function parseClock(text) {
  const m = /^(?:(?:(\d+):)?(\d{1,3}):)?(\d+(?:[.,]\d*)?)$/.exec(String(text).trim())
  return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3].replace(',', '.')) : undefined
}

export const thumbnailFor = (videoId) => `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`

// Run a player API call and apply the returned state right away
// (the socket broadcast follows, but this keeps the clicking device snappy); the library's calls return tracks, not
// the state
export async function playerAction(call, errorMessage = 'Player action failed', deck = 'music') {
  try {
    const result = await call(DECKS[deck].api)
    if (result?.success && result.data?.queue) useStore.getState().setDeck(DECKS[deck].key, result.data)
    return result
  } catch (error) {
    useToastStore.getState().error(error?.error?.message || errorMessage)
    return null
  }
}

// Load the YouTube IFrame API once
let apiPromise = null
export function loadYouTubeAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (!apiPromise) {
    apiPromise = new Promise((resolve) => {
      const previous = window.onYouTubeIframeAPIReady
      window.onYouTubeIframeAPIReady = () => {
        previous?.()
        resolve(window.YT)
      }
      const script = document.createElement('script')
      script.src = 'https://www.youtube.com/iframe_api'
      document.head.appendChild(script)
    })
  }
  return apiPromise
}
