import type { ReactNode } from 'react';
import './account.css';

export const metadata = {
  title: 'Job Diligence',
  description: 'Sign in and upgrade Job Diligence.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <main>{children}</main>
      </body>
    </html>
  );
}
