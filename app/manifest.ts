import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Little Planet',
    short_name: 'Little Planet',
    description: 'A cozy 2-player isometric pixel-art digital twin & life companion',
    start_url: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#1D1613',
    theme_color: '#1D1613',
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
    ],
  };
}
