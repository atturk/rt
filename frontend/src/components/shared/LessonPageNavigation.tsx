import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useLessons } from '@/api/hooks'
import { detectSwipe, isElementScrollableX } from '@/components/study/swipe'
import type { Lesson } from '@/lib/format'
import { lessonNeighbors } from '@/lib/lessonNeighbors'
import { useLessonJump } from '@/lib/useLessonJump'
import { LessonJumpButtons, LessonJumpTab } from './LessonJump'

import { lessonArrowAllowed } from '@/lib/lessonNavigationKeys'
import { cn } from '@/lib/utils'

export function LessonPageNavigation({ id, panel, title, onEditMetadata, wide = false, children }: {
  /** Margini scelti dall'utente al posto della colonna di lettura. */
  wide?: boolean
  id: number
  panel: string | null
  title: ReactNode
  onEditMetadata?: () => void
  children: ReactNode
}) {
  const all = useLessons()
  const navigate = useNavigate()
  const navigation = useLessonJump()
  const show = navigation.show
  const neighbors = lessonNeighbors((all.data ?? []) as Lesson[], id, { readyOnly: false })
  const titleRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState(false)
  const [touch, setTouch] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const swipe = useRef<{ x: number; y: number; time: number; pointer: number } | null>(null)
  useEffect(() => {
    const media = window.matchMedia?.('(hover: none)')
    if (!media) return
    const change = () => setTouch(media.matches)
    change()
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      // Sul computer le frecce muovono la registrazione (AudioPlayer): qui servono solo con il tocco.
      if (!touch || !lessonArrowAllowed(event)) return
      event.preventDefault()
      show(event.key === 'ArrowLeft' ? 'left' : 'right')
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [show, touch])
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current) }, [])
  useEffect(() => {
    navigation.close()
    window.scrollTo({ top: 0 })
  }, [id]) // oxlint-disable-line react-hooks/exhaustive-deps
  const enter = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    setHover(true)
    navigation.pause()
  }
  const leave = () => {
    hoverTimer.current = setTimeout(() => setHover(false), 150)
    navigation.resume()
  }
  const jump = (lesson: Lesson) => {
    navigation.close()
    setHover(false)
    navigate(`/lezioni/${lesson.id}${panel ? `?panel=${encodeURIComponent(panel)}` : ''}`)
    window.scrollTo({ top: 0 })
  }
  // La linguetta galleggiante e' solo per il tocco (swipe); sul computer si usa il passaggio del mouse vicino al titolo.
  const floating = touch
  return <article className={cn('mx-auto w-full pb-28 pt-7 max-md:pt-3', !wide && 'max-w-(--reading-width)')} data-testid="lesson-page"
    onTouchStart={event => {
      swipe.current = null
      const point = event.touches[0]
      if (event.touches.length !== 1 || !point || point.clientX <= 25 || window.getSelection()?.toString() || isElementScrollableX(event.target as Element, event.currentTarget)) return
      swipe.current = { x: point.clientX, y: point.clientY, time: Date.now(), pointer: point.identifier }
    }}
    onTouchCancel={() => { swipe.current = null }}
    onTouchEnd={event => {
      const start = swipe.current
      swipe.current = null
      const point = Array.from(event.changedTouches).find(touch => touch.identifier === start?.pointer)
      if (!start || !point) return
      const direction = detectSwipe({ startX: start.x, startY: start.y, startTime: start.time, endX: point.clientX, endY: point.clientY, endTime: Date.now() }, { hasSelection: !!window.getSelection()?.toString() })
      if (direction) navigation.show(direction === 'next' ? 'right' : 'left')
    }}>
    <div ref={titleRef} className={cn('relative', onEditMetadata && 'cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring')}
      data-testid="lesson-title-box" role={onEditMetadata ? 'group' : undefined}
      aria-label={onEditMetadata ? 'Dati della lezione' : undefined}
      aria-keyshortcuts={onEditMetadata ? 'Enter' : undefined}
      tabIndex={onEditMetadata ? 0 : -1}
      onMouseDown={event => {
        if (onEditMetadata && event.detail === 2 && !(event.target as Element).closest('button, a, [data-lesson-jump-zone]')) event.preventDefault()
      }}
      onDoubleClick={event => {
        if (onEditMetadata && !(event.target as Element).closest('button, a, [data-lesson-jump-zone]')) onEditMetadata()
      }}
      onKeyDown={event => {
        if (!onEditMetadata || event.key !== 'Enter' || event.currentTarget !== event.target) return
        event.preventDefault()
        onEditMetadata()
      }}
      onPointerDown={event => { if (!(event.target as Element).closest('button, a')) event.currentTarget.focus({ preventScroll: true }) }}>
      {title}
      {/* Con il pannello aperto sotto xl i margini laterali si stringono: le zone di salto restano solo da xl. */}
      {!floating && (['left', 'right'] as const).map(side => <div key={side}
        className={`absolute top-0 hidden h-full min-h-24 w-[76px] ${panel ? 'xl:[@media(hover:hover)]:block' : 'md:[@media(hover:hover)]:block'} ${side === 'left' ? 'right-full' : 'left-full'}`}
        data-testid={`lesson-jump-zone-${side}`} data-lesson-jump-zone onMouseEnter={enter} onMouseLeave={leave}>
        <div className={hover || navigation.jump?.side === side ? '' : 'invisible'}>
          <LessonJumpButtons neighbors={neighbors} side={side} onJump={jump} dim={hover} sequence={navigation.jump?.side === side ? navigation.jump.sequence : undefined} paused={navigation.paused} />
        </div>
      </div>)}
    </div>
    {floating && navigation.jump && <LessonJumpTab neighbors={neighbors} side={navigation.jump.side} onJump={jump}
      sequence={navigation.jump.sequence} paused={navigation.paused} onPause={navigation.pause} onResume={navigation.resume} />}
    {children}
  </article>
}
