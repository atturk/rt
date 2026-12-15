import { Eye, EyeOff } from 'lucide-react'
import * as React from 'react'

import { cn } from '@/lib/utils'
import { Input } from './input'

/** Campo per chiavi API e token: type="password" con pulsante occhio per mostrare/nascondere. */
export function SecretInput({ className, name, id, ...props }: Omit<React.ComponentProps<'input'>, 'type'>) {
  const [shown, setShown] = React.useState(false)
  return (
    <div className="relative w-full min-w-0 flex-1">
      <Input
        {...props}
        id={id}
        name={name ?? id}
        type={shown ? 'text' : 'password'}
        autoComplete="new-password"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-secret=""
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        data-form-type="other"
        className={cn('pr-9', className)}
      />
      <button
        type="button"
        aria-label={shown ? 'Nascondi chiave' : 'Mostra chiave'}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
      >
        {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  )
}
