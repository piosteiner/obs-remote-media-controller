import { useEffect, useRef } from 'react'
import PlayerDeck from './PlayerDeck'
import websocketService from '../../services/websocket'
import { useDeck } from '../../services/player'

/**
 * PlayerOverlay Component
 * The two shared players, music and ambience, pinned to the bottom-right of every control page; each shows while it
 * has a track.
 */
function PlayerOverlay() {
  const music = useDeck('music')
  const ambience = useDeck('ambience')
  const open = !!(music?.current || ambience?.current)
  const ref = useRef(null)

  useEffect(() => {
    websocketService.connect()
  }, [])

  // Leave room at the bottom of the page so content can scroll out from under the players
  useEffect(() => {
    if (!open) return
    const { paddingBottom } = document.body.style
    const observer = new ResizeObserver(() => { document.body.style.paddingBottom = `${ref.current.offsetHeight + 24}px` })
    observer.observe(ref.current)
    // below the pages' content: their own background, light or dark (index.css: body.with-player)
    document.body.classList.add('with-player')
    return () => {
      observer.disconnect()
      document.body.style.paddingBottom = paddingBottom
      document.body.classList.remove('with-player')
    }
  }, [open])

  return (
    <div ref={ref} className={`fixed bottom-4 right-4 z-40 w-[calc(100vw-2rem)] sm:w-80 max-h-[calc(100vh-2rem)] overflow-x-hidden overflow-y-auto bg-gray-900 text-white rounded-xl shadow-2xl divide-y divide-gray-700 ${open ? '' : 'hidden'}`}>
      <PlayerDeck deck="music" />
      <PlayerDeck deck="ambience" />
    </div>
  )
}

export default PlayerOverlay
