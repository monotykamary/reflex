import {memo, useRef, useState} from 'react'
import {AudioOrb} from './AudioOrb'

export interface Slide {
  id: string
  kind: 'image' | 'video' | 'audio'
  src: string
  path: string
  name: string
  label: string
  caption: string
  noted: boolean
}
export interface MediaState {
  backdrop: string
  slides: Slide[]
  selected: number
  muted: boolean
}

function Audio({slide}: {slide: Slide}) {
  const player = useRef<HTMLAudioElement>(null)
  return (
    <div className="reel-audio-stage">
      <div className="reel-audio-badge">
        {(slide.path.split('.').pop() || 'AUDIO').toUpperCase().slice(0, 6)} · Audio
      </div>
      <AudioOrb player={player} />
      <div className="reel-audio-name">{slide.name}</div>
      <div className="reel-audio-time" data-audio-time="">
        0:00 / --:--
      </div>
      <audio ref={player} className="feed-audio" preload="metadata" src={slide.src} />
    </div>
  )
}

// A decoded frame reports its transfer function, not the final panel output.
// Leave playback untouched when WebCodecs or the color metadata is absent.
function Video({src, muted, loop}: {src: string; muted: boolean; loop: boolean}) {
  const [hdr, setHdr] = useState('')
  const inspected = useRef(false)
  function inspect(video: HTMLVideoElement) {
    if (inspected.current || typeof VideoFrame === 'undefined') return
    inspected.current = true
    let frame: VideoFrame | undefined
    try {
      frame = new VideoFrame(video)
      const transfer = frame.colorSpace.transfer as string | null
      if (transfer === 'pq' || transfer === 'hlg') setHdr(transfer.toUpperCase())
    } catch {
      // Some browsers allow playback but restrict frame access.
    } finally {
      frame?.close()
    }
  }
  return (
    <>
      <video className="feed-video" playsInline loop={loop} muted={muted} preload="metadata"
        src={src} onPlaying={event => inspect(event.currentTarget)} />
      {hdr && <span className="feed-hdr">HDR source · {hdr}</span>}
    </>
  )
}

export const ReelMedia = memo(function ReelMedia({postId, media}: {postId: string; media: MediaState}) {
  const {slides, selected, muted} = media
  if (!slides.length) return <div className={'reel-backdrop kind-' + media.backdrop} aria-hidden="true" />
  return (
    <>
      <div className="feed-carousel" data-feed-carousel={postId} aria-label="Media previews">
        {slides.map((slide, i) => (
          <div
            key={slide.id}
            className="feed-slide"
            data-slide-idx={i}
            data-slide-kind={slide.kind}
            data-slide-label={slide.label}
            data-slide-path={slide.path}
            data-slide-src={slide.src}
          >
            {slide.kind === 'video' ? (
              <Video key={slide.src} src={slide.src} muted={muted} loop={slides.length === 1} />
            ) : slide.kind === 'audio' ? (
              <Audio slide={slide} />
            ) : (
              <img
                className="feed-img"
                loading="lazy"
                decoding="async"
                src={slide.src}
                alt={slide.label}
              />
            )}
          </div>
        ))}
      </div>
      {slides.length > 1 && (
        <div className="reel-stories" data-reel-stories={postId} aria-label="Media slides">
          {slides.map((slide, i) => (
            <button
              key={slide.id}
              type="button"
              className={'reel-story-seg' + (slide.noted ? ' has-note' : '')}
              data-story-idx={i}
              aria-label={'Slide ' + (i + 1)}
            >
              <span className="reel-story-fill" style={{width: i < selected ? '100%' : '0%'}} />
            </button>
          ))}
        </div>
      )}
    </>
  )
})
