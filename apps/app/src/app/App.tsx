import { useEffect } from 'react';
import { RouterProvider, type createBrowserRouter } from 'react-router';
import { useStore } from 'zustand';

import { applyTheme } from '../theme/theme';
import { AppContext, type AppContextValue } from './context';

export type AppRouter = ReturnType<typeof createBrowserRouter>;

export interface AppProps {
  router: AppRouter;
  context: AppContextValue;
}

/** The app: its context and its router. main.tsx makes both for the platform; the tests make them with fakes. */
export function App({ router, context }: AppProps) {
  const theme = useStore(context.stores.theme, (state) => state.theme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  return (
    <AppContext value={context}>
      <RouterProvider router={router} />
    </AppContext>
  );
}
