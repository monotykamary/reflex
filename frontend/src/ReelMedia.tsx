import {memo, useEffect, useRef, useState} from 'react'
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

function safeBasename(name: string, path: string): string {
  const candidate = (name || path || '').trim()
  if (!candidate) return ''
  const idx = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'))
  return idx >= 0 ? candidate.slice(idx + 1) : candidate
}

function MissingMedia({kind, name, path}: {kind: 'image' | 'video'; name: string; path: string}) {
  const title = kind === 'video' ? 'Video unavailable' : 'Preview unavailable'
  const fileName = safeBasename(name, path)
  return (
    <div className="reel-media-missing" role="status" aria-label={title}>
      <div className="reel-media-missing-card">
        <span className="reel-media-missing-icon" aria-hidden="true">
          {kind === 'video' ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196" />
              <path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2" />
              <line x1="2" x2="22" y1="2" y2="22" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <line x1="2" x2="22" y1="2" y2="22" />
              <path d="M10.41 10.41a2 2 0 1 1-2.83-2.83" />
              <line x1="13.5" x2="6" y1="13.5" y2="21" />
              <line x1="18" x2="21" y1="12" y2="15" />
              <path d="M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59" />
              <path d="M21 15V5a2 2 0 0 0-2-2H9" />
            </svg>
          )}
        </span>
        <div className="reel-media-missing-title">{title}</div>
        {fileName && (
          <div className="reel-media-missing-name" title={fileName}>
            {fileName}
          </div>
        )}
        <div className="reel-media-missing-hint">The file may have been moved or removed</div>
      </div>
    </div>
  )
}

function ReelImage({slide}: {slide: Slide}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const failed = !slide.src || failedSrc === slide.src

  useEffect(() => {
    const el = imgRef.current
    if (!el || failed) return
    if (el.complete && el.naturalWidth === 0 && Boolean(el.currentSrc)) {
      setFailedSrc(slide.src)
    }
  }, [slide.src, failed])

  if (failed) {
    return <MissingMedia kind="image" name={slide.name} path={slide.path} />
  }

  const altText = safeBasename(slide.name, slide.path) || 'Media preview'
  return (
    <img
      ref={imgRef}
      className="feed-img"
      loading="lazy"
      decoding="async"
      src={slide.src}
      alt={altText}
      onError={() => setFailedSrc(slide.src)}
    />
  )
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
function Video({slide, muted, loop}: {slide: Slide; muted: boolean; loop: boolean}) {
  const [hdr, setHdr] = useState('')
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const inspected = useRef(false)
  const failed = !slide.src || failedSrc === slide.src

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

  if (failed) {
    return <MissingMedia kind="video" name={slide.name} path={slide.path} />
  }

  return (
    <>
      <video
        className="feed-video"
        playsInline
        loop={loop}
        muted={muted}
        preload="metadata"
        src={slide.src}
        onPlaying={(event) => inspect(event.currentTarget)}
        onError={() => setFailedSrc(slide.src)}
      />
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
              <Video key={slide.src} slide={slide} muted={muted} loop={slides.length === 1} />
            ) : slide.kind === 'audio' ? (
              <Audio slide={slide} />
            ) : (
              <ReelImage key={slide.src} slide={slide} />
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
