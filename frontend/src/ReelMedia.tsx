import {memo, type CSSProperties} from 'react'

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

function PlayIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M6 3v18l15-9z" />
    </svg>
  )
}
const bars = [32, 58, 86, 46, 94, 68, 42, 98, 76, 52, 88, 60, 44, 78, 54, 34]
function Audio({slide}: {slide: Slide}) {
  return (
    <div className="reel-audio-stage">
      <div className="reel-audio-badge">
        {(slide.path.split('.').pop() || 'AUDIO').toUpperCase().slice(0, 6)} · Audio
      </div>
      <div className="reel-eq" aria-hidden="true">
        {bars.map((h, i) => (
          <i key={h} style={{'--bh': h + '%', '--bd': (i % 6) * 0.11 + 's'} as CSSProperties} />
        ))}
      </div>
      <button type="button" className="reel-audio-play" data-audio-toggle="" aria-label="Play or pause audio">
        <span className="ico-play">
          <PlayIcon />
        </span>
        <span className="ico-pause">
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="currentColor" d="M5 4h5v16H5zm9 0h5v16h-5z" />
          </svg>
        </span>
      </button>
      <div className="reel-audio-name">{slide.name}</div>
      <div className="reel-audio-time" data-audio-time="">
        0:00 / --:--
      </div>
      <audio className="feed-audio" preload="metadata" src={slide.src} />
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
              <>
                <video
                  className="feed-video"
                  playsInline
                  loop={slides.length === 1}
                  muted={muted}
                  preload="metadata"
                  src={slide.src}
                />
                <div className="reel-play-badge" aria-hidden="true">
                  <PlayIcon />
                </div>
              </>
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
