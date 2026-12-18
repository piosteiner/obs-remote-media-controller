import { Music } from 'lucide-react'
import { thumbnailFor } from '../../services/player'

// the picture of a track: YouTube's of a video, a note for an uploaded one
export default function TrackThumb({ videoId, className = '' }) {
  if (videoId) return <img src={thumbnailFor(videoId)} alt="" loading="lazy" className={`${className} aspect-video object-cover rounded`} />
  return (
    <div className={`${className} shrink-0 aspect-video rounded bg-primary-50 dark:bg-primary-900/40 flex items-center justify-center`}>
      <Music className="w-1/3 h-1/2 text-primary-500 dark:text-primary-300" />
    </div>
  )
}
