import type { Metadata, Viewport } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { VisualViewportInsetSync } from '@/hud/useVisualViewportInset';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  // Android Chrome shrinks the layout for the keyboard; iOS ignores this and
  // relies on the visualViewport lift in the chat bar.
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#1D1613' },
    { media: '(prefers-color-scheme: dark)', color: '#1B1513' },
  ],
};

export const metadata: Metadata = {
  title: 'Little Planet',
  description: 'A cozy 2-player isometric pixel-art digital twin & life companion',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Little Planet',
  },
  other: {
    'apple-mobile-web-app-capable': 'yes',
    'mobile-web-app-capable': 'yes',
  },
  icons: {
    icon: [
      { url: '/icons/icon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${jetBrainsMono.variable} fixed inset-0 m-0 h-full w-full overflow-hidden bg-[#1D1613] p-0`}
    >
      <body className="fixed inset-0 m-0 h-full w-full overflow-hidden bg-[#1D1613] p-0 font-sans text-[#FAF5EE] antialiased">
        <VisualViewportInsetSync />
        {children}
      </body>
    </html>
  );
}
