import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MediRadar — Medicine Supply Intelligence",
  description:
    "Simulated district medicine supply intelligence: predictive stockout detection, FEFO expiry analysis, feasible redistribution, and procurement planning.",
  icons: {
    icon: [
      { url: "/brand/mediradar/MediRadar_Tab_Icon.svg", type: "image/svg+xml" },
      { url: "/brand/mediradar/MediRadar_Tab_Icon_32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/brand/mediradar/MediRadar_Tab_Icon_16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: [{ url: "/brand/mediradar/MediRadar_Tab_Icon.png", sizes: "512x512", type: "image/png" }],
  },
};

const themeInitScript = `
(function(){
  try {
    var t = localStorage.getItem('mediradar:theme');
    if (t === 'dark' || (!t && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    if (localStorage.getItem('mediradar:high_contrast') === 'true') {
      document.documentElement.classList.add('high-contrast');
    }
    if (localStorage.getItem('mediradar:text_size') === 'large') {
      document.documentElement.classList.add('text-large');
    }
    if (localStorage.getItem('mediradar:readable_font') === 'true') {
      document.documentElement.classList.add('readable-font');
    }
    if (localStorage.getItem('mediradar:reduced_motion') === 'true') {
      document.documentElement.classList.add('reduced-motion');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-screen antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-[var(--brand-teal)] focus:px-3 focus:py-2 focus:text-white"
        >
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
