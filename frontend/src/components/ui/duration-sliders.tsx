export function DurationSliders({ value, onChange, disabled, maxMinutes = 59 }: {
  value: number
  onChange: (seconds: number) => void
  disabled?: boolean
  maxMinutes?: number
}) {
  const minutes = Math.floor(value / 60)
  const seconds = value % 60

  return (
    <fieldset disabled={disabled} aria-label="Durata" className="grid min-w-0 grid-cols-2 gap-3 disabled:opacity-45">
      <label className="grid min-w-0 gap-0.5">
        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          Minuti <span aria-hidden className="font-medium tabular-nums text-foreground">{minutes}</span>
        </span>
        <input type="range" aria-label="Minuti" min={0} max={maxMinutes} value={minutes} onChange={event => onChange(event.target.valueAsNumber * 60 + seconds)}
          className={sliderClass} />
      </label>
      <label className="grid min-w-0 gap-0.5">
        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          Secondi <span aria-hidden className="font-medium tabular-nums text-foreground">{String(seconds).padStart(2, '0')}</span>
        </span>
        <input type="range" aria-label="Secondi" min={0} max={59} value={seconds} onChange={event => onChange(minutes * 60 + event.target.valueAsNumber)}
          className={sliderClass} />
      </label>
    </fieldset>
  )
}

const sliderClass = 'm-0 h-5 w-full min-w-0 cursor-pointer appearance-none rounded-full bg-transparent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-default [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-study-track [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-success [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-study-track [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-success'
