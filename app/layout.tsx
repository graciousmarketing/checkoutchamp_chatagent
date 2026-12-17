export const metadata = { title: 'Gracious Marketing Assistant', robots: { index: false, follow: false } }
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body style={{ margin: 0, fontFamily: 'Inter, system-ui, sans-serif' }}>{children}</body></html>)
}
