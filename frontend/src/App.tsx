import { QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense, useState } from 'react'
import { RouterProvider, createBrowserRouter } from 'react-router'

import { createQueryClient } from '@/api/queryClient'
import { routes } from '@/routes'

// Serve solo quando si copia del testo: fuori dal JavaScript iniziale. Se non arriva, la copia resta quella del browser.
const CopyFormatter = lazy(() => import('@/lib/copyFormat').then(m => ({ default: m.CopyFormatter })).catch(() => ({ default: () => null })))

export function App() {
  const [router] = useState(() => createBrowserRouter(routes))
  const [client] = useState(() =>
    createQueryClient(() => {
      if (window.location.pathname !== '/login') router.navigate('/login', { replace: true })
    }),
  )
  return (
    <QueryClientProvider client={client}>
      <Suspense fallback={null}><CopyFormatter /></Suspense>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
