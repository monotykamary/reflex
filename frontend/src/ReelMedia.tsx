import {memo, useRef} from 'react'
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
              <video
                className="feed-video"
                playsInline
                loop={slides.length === 1}
                muted={muted}
                preload="metadata"
                src={slide.src}
              />
            ) : slide.kind === 'audio' ? (
              <Audio slide={slide} />
            ) : (
              <img
                className="feed-img"
                loading="lazy"
                decoding="async"
                src={slide.src}
                alt={slide.label}
                data-lightbox-src={slide.src}
                data-lightbox-cap={slide.caption}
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
