import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'PulseShop StressLab · Monitor y Generador de Carga',
  description:
    'Aplicacion web en Next.js 14 con App Router, TypeScript y PostgreSQL para pruebas controladas de estres de sistemas operativos.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
