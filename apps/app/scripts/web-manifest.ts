// The web app's manifest (IR-14): what the browser shows of Mosaic once installed. Its colors are the logo's tile, the
// ground the browser draws the icon on while the app opens; the icons are Bifrost's (icon-fingerprints.ts).
export const WEB_MANIFEST = {
  name: 'Mosaic',
  short_name: 'Mosaic',
  description: 'Notes, drawings, tasks and a Pomodoro, end-to-end encrypted.',
  start_url: '/',
  scope: '/',
  display: 'standalone' as const,
  theme_color: '#0a0a0a',
  background_color: '#0a0a0a',
  icons: [
    { src: '/icons/Icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/Icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icons/Icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' as const },
    { src: '/icons/Icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' as const },
    { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
  ],
};
